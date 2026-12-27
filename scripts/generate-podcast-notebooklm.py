#!/usr/bin/env python3
"""使用本機 NotebookLM CLI 免費產生中英文雙人 Podcast（Audio Overview）並轉成 MP3。

流程：
  1. 從 data/books/<id>.json 整理完整 Markdown 簡介存到 build/notebooklm/<id>.md
  2. 建立（或重用）NotebookLM 筆記本並上傳該簡介、等待索引完成
  3. 呼叫 `notebooklm generate audio --wait` 產生 zh_Hant / en 雙人對談音檔
  4. 下載 .m4a 並用 ffmpeg 轉成 64k 單聲道 24kHz MP3（含響度正規化），寫入 build/audio/<stem>.mp3
  5. 回填 data/podcasts/<stem>.json（provider: "notebooklm"）並執行 scripts/build-podcasts.mjs

用法：
  notebooklm login
  python scripts/generate-podcast-notebooklm.py why-we-sleep --lang both
  python scripts/generate-podcast-notebooklm.py why-we-sleep --lang both --dry-run
"""
from __future__ import annotations

import argparse
import datetime as dt
import json
import os
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
BOOKS_DIR = ROOT / "data" / "books"
PODCASTS_DIR = ROOT / "data" / "podcasts"
DEFAULT_OUT_DIR = ROOT / "build" / "audio"
BRIEF_DIR = ROOT / "build" / "notebooklm"
DEFAULT_AUDIO_BASE_URL = "https://github.com/eric050801-glitch/before-reading/releases/download/audio-v1"

SAMPLE_RATE = 24000
BITRATE = "64k"

PROMPTS = {
    "zh": (
        "請用自然、溫暖、口語化的台灣繁體中文主持『讀前說書』雙人 Podcast，"
        "先破題書的核心主張，拆解關鍵章節與案例，最後誠實討論爭議與限制，"
        "幫聽眾決定要不要借這本書。"
    ),
    "en": (
        "Host a warm, natural, conversational dual-host podcast for 'Before Reading'. "
        "Hook listeners with the book's core thesis, walk through key chapters and stories, "
        "examine its limits and criticisms honestly, and end with a verdict on who should read it."
    ),
}
CLI_LANG = {
    "zh": "zh_Hant",
    "en": "en",
}
DEFAULT_HOSTS = {
    "zh": [
        {"id": "A", "name": "NotebookLM 主持人 A"},
        {"id": "B", "name": "NotebookLM 主持人 B"},
    ],
    "en": [
        {"id": "A", "name": "NotebookLM Host A"},
        {"id": "B", "name": "NotebookLM Host B"},
    ],
}


def utf8_env() -> dict[str, str]:
    env = os.environ.copy()
    env["PYTHONIOENCODING"] = "utf-8"
    return env


def run_cmd(cmd: list[str], check: bool = True) -> subprocess.CompletedProcess[str]:
    proc = subprocess.run(
        cmd,
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        env=utf8_env(),
    )
    if check and proc.returncode != 0:
        detail = (proc.stderr or proc.stdout).strip()
        raise RuntimeError(f"指令失敗 ({proc.returncode}): {' '.join(cmd)}\n{detail}")
    return proc


def parse_json_output(text: str, label: str) -> dict:
    raw = text.strip()
    try:
        data = json.loads(raw)
        if isinstance(data, dict):
            return data
    except json.JSONDecodeError:
        pass
    start = raw.find("{")
    end = raw.rfind("}")
    if start >= 0 and end > start:
        return json.loads(raw[start : end + 1])
    raise RuntimeError(f"無法從 {label} 解析 JSON 輸出：\n{raw[:400]}")


def extract_id(data: dict, keys: tuple[str, ...]) -> str | None:
    for key in keys:
        val = data.get(key)
        if isinstance(val, str) and val.strip():
            return val.strip()
    for nested_key in ("notebook", "source", "artifact", "data", "result"):
        nested = data.get(nested_key)
        if isinstance(nested, dict):
            found = extract_id(nested, keys)
            if found:
                return found
    return None


def probe_duration(path: Path) -> float:
    proc = run_cmd([
        "ffprobe",
        "-v", "error",
        "-show_entries", "format=duration",
        "-of", "default=noprint_wrappers=1:nokey=1",
        str(path),
    ])
    return float(proc.stdout.strip())


def transcode_to_mp3(src_m4a: Path, dst_mp3: Path) -> float:
    dst_mp3.parent.mkdir(parents=True, exist_ok=True)
    run_cmd([
        "ffmpeg", "-y", "-v", "error",
        "-i", str(src_m4a),
        "-af", "loudnorm=I=-16:TP=-1.5:LRA=11",
        "-ac", "1",
        "-ar", str(SAMPLE_RATE),
        "-c:a", "libmp3lame",
        "-b:a", BITRATE,
        str(dst_mp3),
    ])
    return probe_duration(dst_mp3)


def build_source_markdown(book: dict) -> str:
    lines: list[str] = []
    title = book.get("title", book.get("id", ""))
    orig = book.get("originalTitle")
    lines.append(f"# {title}" + (f" ({orig})" if orig and orig != title else ""))
    meta = []
    if book.get("author"):
        meta.append(f"作者：{book['author']}" + (f" ({book['authorOriginal']})" if book.get("authorOriginal") and book.get("authorOriginal") != book.get("author") else ""))
    if book.get("year") is not None:
        meta.append(f"初版年：{book.get('yearLabel') or book['year']}")
    if book.get("language"):
        meta.append(f"原文語言：{book['language']}")
    if meta:
        lines.append("\n".join(meta))

    if book.get("oneLiner"):
        lines.append(f"\n## 一句話核心主張\n{book['oneLiner']}")
    if book.get("guide"):
        lines.append("\n## 導讀\n" + "\n\n".join(book["guide"]))
    if book.get("philosophy"):
        lines.append("\n## 作者核心理念\n" + "\n\n".join(book["philosophy"]))
    if book.get("structureNote"):
        lines.append(f"\n## 全書結構\n{book['structureNote']}")

    if book.get("chapters"):
        lines.append("\n## 章節大綱")
        cur_part = ""
        for ch in book["chapters"]:
            part = ch.get("part") or ""
            if part and part != cur_part:
                lines.append(f"\n### {part}")
                cur_part = part
            heading = " ".join(x for x in [ch.get("no", ""), ch.get("title", "")] if x)
            if ch.get("originalTitle"):
                heading += f" ({ch['originalTitle']})"
            lines.append(f"\n#### {heading}")
            if ch.get("outline"):
                lines.append(ch["outline"])
            if ch.get("points"):
                lines.extend(f"- {pt}" for pt in ch["points"])

    if book.get("keyPoints"):
        lines.append("\n## 重點整理")
        for kp in book["keyPoints"]:
            lines.append(f"- **{kp.get('title', '')}**：{kp.get('text', '')}")

    if book.get("concepts"):
        lines.append("\n## 關鍵概念")
        for c in book["concepts"]:
            lines.append(f"- **{c.get('term', '')}**：{c.get('text', '')}")

    if book.get("forWhom"):
        lines.append(f"\n## 適合誰讀\n{book['forWhom']}")
    if book.get("howToRead"):
        lines.append(f"\n## 建議讀法\n{book['howToRead']}")
    if book.get("critique"):
        lines.append(f"\n## 爭議與限制\n{book['critique']}")
    if book.get("related"):
        lines.append(f"\n## 相關書籍 id\n{', '.join(book['related'])}")

    return "\n".join(lines).strip() + "\n"


def check_auth() -> None:
    proc = run_cmd(["notebooklm", "list", "--json"], check=False)
    output = (proc.stdout or proc.stderr).strip()
    if proc.returncode != 0 or '"AUTH_ERROR"' in output:
        print("錯誤：NotebookLM CLI 尚未登入或認證已失效。", file=sys.stderr)
        print(output, file=sys.stderr)
        print("\n請先執行以下指令完成登入後再試：\n  notebooklm login", file=sys.stderr)
        raise SystemExit(1)


def write_podcast_json(
    book: dict,
    stem: str,
    lang: str,
    duration_sec: int,
    audio_url: str,
    keep_script: bool,
) -> Path:
    PODCASTS_DIR.mkdir(parents=True, exist_ok=True)
    json_path = PODCASTS_DIR / f"{stem}.json"
    if keep_script and json_path.exists():
        data = json.loads(json_path.read_text(encoding="utf-8"))
        data["provider"] = "notebooklm"
        data["audio"] = audio_url
        data["durationSec"] = duration_sec
        if lang == "en":
            data["lang"] = "en"
    else:
        data = {
            "id": book["id"],
            "lang": lang,
            "title": (book.get("originalTitle") or book["title"]) if lang == "en" else book["title"],
            "provider": "notebooklm",
            "format": "dialogue",
            "hosts": DEFAULT_HOSTS[lang],
            "audio": audio_url,
            "durationSec": duration_sec,
            "sections": [],
        }
    json_path.write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    return json_path


def process_book(book_id: str, args: argparse.Namespace) -> list[Path]:
    book_path = BOOKS_DIR / f"{book_id}.json"
    if not book_path.exists():
        raise FileNotFoundError(f"找不到書籍資料：{book_path}")
    book = json.loads(book_path.read_text(encoding="utf-8"))

    BRIEF_DIR.mkdir(parents=True, exist_ok=True)
    brief_path = BRIEF_DIR / f"{book_id}.md"
    brief_path.write_text(build_source_markdown(book), encoding="utf-8")
    langs = ["zh", "en"] if args.lang == "both" else [args.lang]
    today = dt.date.today().isoformat()
    nb_title = f"{today} before-reading-{book_id}"

    if args.dry_run:
        print(f"[{book_id}] 已產生來源簡介：{brief_path}")
        if args.notebook_id:
            print(f"  [重用筆記本] {args.notebook_id}")
        else:
            print(f'  notebooklm create "{nb_title}" --json')
        nb_placeholder = args.notebook_id or "<nb_id>"
        print(f'  notebooklm source add "{brief_path}" --type file --title "{book["title"]}" -n {nb_placeholder} --json')
        print(f"  notebooklm source wait <src_id> -n {nb_placeholder} --timeout 180 --json")
        generated: list[Path] = []
        for lang in langs:
            stem = f"{book_id}.en" if lang == "en" else book_id
            out_mp3 = Path(args.out_dir) / f"{stem}.mp3"
            print(
                f'  notebooklm generate audio "{PROMPTS[lang]}" -n {nb_placeholder} '
                f"--format {args.format} --length {args.length} --language {CLI_LANG[lang]} "
                f"--wait --timeout {args.timeout} --retry {args.retry} --json"
            )
            print(f'  notebooklm download audio "<tmp.m4a>" -n {nb_placeholder} -a <artifact_id> --force --json')
            print(f'  ffmpeg -> "{out_mp3}" ({BITRATE}, {SAMPLE_RATE}Hz mono, loudnorm)')
            generated.append(out_mp3)
        if args.cleanup and not args.notebook_id:
            print(f"  notebooklm delete -n {nb_placeholder} -y")
        return generated

    created_nb = False
    nb_id = args.notebook_id
    if not nb_id:
        print(f"[{book_id}] 建立筆記本：{nb_title}", flush=True)
        create_res = parse_json_output(run_cmd(["notebooklm", "create", nb_title, "--json"]).stdout, "create")
        nb_id = extract_id(create_res, ("id", "notebook_id"))
        if not nb_id:
            raise RuntimeError(f"無法從 create 回應取得 notebook_id：{create_res}")
        created_nb = True

    print(f"[{book_id}] 上傳來源簡介：{brief_path.name}", flush=True)
    src_res = parse_json_output(
        run_cmd([
            "notebooklm", "source", "add", str(brief_path),
            "--type", "file", "--title", book["title"],
            "-n", nb_id, "--json",
        ]).stdout,
        "source add",
    )
    src_id = extract_id(src_res, ("id", "source_id"))
    if not src_id:
        raise RuntimeError(f"無法從 source add 回應取得 source_id：{src_res}")

    print(f"[{book_id}] 等待來源索引完成（{src_id}）...", flush=True)
    run_cmd(["notebooklm", "source", "wait", src_id, "-n", nb_id, "--timeout", "180", "--json"])

    generated_mp3s: list[Path] = []
    out_dir = Path(args.out_dir)
    for lang in langs:
        stem = f"{book_id}.en" if lang == "en" else book_id
        out_mp3 = out_dir / f"{stem}.mp3"
        print(f"[{stem}] 觸發 NotebookLM Audio Overview（{CLI_LANG[lang]}，{args.format} / {args.length}）...", flush=True)
        gen_res = parse_json_output(
            run_cmd([
                "notebooklm", "generate", "audio", PROMPTS[lang],
                "-n", nb_id,
                "--format", args.format,
                "--length", args.length,
                "--language", CLI_LANG[lang],
                "--wait",
                "--timeout", str(args.timeout),
                "--retry", str(args.retry),
                "--json",
            ]).stdout,
            "generate audio",
        )
        artifact_id = extract_id(gen_res, ("artifact_id", "task_id", "id"))
        with tempfile.TemporaryDirectory(prefix=f"duqian-nlm-{stem}-") as tmp_dir:
            tmp_m4a = Path(tmp_dir) / f"{stem}.m4a"
            dl_cmd = ["notebooklm", "download", "audio", str(tmp_m4a), "-n", nb_id, "--force", "--json"]
            if artifact_id:
                dl_cmd.extend(["-a", artifact_id])
            else:
                dl_cmd.append("--latest")
            print(f"[{stem}] 下載音檔...", flush=True)
            run_cmd(dl_cmd)
            if not tmp_m4a.exists():
                raise RuntimeError(f"下載完成但找不到檔案：{tmp_m4a}")
            dur = transcode_to_mp3(tmp_m4a, out_mp3)

        dur_sec = int(round(dur))
        audio_url = f"{args.audio_base_url.rstrip('/')}/{stem}.mp3"
        json_path = write_podcast_json(book, stem, lang, dur_sec, audio_url, args.keep_script)
        size_mb = out_mp3.stat().st_size / (1024 * 1024)
        print(f"[{stem}] 完成：{out_mp3.name} ({dur / 60:.1f} 分鐘, {size_mb:.2f} MB) -> {json_path.name}", flush=True)
        generated_mp3s.append(out_mp3)

    if args.cleanup and created_nb and nb_id:
        print(f"[{book_id}] 清理暫存筆記本：{nb_id}", flush=True)
        run_cmd(["notebooklm", "delete", "-n", nb_id, "-y"])

    return generated_mp3s


def main() -> int:
    parser = argparse.ArgumentParser(description="使用 NotebookLM CLI 免費產生中英文雙人 Podcast MP3")
    parser.add_argument("ids", nargs="+", help="書籍 id（data/books/<id>.json）")
    parser.add_argument("--lang", choices=["zh", "en", "both"], default="both", help="語系（預設 both）")
    parser.add_argument("--format", choices=["deep-dive", "brief", "critique", "debate"], default="deep-dive", help="對談風格")
    parser.add_argument("--length", choices=["short", "default", "long"], default="default", help="音檔長度")
    parser.add_argument("--audio-base-url", default=DEFAULT_AUDIO_BASE_URL, help="寫回 JSON audio 欄位的 HTTPS 目錄前綴")
    parser.add_argument("--out-dir", default=str(DEFAULT_OUT_DIR), help="輸出 MP3 目錄")
    parser.add_argument("--timeout", type=int, default=1200, help="生成等待逾時秒數（預設 1200）")
    parser.add_argument("--retry", type=int, default=3, help="遇限流自動重試次數（預設 3）")
    parser.add_argument("--keep-script", action=argparse.BooleanOptionalAction, default=True, help="若已有 JSON，保留原有 sections 作為參考稿")
    parser.add_argument("--notebook-id", default=None, help="選填：重用既有 NotebookLM 筆記本 ID")
    parser.add_argument("--cleanup", action="store_true", help="下載完成後刪除本次新建的暫存筆記本")
    parser.add_argument("--dry-run", action="store_true", help="只產生來源 Markdown 並印出指令，不呼叫 NotebookLM")
    args = parser.parse_args()

    if not args.dry_run:
        for tool in ("notebooklm", "ffmpeg", "ffprobe"):
            if not shutil.which(tool):
                print(f"錯誤：找不到 {tool}", file=sys.stderr)
                return 1
        check_auth()

    all_mp3s: list[Path] = []
    for book_id in args.ids:
        all_mp3s.extend(process_book(book_id, args))

    if not args.dry_run:
        run_cmd(["node", str(ROOT / "scripts" / "build-podcasts.mjs")])
        print("\n已更新 data/podcasts/index.json。接著執行以下指令上傳音檔至 GitHub Release：")
        rel_files = " ".join(str(p.relative_to(ROOT)).replace("\\", "/") for p in all_mp3s)
        print(f"  gh release upload audio-v1 {rel_files} -R eric050801-glitch/before-reading --clobber")
    else:
        print("\n[dry-run] 未呼叫 NotebookLM，也未修改 data/podcasts/。")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
