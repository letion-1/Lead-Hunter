"""Make images and short vertical videos for social posts, with ffmpeg only.

The video follows the same steps as MoneyPrinterV2's YouTube Shorts pipeline
(script -> voice-over -> visuals -> subtitles -> one MP4), rebuilt here without its
code or dependencies:

  * voice-over: Windows' built-in speech (System.Speech) in the script's language,
    one clip per script line, so every subtitle is timed exactly. Without a voice for
    that language (add one in Windows Settings > Time & language > Speech), or with
    --no-voice, the video has silent captions; add music when posting.
  * visuals: portrait stock clips from Pexels when PEXELS_API_KEY is set (free key,
    Pexels licence), otherwise branded colour cards.
  * subtitles: each line is burned in as a caption, and an .srt file is written too.

Usage:
  python social_media.py image --spec spec.json --output card.png
  python social_media.py video --spec spec.json --output short.mp4 [--no-voice]

spec.json for image: {"headline": str, "points": [str], "format": "square"|"portrait"|"landscape"}
spec.json for video: {"lines": [str], "language": "de"|"en", "query": str (stock footage search)}
A status file <output>.json is written when the job ends: {"ok": bool, "error"?: str}.
"""
from __future__ import annotations

import argparse
import json
import os
import shutil
import subprocess
import sys
import tempfile
import textwrap
import urllib.parse
import urllib.request
import wave
from pathlib import Path

NAVY = "0x0f1b2d"
GOLD = "0xc9a227"
SIZES = {"square": (1080, 1080), "portrait": (1080, 1350), "landscape": (1200, 627), "vertical": (1080, 1920)}
FONT_CANDIDATES = [
    os.environ.get("SOCIAL_FONT", ""),
    r"C:\Windows\Fonts\segoeuib.ttf", r"C:\Windows\Fonts\arialbd.ttf",
    "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf", "/Library/Fonts/Arial Bold.ttf",
]


def ffmpeg() -> str:
    found = os.environ.get("FFMPEG") or shutil.which("ffmpeg")
    if not found:
        raise RuntimeError("ffmpeg was not found. Install it (winget install Gyan.FFmpeg) or set FFMPEG.")
    return found


def font_file() -> str:
    for candidate in FONT_CANDIDATES:
        if candidate and Path(candidate).is_file():
            return candidate
    raise RuntimeError("No bold font found. Set SOCIAL_FONT to a .ttf file.")


def run(args: list[str], cwd: Path) -> None:
    result = subprocess.run(args, cwd=cwd, capture_output=True, text=True, encoding="utf-8", errors="replace")
    if result.returncode != 0:
        raise RuntimeError(f"ffmpeg failed: {result.stderr.strip()[-600:]}")


def wrap(text: str, width: int) -> list[str]:
    return textwrap.wrap(" ".join(text.split()), width=width, break_long_words=False) or [""]


def text_layers(work: Path, name: str, lines: list[str], size: int, y: int, color: str = "white",
                box: bool = False, center_x: bool = True, x: int = 80, gap: float = 1.3) -> tuple[list[str], int]:
    """drawtext filters for lines of text. Text goes through files, so nothing needs escaping."""
    filters = []
    for index, line in enumerate(lines):
        file = f"{name}{index}.txt"
        (work / file).write_text(line, encoding="utf-8")
        filters.append(
            f"drawtext=fontfile=font.ttf:textfile={file}:expansion=none:fontsize={size}:fontcolor={color}"
            f":x={'(w-text_w)/2' if center_x else x}:y={y + int(index * size * gap)}"
            + (":box=1:boxcolor=black@0.55:boxborderw=18" if box else ""))
    return filters, y + int(len(lines) * size * gap)


def make_image(spec: dict, output: Path) -> None:
    width, height = SIZES.get(spec.get("format", "square"), SIZES["square"])
    with tempfile.TemporaryDirectory() as tmp:
        work = Path(tmp)
        shutil.copy(font_file(), work / "font.ttf")
        scale = width / 1080
        head_size = int((64 if height >= width else 52) * scale)
        filters = [f"drawbox=x=0:y=0:w=iw:h={int(14 * scale)}:color={GOLD}:t=fill"]
        head, y = text_layers(work, "h", wrap(spec.get("headline", ""), 34 if width > height else 26),
                              head_size, int(height * 0.12), center_x=False, x=int(80 * scale))
        filters += head
        y += int(40 * scale)
        for index, point in enumerate(spec.get("points", [])[:3]):
            layers, y = text_layers(work, f"p{index}_", wrap(f"• {point}", 40), int(36 * scale), y, color="0xdfe6ee",
                                    center_x=False, x=int(80 * scale))
            filters += layers
            y += int(24 * scale)
        brand, _ = text_layers(work, "b", [spec.get("brand", "INTRIGUE STUDIOS")], int(30 * scale), height - int(90 * scale),
                               color=GOLD, center_x=False, x=int(80 * scale))
        filters += brand
        run([ffmpeg(), "-y", "-f", "lavfi", "-i", f"color=c={NAVY}:s={width}x{height}", "-frames:v", "1",
             "-vf", ",".join(filters), "out.png"], work)
        shutil.move(str(work / "out.png"), output)


def windows_voice(text: str, language: str, target: Path) -> bool:
    """Speak a line into a WAV file with Windows' built-in voices. False if unavailable."""
    if os.name != "nt" or os.environ.get("SOCIAL_VOICE") == "off":
        return False
    script = (
        "Add-Type -AssemblyName System.Speech; $s = New-Object System.Speech.Synthesis.SpeechSynthesizer; "
        f"$v = $s.GetInstalledVoices() | Where-Object {{ $_.VoiceInfo.Culture.Name -like '{'de' if language == 'de' else 'en'}*' }} | Select-Object -First 1; "
        # A voice in the script's language only: an English voice reading German sounds wrong.
        "if (-not $v) { exit 3 }; $s.SelectVoice($v.VoiceInfo.Name); $s.Rate = 0; "
        "$s.SetOutputToWaveFile($env:LH_WAV); $s.Speak([IO.File]::ReadAllText($env:LH_TXT)); $s.Dispose()")
    text_file = target.with_suffix(".txt")
    text_file.write_text(text, encoding="utf-8")
    env = {**os.environ, "LH_WAV": str(target), "LH_TXT": str(text_file)}
    result = subprocess.run(["powershell", "-NoProfile", "-NonInteractive", "-Command", script], env=env,
                            capture_output=True, text=True)
    return result.returncode == 0 and target.is_file() and target.stat().st_size > 1000


def silence(seconds: float, target: Path, work: Path) -> None:
    run([ffmpeg(), "-y", "-f", "lavfi", "-i", "anullsrc=r=24000:cl=mono", "-t", f"{seconds:.2f}", str(target)], work)


def wav_seconds(path: Path) -> float:
    with wave.open(str(path)) as audio:
        return audio.getnframes() / float(audio.getframerate())


def pexels_clips(query: str, count: int, work: Path) -> list[Path]:
    """Download up to `count` portrait stock clips from Pexels. Empty without a key."""
    key = os.environ.get("PEXELS_API_KEY", "")
    if not key or not query.strip():
        return []
    url = "https://api.pexels.com/videos/search?" + urllib.parse.urlencode(
        {"query": query, "orientation": "portrait", "size": "medium", "per_page": max(count, 3)})
    request = urllib.request.Request(url, headers={"Authorization": key, "User-Agent": "lead-hunter"})
    with urllib.request.urlopen(request, timeout=20) as response:
        videos = json.load(response).get("videos", [])
    clips = []
    for video in videos:
        files = [f for f in video.get("video_files", []) if f.get("file_type") == "video/mp4"
                 and (f.get("height") or 0) >= 1280 and (f.get("height") or 0) > (f.get("width") or 0)]
        if not files:
            continue
        best = min(files, key=lambda f: f.get("height") or 99999)
        link = best.get("link", "")
        if not link.startswith("https://"):
            continue
        target = work / f"stock{len(clips)}.mp4"
        with urllib.request.urlopen(urllib.request.Request(link, headers={"User-Agent": "lead-hunter"}), timeout=60) as r, \
                open(target, "wb") as out:
            shutil.copyfileobj(r, out)
        clips.append(target)
        if len(clips) >= count:
            break
    return clips


def srt_time(seconds: float) -> str:
    ms = int(round(seconds * 1000))
    return f"{ms // 3600000:02d}:{ms // 60000 % 60:02d}:{ms // 1000 % 60:02d},{ms % 1000:03d}"


def make_video(spec: dict, output: Path, voice: bool = True) -> dict:
    lines = [" ".join(str(line).split()) for line in spec.get("lines", []) if str(line).strip()][:12]
    if not lines:
        raise RuntimeError("The script is empty.")
    language = "de" if spec.get("language") == "de" else "en"
    with tempfile.TemporaryDirectory() as tmp:
        work = Path(tmp)
        shutil.copy(font_file(), work / "font.ttf")
        try:
            clips = pexels_clips(spec.get("query", ""), len(lines), work)
        except Exception:  # stock footage is optional; fall back to cards
            clips = []
        segments, srt, start, voiced = [], [], 0.0, 0
        for index, line in enumerate(lines):
            audio = work / f"a{index}.wav"
            if voice and windows_voice(line, language, audio):
                voiced += 1
            else:
                silence(max(2.0, len(line.split()) / 2.6), audio, work)
            seconds = wav_seconds(audio) + 0.35
            captions, _ = text_layers(work, f"c{index}_", wrap(line, 24), 62, 1180, box=True)
            filters = ",".join([
                "scale=1080:1920:force_original_aspect_ratio=increase", "crop=1080:1920", "setsar=1", "fps=30",
                f"drawbox=x=0:y=0:w=iw:h=14:color={GOLD}:t=fill", *captions,
                *text_layers(work, f"b{index}_", [spec.get("brand", "INTRIGUE STUDIOS")], 34, 1790, color=GOLD)[0],
            ])
            visual = ["-stream_loop", "-1", "-i", clips[index % len(clips)].name] if clips else \
                ["-f", "lavfi", "-i", f"color=c={NAVY}:s=1080x1920:r=30"]
            segment = f"s{index}.mp4"
            run([ffmpeg(), "-y", *visual, "-i", audio.name, "-t", f"{seconds:.2f}", "-map", "0:v", "-map", "1:a",
                 "-vf", filters, "-af", "apad", "-c:v", "libx264", "-preset", "veryfast", "-pix_fmt", "yuv420p",
                 "-c:a", "aac", "-ar", "44100", "-ac", "2", "-shortest", segment], work)
            segments.append(segment)
            srt.append(f"{index + 1}\n{srt_time(start)} --> {srt_time(start + seconds - 0.2)}\n{line}\n")
            start += seconds
        (work / "list.txt").write_text("".join(f"file '{s}'\n" for s in segments), encoding="utf-8")
        run([ffmpeg(), "-y", "-f", "concat", "-safe", "0", "-i", "list.txt", "-c", "copy", "-movflags", "+faststart", "out.mp4"], work)
        shutil.move(str(work / "out.mp4"), output)
        output.with_suffix(".srt").write_text("\n".join(srt), encoding="utf-8")
        return {"voice": voiced == len(lines), "stock": bool(clips), "seconds": round(start, 1)}


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("kind", choices=["image", "video"])
    parser.add_argument("--spec", required=True)
    parser.add_argument("--output", required=True)
    parser.add_argument("--no-voice", action="store_true")
    args = parser.parse_args(argv)
    output = Path(args.output).resolve()
    status = output.with_name(output.name + ".json")
    try:
        spec = json.loads(Path(args.spec).read_text(encoding="utf-8"))
        output.parent.mkdir(parents=True, exist_ok=True)
        details = {}
        if args.kind == "image":
            make_image(spec, output)
        else:
            details = make_video(spec, output, voice=not args.no_voice)
        status.write_text(json.dumps({"ok": True, **details}), encoding="utf-8")
        return 0
    except Exception as error:  # reported to the dashboard through the status file
        status.write_text(json.dumps({"ok": False, "error": str(error)[:800]}), encoding="utf-8")
        print(error, file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())
