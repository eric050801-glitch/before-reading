#!/usr/bin/env python3
"""將 data/podcasts/<id>.json（中文）與 <id>.en.json（英文）合成為雙人對話 MP3。

支援兩種引擎：
- gemini（預設，有 GEMINI_API_KEY 時自動啟用）：使用 gemini-2.5-flash-preview-tts 整段 Multi-Speaker 對話合成，
  保留自然呼吸、停頓與男女對談語氣。
- edge：免費退回方案，使用 edge-tts 逐句合成。

用法：
  python scripts/generate-podcast-audio.py --all --engine gemini --audio-base-url https://github.com/.../releases/download/audio-v1
  python scripts/generate-podcast-audio.py atomic-habits --lang en
"""
from __future__ import annotations

import argparse
import asyncio
import base64
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
PODCASTS_DIR = ROOT / "data" / "podcasts"
DEFAULT_OUT_DIR = ROOT / "build" / "audio"
DEFAULT_CACHE_DIR = ROOT / "build" / "cache"

DEFAULT_EDGE_VOICES = {
    "zh": {"A": "zh-TW-HsiaoChenNeural", "B": "zh-TW-HsiaoYuNeural"},
    "en": {"A": "en-US-AvaNeural", "B": "en-US-AndrewNeural"},
}
DEFAULT_GEMINI_VOICES = {
    "A": "Aoede",  # 溫暖女聲
    "B": "Puck",   # 溫暖男聲
}
GEMINI_PROMPTS = {
    "zh": (
        "請用自然、溫暖、像兩位好朋友在錄音室輕鬆對談的台灣口音國語"
        "（自然停頓、語氣起伏、偶爾輕笑，不要像新聞主播或機器人念稿）"
        "朗讀以下 A 與 B 的 Podcast 對話：\n"
    ),
    "en": (
        "Speak the following podcast conversation between A and B in warm, natural, conversational "
        "American English—like two curious friends recording a show together, with natural pacing, "
        "subtle emphasis, and brief conversational pauses rather than a stiff newsreader:\n"
    ),
}

GEMINI_MODEL_DEFAULT = "gemini-2.5-flash-preview-tts"
TURN_PAUSE_SEC = 0.25
SUB_BATCH_PAUSE_SEC = 0.30
SECTION_PAUSE_SEC = 0.70
SAMPLE_RATE = 24000
EDGE_BITRATE = "48k"
GEMINI_BITRATE = "64k"
INTER_EDGE_DELAY_SEC = 0.25
INTER_GEMINI_DELAY_SEC = 4.0
RETRY_BACKOFFS = [15, 25, 40, 60, 90, 120]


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


def make_silence(path: Path, seconds: float, bitrate: str) -> None:
    run_cmd([
        "ffmpeg", "-y", "-v", "error",
        "-f", "lavfi",
        "-i", f"anullsrc=r={SAMPLE_RATE}:cl=mono",
        "-t", f"{seconds:.3f}",
        "-c:a", "libmp3lame",
        "-ar", str(SAMPLE_RATE),
        "-ac", "1",
        "-b:a", bitrate,
        str(path),
    ])


def normalize_chunk(src: Path, dst: Path, bitrate: str) -> None:
    run_cmd([
        "ffmpeg", "-y", "-v", "error",
        "-i", str(src),
        "-ac", "1",
        "-ar", str(SAMPLE_RATE),
        "-c:a", "libmp3lame",
        "-b:a", bitrate,
        str(dst),
    ])


def pcm_to_mp3(pcm_bytes: bytes, dst: Path, bitrate: str) -> None:
    with tempfile.NamedTemporaryFile(suffix=".pcm", delete=False) as tf:
        tf.write(pcm_bytes)
        pcm_path = Path(tf.name)
    try:
        run_cmd([
            "ffmpeg", "-y", "-v", "error",
            "-f", "s16le",
            "-ar", str(SAMPLE_RATE),
            "-ac", "1",
            "-i", str(pcm_path),
            "-c:a", "libmp3lame",
            "-ar", str(SAMPLE_RATE),
            "-ac", "1",
            "-b:a", bitrate,
            str(dst),
        ])
    finally:
        pcm_path.unlink(missing_ok=True)


def concat_escape(path: Path) -> str:
    return str(path.resolve()).replace("\\", "/").replace("'", "'\\''")


def parse_stem(stem: str) -> tuple[str, str]:
    if stem.endswith(".en"):
        return stem[:-3], "en"
    return stem, "zh"


def strip_speaker_prefix(text: str) -> str:
    return re.sub(r"^\s*[AB]\s*[:：]\s*", "", text.strip())


def split_section_batches(lines: list[dict], lang: str) -> list[list[dict]]:
    """單段過長時切成 2 個（或多個）子批次，避免超過 Gemini 單次音訊輸出上限。"""
    if lang == "zh":
        total = sum(len(l.get("text", "")) for l in lines)
        limit = 900
        measure = lambda l: len(l.get("text", ""))
    else:
        total = sum(len(l.get("text", "").split()) for l in lines)
        limit = 420
        measure = lambda l: len(l.get("text", "").split())

    if total <= limit or len(lines) <= 1:
        return [lines]

    batches: list[list[dict]] = []
    cur: list[dict] = []
    cur_len = 0
    for line in lines:
        sz = measure(line)
        if cur and cur_len + sz > limit:
            batches.append(cur)
            cur = [line]
            cur_len = sz
        else:
            cur.append(line)
            cur_len += sz
    if cur:
        batches.append(cur)
    return batches


def min_expected_duration(lines: list[dict], lang: str) -> float:
    if lang == "zh":
        chars = sum(len(l.get("text", "")) for l in lines)
        return max(3.0, chars / 9.5)
    words = sum(len(l.get("text", "").split()) for l in lines)
    return max(3.0, words / 5.0)


def call_gemini_multispeaker(
    lines: list[dict],
    lang: str,
    voice_map: dict[str, str],
    model: str,
    api_key: str,
) -> bytes:
    script_body = "\n".join(
        f"{l.get('speaker', 'A')}: {strip_speaker_prefix(l.get('text', ''))}"
        for l in lines
    )
    prompt = GEMINI_PROMPTS.get(lang, GEMINI_PROMPTS["zh"]) + script_body
    payload = {
        "contents": [{"parts": [{"text": prompt}]}],
        "generationConfig": {
            "responseModalities": ["AUDIO"],
            "speechConfig": {
                "multiSpeakerVoiceConfig": {
                    "speakerVoiceConfigs": [
                        {
                            "speaker": "A",
                            "voiceConfig": {"prebuiltVoiceConfig": {"voiceName": voice_map.get("A", "Aoede")}},
                        },
                        {
                            "speaker": "B",
                            "voiceConfig": {"prebuiltVoiceConfig": {"voiceName": voice_map.get("B", "Puck")}},
                        },
                    ]
                }
            },
        },
    }
    url = f"https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent?key={api_key}"
    body = json.dumps(payload).encode("utf-8")
    req = urllib.request.Request(
        url,
        data=body,
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=180) as resp:
        raw = json.loads(resp.read().decode("utf-8"))

    candidates = raw.get("candidates") or []
    if not candidates:
        raise RuntimeError(f"Gemini 回傳無 candidates：{str(raw)[:300]}")
    parts = (candidates[0].get("content") or {}).get("parts") or []
    for part in parts:
        inline = part.get("inlineData")
        if inline and inline.get("data"):
            return base64.b64decode(inline["data"])
    raise RuntimeError(f"Gemini 回傳無音訊 inlineData：{str(raw)[:300]}")


def generate_one_gemini(
    stem: str,
    data: dict,
    lang: str,
    out_mp3: Path,
    model: str,
    api_key: str,
) -> tuple[float, list[int]]:
    voice_map = dict(DEFAULT_GEMINI_VOICES)
    known_gemini_voices = {"Aoede", "Puck", "Charon", "Kore", "Fenrir", "Leda", "Orus", "Zephyr", "Achird", "Schedar"}
    for host in data.get("hosts", []):
        v = host.get("voice")
        if host.get("id") in ("A", "B") and v in known_gemini_voices:
            voice_map[host["id"]] = v

    cache_dir = DEFAULT_CACHE_DIR / "gemini" / stem
    cache_dir.mkdir(parents=True, exist_ok=True)
    sub_silence = cache_dir / "silence-sub.mp3"
    sec_silence = cache_dir / "silence-sec.mp3"
    if not sub_silence.exists():
        make_silence(sub_silence, SUB_BATCH_PAUSE_SEC, GEMINI_BITRATE)
    if not sec_silence.exists():
        make_silence(sec_silence, SECTION_PAUSE_SEC, GEMINI_BITRATE)
    sub_silence_dur = probe_duration(sub_silence)
    sec_silence_dur = probe_duration(sec_silence)

    all_batches: list[tuple[int, int, list[dict]]] = []
    for s_idx, section in enumerate(data["sections"]):
        for b_idx, batch in enumerate(split_section_batches(section["lines"], lang)):
            all_batches.append((s_idx, b_idx, batch))

    print(
        f"[{stem}] Gemini 合成開始（lang={lang}，{len(data['sections'])} 段 / {len(all_batches)} 批次，A={voice_map['A']}, B={voice_map['B']}）...",
        flush=True,
    )

    batch_files: dict[tuple[int, int], tuple[Path, float]] = {}
    for step_idx, (s_idx, b_idx, lines) in enumerate(all_batches, start=1):
        out_path = cache_dir / f"s{s_idx:02d}_b{b_idx:02d}.mp3"
        min_dur = min_expected_duration(lines, lang)
        if out_path.exists() and out_path.stat().st_size > 1000:
            dur = probe_duration(out_path)
            if dur >= min_dur:
                batch_files[(s_idx, b_idx)] = (out_path, dur)
                print(f"[{stem}] 批次 {step_idx}/{len(all_batches)} 命中快取 ({dur:.1f}s)", flush=True)
                continue
            out_path.unlink(missing_ok=True)

        last_err: Exception | None = None
        for attempt in range(len(RETRY_BACKOFFS) + 1):
            try:
                pcm_bytes = call_gemini_multispeaker(lines, lang, voice_map, model, api_key)
                pcm_to_mp3(pcm_bytes, out_path, GEMINI_BITRATE)
                dur = probe_duration(out_path)
                if dur < min_dur:
                    out_path.unlink(missing_ok=True)
                    raise RuntimeError(f"合成時長異常偏短（{dur:.1f}s < {min_dur:.1f}s），疑似截斷")
                batch_files[(s_idx, b_idx)] = (out_path, dur)
                print(f"[{stem}] 批次 {step_idx}/{len(all_batches)} 完成 ({dur:.1f}s)", flush=True)
                last_err = None
                if step_idx < len(all_batches):
                    time.sleep(INTER_GEMINI_DELAY_SEC)
                break
            except urllib.error.HTTPError as exc:
                err_body = exc.read().decode("utf-8", errors="replace")[:300]
                last_err = RuntimeError(f"HTTP {exc.code}: {err_body}")
                if exc.code in (400, 401, 403) and "quota" not in err_body.lower():
                    raise last_err
            except Exception as exc:  # noqa: BLE001
                last_err = exc

            if attempt < len(RETRY_BACKOFFS):
                wait_s = RETRY_BACKOFFS[attempt]
                print(f"[{stem}] 批次 {step_idx} 失敗（{last_err}），{wait_s}s 後重試...", flush=True)
                time.sleep(wait_s)

        if last_err is not None:
            raise RuntimeError(f"[{stem}] 批次 {step_idx} 重試仍失敗：{last_err}")

    concat_entries: list[Path] = []
    section_starts: list[int] = []
    elapsed = 0.0
    for s_idx, section in enumerate(data["sections"]):
        section_starts.append(int(round(elapsed)))
        batches = split_section_batches(section["lines"], lang)
        for b_idx in range(len(batches)):
            bf, dur = batch_files[(s_idx, b_idx)]
            concat_entries.append(bf)
            elapsed += dur
            if b_idx < len(batches) - 1:
                concat_entries.append(sub_silence)
                elapsed += sub_silence_dur
        if s_idx < len(data["sections"]) - 1:
            concat_entries.append(sec_silence)
            elapsed += sec_silence_dur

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
        "-b:a", GEMINI_BITRATE,
        str(out_mp3),
    ])
    return probe_duration(out_mp3), section_starts


async def synth_edge_line(text: str, voice: str, raw_path: Path, norm_path: Path) -> float:
    import edge_tts

    if norm_path.exists() and norm_path.stat().st_size > 0:
        return await asyncio.to_thread(probe_duration, norm_path)
    last_err: Exception | None = None
    for attempt in range(1, 6):
        try:
            await edge_tts.Communicate(text, voice).save(str(raw_path))
            if not raw_path.exists() or raw_path.stat().st_size == 0:
                raise RuntimeError("edge-tts 輸出為空檔")
            await asyncio.to_thread(normalize_chunk, raw_path, norm_path, EDGE_BITRATE)
            raw_path.unlink(missing_ok=True)
            await asyncio.sleep(INTER_EDGE_DELAY_SEC)
            return await asyncio.to_thread(probe_duration, norm_path)
        except Exception as exc:  # noqa: BLE001
            last_err = exc
            raw_path.unlink(missing_ok=True)
            await asyncio.sleep(2.0 * attempt)
    raise RuntimeError(f"edge-tts 失敗 voice={voice}: {last_err}")


async def generate_one_edge(stem: str, data: dict, lang: str, out_mp3: Path) -> tuple[float, list[int]]:
    lang_defaults = DEFAULT_EDGE_VOICES.get(lang, DEFAULT_EDGE_VOICES["zh"])
    voice_map = dict(lang_defaults)
    for host in data.get("hosts", []):
        v = host.get("voice", "")
        if host.get("id") and "Neural" in v:
            voice_map[host["id"]] = v

    total_lines = sum(len(s["lines"]) for s in data["sections"])
    print(f"[{stem}] edge-tts 合成開始（lang={lang}，{len(data['sections'])} 段，{total_lines} 句）...", flush=True)
    cache_dir = DEFAULT_CACHE_DIR / "edge" / stem
    cache_dir.mkdir(parents=True, exist_ok=True)
    turn_silence = cache_dir / "silence-turn.mp3"
    sec_silence = cache_dir / "silence-sec.mp3"
    if not turn_silence.exists():
        make_silence(turn_silence, TURN_PAUSE_SEC, EDGE_BITRATE)
    if not sec_silence.exists():
        make_silence(sec_silence, SECTION_PAUSE_SEC, EDGE_BITRATE)
    turn_dur = probe_duration(turn_silence)
    sec_dur = probe_duration(sec_silence)

    concat_entries: list[Path] = []
    section_starts: list[int] = []
    elapsed = 0.0
    done = 0
    for s_idx, section in enumerate(data["sections"]):
        section_starts.append(int(round(elapsed)))
        lines = section["lines"]
        for l_idx, line in enumerate(lines):
            voice = voice_map.get(line.get("speaker", "A"), lang_defaults["A"])
            raw_path = cache_dir / f"s{s_idx:02d}_l{l_idx:03d}.raw.mp3"
            norm_path = cache_dir / f"s{s_idx:02d}_l{l_idx:03d}.mp3"
            dur = await synth_edge_line(line["text"], voice, raw_path, norm_path)
            concat_entries.append(norm_path)
            elapsed += dur
            if l_idx < len(lines) - 1:
                concat_entries.append(turn_silence)
                elapsed += turn_dur
            done += 1
            if done % 10 == 0 or done == total_lines:
                print(f"[{stem}] 進度 {done}/{total_lines}", flush=True)
        if s_idx < len(data["sections"]) - 1:
            concat_entries.append(sec_silence)
            elapsed += sec_dur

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
        "-b:a", EDGE_BITRATE,
        str(out_mp3),
    ])
    return probe_duration(out_mp3), section_starts


def list_all_stems(lang: str) -> list[str]:
    stems = sorted(
        p.stem for p in PODCASTS_DIR.glob("*.json")
        if p.name != "index.json"
    )
    if lang == "all":
        return stems
    return [s for s in stems if parse_stem(s)[1] == lang]


def main() -> int:
    default_engine = "gemini" if os.environ.get("GEMINI_API_KEY") else "edge"
    parser = argparse.ArgumentParser(description="產生中英文雙人 Podcast MP3（Gemini Multi-Speaker / edge-tts）")
    parser.add_argument("ids", nargs="*", help="書籍 id（或含語系後綴 stem，例如 atomic-habits.en）")
    parser.add_argument("--all", action="store_true", help="合成 data/podcasts/ 下所有講稿")
    parser.add_argument("--lang", choices=["zh", "en", "all"], default="all", help="篩選語系（預設 all）")
    parser.add_argument("--engine", choices=["gemini", "edge"], default=default_engine, help="語音引擎")
    parser.add_argument("--model", default=GEMINI_MODEL_DEFAULT, help="Gemini TTS 模型名稱")
    parser.add_argument("--audio-base-url", default=None, help="寫回 JSON audio 欄位的 HTTPS 目錄前綴")
    parser.add_argument("--out-dir", default=str(DEFAULT_OUT_DIR), help="輸出 MP3 目錄")
    args = parser.parse_args()

    if not shutil.which("ffmpeg") or not shutil.which("ffprobe"):
        print("錯誤：找不到 ffmpeg 或 ffprobe", file=sys.stderr)
        return 1

    api_key = os.environ.get("GEMINI_API_KEY", "")
    if args.engine == "gemini" and not api_key:
        print("錯誤：使用 --engine gemini 須設定 GEMINI_API_KEY", file=sys.stderr)
        return 1

    if args.all:
        stems = list_all_stems(args.lang)
    else:
        stems = []
        for raw_id in args.ids:
            if raw_id.endswith(".en") or args.lang == "zh":
                stems.append(raw_id)
            elif args.lang == "en":
                stems.append(f"{raw_id}.en")
            else:
                stems.append(raw_id)
                if (PODCASTS_DIR / f"{raw_id}.en.json").exists():
                    stems.append(f"{raw_id}.en")
    if not stems:
        parser.error("請指定 --all 或至少一個書籍 id")

    out_dir = Path(args.out_dir)
    out_dir.mkdir(parents=True, exist_ok=True)

    for stem in stems:
        json_path = PODCASTS_DIR / f"{stem}.json"
        if not json_path.exists():
            raise FileNotFoundError(f"找不到講稿：{json_path}")
        data = json.loads(json_path.read_text(encoding="utf-8"))
        _, lang = parse_stem(stem)
        if data.get("lang") in ("zh", "en"):
            lang = data["lang"]
        out_mp3 = out_dir / f"{stem}.mp3"

        if args.engine == "gemini":
            actual_dur, starts = generate_one_gemini(stem, data, lang, out_mp3, args.model, api_key)
        else:
            actual_dur, starts = asyncio.run(generate_one_edge(stem, data, lang, out_mp3))

        for section, start_sec in zip(data["sections"], starts):
            section["startSec"] = start_sec
        data["durationSec"] = int(round(actual_dur))
        if args.audio_base_url:
            data["audio"] = f"{args.audio_base_url.rstrip('/')}/{stem}.mp3"

        json_path.write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        size_mb = out_mp3.stat().st_size / (1024 * 1024)
        print(f"[{stem}] 完成：{out_mp3.name} ({actual_dur / 60:.1f} 分鐘, {size_mb:.2f} MB)", flush=True)

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
