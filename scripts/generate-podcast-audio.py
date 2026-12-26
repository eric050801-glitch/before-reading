#!/usr/bin/env python3
"""將 data/podcasts/<id>.json 合成為雙人對話 MP3（台灣腔 edge-tts + ffmpeg）。

用法：
  python scripts/generate-podcast-audio.py --all --audio-base-url https://github.com/.../releases/download/audio-v1
  python scripts/generate-podcast-audio.py rewire-neuroplasticity atomic-habits
"""
from __future__ import annotations

import argparse
import asyncio
import json
import shutil
import subprocess
import sys
from pathlib import Path

import edge_tts

ROOT = Path(__file__).resolve().parent.parent
PODCASTS_DIR = ROOT / "data" / "podcasts"
DEFAULT_OUT_DIR = ROOT / "build" / "audio"
DEFAULT_CACHE_DIR = ROOT / "build" / "cache"
DEFAULT_VOICES = {
    "A": "zh-TW-HsiaoChenNeural",
    "B": "zh-TW-HsiaoYuNeural",
}
TURN_PAUSE_SEC = 0.25
SECTION_PAUSE_SEC = 0.75
SAMPLE_RATE = 24000
BITRATE = "48k"
INTER_REQUEST_DELAY_SEC = 0.25


def run_cmd(cmd: list[str]) -> str:
    proc = subprocess.run(cmd, capture_output=True, text=True, encoding="utf-8", errors="replace")
    if proc.returncode != 0:
        raise RuntimeError(f"指令失敗 ({proc.returncode}): {' '.join(cmd)}\n{proc.stderr.strip()}")
    return proc.stdout.strip()


def probe_duration(path: Path) -> float:
    out = run_cmd([
        "ffprobe",
        "-v", "error",
        "-show_entries", "format=duration",
        "-of", "default=noprint_wrappers=1:nokey=1",
        str(path),
    ])
    return float(out)


def make_silence(path: Path, seconds: float) -> None:
    run_cmd([
        "ffmpeg", "-y", "-v", "error",
        "-f", "lavfi",
        "-i", f"anullsrc=r={SAMPLE_RATE}:cl=mono",
        "-t", f"{seconds:.3f}",
        "-c:a", "libmp3lame",
        "-ar", str(SAMPLE_RATE),
        "-ac", "1",
        "-b:a", BITRATE,
        str(path),
    ])


def normalize_chunk(src: Path, dst: Path) -> None:
    """統一採樣率與聲道，避免 concat 時出現音訊斷裂或時間戳錯誤。"""
    run_cmd([
        "ffmpeg", "-y", "-v", "error",
        "-i", str(src),
        "-ac", "1",
        "-ar", str(SAMPLE_RATE),
        "-c:a", "libmp3lame",
        "-b:a", BITRATE,
        str(dst),
    ])


async def synth_line(sem: asyncio.Semaphore, text: str, voice: str, raw_path: Path, norm_path: Path) -> float:
    if norm_path.exists() and norm_path.stat().st_size > 0:
        return await asyncio.to_thread(probe_duration, norm_path)
    async with sem:
        last_err: Exception | None = None
        for attempt in range(1, 6):
            try:
                communicate = edge_tts.Communicate(text, voice)
                await communicate.save(str(raw_path))
                if not raw_path.exists() or raw_path.stat().st_size == 0:
                    raise RuntimeError("edge-tts 輸出為空檔")
                await asyncio.to_thread(normalize_chunk, raw_path, norm_path)
                raw_path.unlink(missing_ok=True)
                await asyncio.sleep(INTER_REQUEST_DELAY_SEC)
                return await asyncio.to_thread(probe_duration, norm_path)
            except Exception as exc:  # noqa: BLE001
                last_err = exc
                raw_path.unlink(missing_ok=True)
                await asyncio.sleep(2.0 * attempt)
        raise RuntimeError(f"語音合成失敗（重試 5 次）voice={voice}: {last_err}")


def concat_escape(path: Path) -> str:
    return str(path.resolve()).replace("\\", "/").replace("'", "'\\''")


async def generate_one(book_id: str, out_dir: Path, audio_base_url: str | None, concurrency: int) -> None:
    json_path = PODCASTS_DIR / f"{book_id}.json"
    if not json_path.exists():
        raise FileNotFoundError(f"找不到講稿：{json_path}")

    data = json.loads(json_path.read_text(encoding="utf-8"))
    voice_map = dict(DEFAULT_VOICES)
    for host in data.get("hosts", []):
        if host.get("id") and host.get("voice"):
            voice_map[host["id"]] = host["voice"]

    out_dir.mkdir(parents=True, exist_ok=True)
    out_mp3 = out_dir / f"{book_id}.mp3"
    sem = asyncio.Semaphore(concurrency)

    total_lines = sum(len(s["lines"]) for s in data["sections"])
    print(f"[{book_id}] 開始合成（{len(data['sections'])} 段，{total_lines} 句，concurrency={concurrency}）...", flush=True)
    cache_dir = DEFAULT_CACHE_DIR / book_id
    cache_dir.mkdir(parents=True, exist_ok=True)
    turn_silence = cache_dir / "silence-turn.mp3"
    section_silence = cache_dir / "silence-section.mp3"
    if not turn_silence.exists():
        make_silence(turn_silence, TURN_PAUSE_SEC)
    if not section_silence.exists():
        make_silence(section_silence, SECTION_PAUSE_SEC)
    turn_silence_dur = probe_duration(turn_silence)
    section_silence_dur = probe_duration(section_silence)

    durations: dict[tuple[int, int], tuple[Path, float]] = {}
    if concurrency == 1:
        done = 0
        for s_idx, section in enumerate(data["sections"]):
            for l_idx, line in enumerate(section["lines"]):
                speaker = line.get("speaker", "A")
                voice = voice_map.get(speaker, DEFAULT_VOICES["A"])
                raw_path = cache_dir / f"s{s_idx:02d}_l{l_idx:03d}.raw.mp3"
                norm_path = cache_dir / f"s{s_idx:02d}_l{l_idx:03d}.mp3"
                dur = await synth_line(sem, line["text"], voice, raw_path, norm_path)
                durations[(s_idx, l_idx)] = (norm_path, dur)
                done += 1
                if done % 10 == 0 or done == total_lines:
                    print(f"[{book_id}] 進度 {done}/{total_lines}", flush=True)
    else:
        tasks: list[tuple[int, int, Path, asyncio.Task[float]]] = []
        for s_idx, section in enumerate(data["sections"]):
            for l_idx, line in enumerate(section["lines"]):
                speaker = line.get("speaker", "A")
                voice = voice_map.get(speaker, DEFAULT_VOICES["A"])
                raw_path = cache_dir / f"s{s_idx:02d}_l{l_idx:03d}.raw.mp3"
                norm_path = cache_dir / f"s{s_idx:02d}_l{l_idx:03d}.mp3"
                task = asyncio.create_task(synth_line(sem, line["text"], voice, raw_path, norm_path))
                tasks.append((s_idx, l_idx, norm_path, task))
        try:
            for s_idx, l_idx, norm_path, task in tasks:
                dur = await task
                durations[(s_idx, l_idx)] = (norm_path, dur)
        except Exception:
            for _, _, _, task in tasks:
                if not task.done():
                    task.cancel()
            await asyncio.gather(*(t for _, _, _, t in tasks), return_exceptions=True)
            raise

    concat_entries: list[Path] = []
    elapsed = 0.0
    for s_idx, section in enumerate(data["sections"]):
        section["startSec"] = int(round(elapsed))
        lines = section["lines"]
        for l_idx in range(len(lines)):
            norm_path, dur = durations[(s_idx, l_idx)]
            concat_entries.append(norm_path)
            elapsed += dur
            if l_idx < len(lines) - 1:
                concat_entries.append(turn_silence)
                elapsed += turn_silence_dur
        if s_idx < len(data["sections"]) - 1:
            concat_entries.append(section_silence)
            elapsed += section_silence_dur

    list_file = cache_dir / "concat.txt"
    list_file.write_text(
        "\n".join(f"file '{concat_escape(p)}'" for p in concat_entries) + "\n",
        encoding="utf-8",
    )
    run_cmd([
        "ffmpeg", "-y", "-v", "error",
        "-f", "concat", "-safe", "0",
        "-i", str(list_file),
        "-af", "loudnorm=I=-16:TP=-1.5:LRA=11",
        "-ac", "1",
        "-ar", str(SAMPLE_RATE),
        "-c:a", "libmp3lame",
        "-b:a", BITRATE,
        str(out_mp3),
    ])

    actual_dur = probe_duration(out_mp3)
    data["durationSec"] = int(round(actual_dur))
    if audio_base_url:
        data["audio"] = f"{audio_base_url.rstrip('/')}/{book_id}.mp3"

    json_path.write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    size_mb = out_mp3.stat().st_size / (1024 * 1024)
    print(f"[{book_id}] 完成：{out_mp3.name} ({actual_dur / 60:.1f} 分鐘, {size_mb:.2f} MB)", flush=True)


def list_all_ids() -> list[str]:
    return sorted(
        p.stem for p in PODCASTS_DIR.glob("*.json")
        if p.name != "index.json"
    )


def main() -> int:
    parser = argparse.ArgumentParser(description="用 edge-tts + ffmpeg 產生雙人 Podcast MP3")
    parser.add_argument("ids", nargs="*", help="書籍 id")
    parser.add_argument("--all", action="store_true", help="合成 data/podcasts/ 下所有講稿")
    parser.add_argument("--audio-base-url", default=None, help="寫回 JSON audio 欄位的 HTTPS 目錄前綴")
    parser.add_argument("--out-dir", default=str(DEFAULT_OUT_DIR), help="輸出 MP3 目錄")
    parser.add_argument("--concurrency", type=int, default=1, help="同時合成數（預設 1，避免服務端限流）")
    args = parser.parse_args()

    if not shutil.which("ffmpeg") or not shutil.which("ffprobe"):
        print("錯誤：找不到 ffmpeg 或 ffprobe", file=sys.stderr)
        return 1

    ids = list_all_ids() if args.all else args.ids
    if not ids:
        parser.error("請指定 --all 或至少一個書籍 id")

    out_dir = Path(args.out_dir)

    async def runner() -> None:
        for book_id in ids:
            await generate_one(book_id, out_dir, args.audio_base_url, max(1, args.concurrency))

    asyncio.run(runner())
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
