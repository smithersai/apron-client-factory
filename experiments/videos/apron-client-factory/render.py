#!/usr/bin/env python3
"""Render the videos, or one preview frame.

render.py --out DIR [--video state|product|engineering]   render MP4 and WebVTT
render.py --frame VIDEO SCENE CAPTION PNG                 preview one caption of a scene
render.py --captions                                      rewrite captions/*.vtt only
"""
import argparse, hashlib, importlib, pathlib, subprocess
from kit import FPS, H, W, paint

HERE = pathlib.Path(__file__).resolve().parent
VIDEOS = ("state", "product", "engineering")


def scenes(video):
    return importlib.import_module("scenes_" + video).SCENES


def cues(video):
    start, out = 0.0, []
    for s in scenes(video):
        out += [(start + a, start + b, text) for a, b, text in s.cues]
        start += s.length
    return out, start


def stamp(t):
    ms = round(t * 1000)
    return f"{ms // 3600000:02}:{ms // 60000 % 60:02}:{ms // 1000 % 60:02}.{ms % 1000:03}"


def vtt(video):
    return "WEBVTT\n\n" + "\n".join(f"{i}\n{stamp(a)} --> {stamp(b)}\n{t}\n" for i, (a, b, t) in enumerate(cues(video)[0], 1))


def write_captions():
    (HERE / "captions").mkdir(exist_ok=True)
    for v in VIDEOS:
        (HERE / f"captions/{v}.vtt").write_text(vtt(v))


def render(video, out):
    out.mkdir(parents=True, exist_ok=True)
    sub = out / f"{video}.vtt"
    sub.write_text(vtt(video))
    cmd = ["ffmpeg", "-y", "-loglevel", "error", "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", f"{W}x{H}", "-r", str(FPS), "-i", "-",
           "-i", str(sub), "-map", "0:v", "-map", "1:s", "-an", "-c:v", "libx264", "-threads", "1", "-preset", "medium", "-crf", "17",
           "-pix_fmt", "yuv420p", "-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709",
           "-vf", "scale=out_color_matrix=bt709:out_range=tv",
           "-c:s", "mov_text", "-metadata:s:s:0", "language=eng", "-disposition:s:0", "0", "-movflags", "+faststart",
           "-fflags", "+bitexact", "-flags:v", "+bitexact", str(out / f"{video}.mp4")]
    ff = subprocess.Popen(cmd, stdin=subprocess.PIPE)
    total = painted = 0
    for s in scenes(video):
        last = data = None
        for f in range(round(s.length * FPS)):
            state = paint(s, f / FPS, probe=True).state  # repeat the last frame while nothing moves
            if state != last:
                data, last = paint(s, f / FPS).finish().tobytes(), state
                painted += 1
            ff.stdin.write(data)
            total += 1
    ff.stdin.close()
    if ff.wait():
        raise SystemExit("ffmpeg failed")
    path = out / f"{video}.mp4"
    print(f"{path} {total / FPS:.2f}s {total} frames ({painted} painted) sha256 {hashlib.sha256(path.read_bytes()).hexdigest()}")


def main():
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--out", type=pathlib.Path)
    p.add_argument("--video", choices=VIDEOS)
    p.add_argument("--captions", action="store_true")
    p.add_argument("--frame", nargs=4, metavar=("VIDEO", "SCENE", "CAPTION", "PNG"))
    a = p.parse_args()
    if a.frame:
        video, name, cap, png = a.frame
        s = next(s for s in scenes(video) if s.name == name)
        paint(s, s.cues[int(cap)][1] - .05).finish().save(png)
    elif a.captions:
        write_captions()
    elif a.out:
        for v in [a.video] if a.video else VIDEOS:
            render(v, a.out)
    else:
        p.error("choose --out, --frame or --captions")


if __name__ == "__main__":
    main()
