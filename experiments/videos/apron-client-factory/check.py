#!/usr/bin/env python3
"""Checks for the bundle, the source checkout and rendered videos.

check.py                      timing, captions, layout and data
check.py --repo CHECKOUT      also compare code excerpts and data with the project
check.py --videos DIR         also probe the MP4 files
"""
import argparse, json, pathlib, subprocess
from kit import FPS, H, W, layout_problems, paint
from render import HERE, VIDEOS, cues, scenes, vtt
import scenes_engineering

COMMIT = "b3f0bf47a44e2b1b0c709fbafe8be0612bb22985"
ok = True


def report(name, problems):
    global ok
    ok &= not problems
    print("PASS" if not problems else "FAIL", name)
    for x in problems:
        print("    ", x)


def check_bundle():
    for v in VIDEOS:
        items, total = cues(v)
        report(f"{v}: {total:.1f} s is within 45-90 s", [] if 45 <= total <= 90 else [total])
        gaps = [b[0] - a[1] for a, b in zip(items, items[1:])]
        report(f"{v}: {len(items)} captions in order, largest gap {max(gaps):.2f} s", [g for g in gaps if not 0 < g < 2])
        report(f"{v}: caption speed at most 17 characters a second", [t for a, b, t in items if len(t) / (b - a) > 17])
        covered = sum(b - a for a, b, _ in items) / total
        report(f"{v}: captions cover {covered:.0%} of the video", [] if covered > .85 else [covered])
        path = HERE / f"captions/{v}.vtt"
        report(f"{v}: saved WebVTT is current", [] if path.exists() and path.read_text() == vtt(v) else [path])
        bad = [f"{s.name}/{i}: {x}" for s in scenes(v) for i, c in enumerate(s.cues) for x in layout_problems(paint(s, c[1] - .05, True))]
        report(f"{v}: text stays in the safe area and does not overlap", bad)
    ex = json.loads((HERE / "data/example.json").read_text())
    report("example: same commit, three full replays, 30 fixtures", [] if ex["commit"] == COMMIT and ex["fixtures"]["passed"] == 30
           and all((r["hits"], r["misses"], r["tokens"]) == (7, 0, 0) for r in ex["runs"].values()) else ["see data/example.json"])
    changed = [r["stepId"] for r in ex["trace"] if not r["sameKey"]]
    report("example: only inbox and integration change key", [] if changed == ["inbox", "integration"] else changed)


def check_repo(repo):
    missing = []
    for name, lines in scenes_engineering.CODE.items():
        path = repo / name
        path = path if path.exists() else next(path.parent.glob(path.name + "*"))
        source = [x.strip() for x in path.read_text().splitlines()]
        missing += [f"{name}: {x}" for x in lines if not any(x in s for s in source)]
    edit = scenes_engineering.EDIT
    report("cost chart uses the mentions edit", [] if "prioritizeMentions" in edit["description"] and
           [s["stepId"] for s in edit["steps"] if s["cache"] == "miss"] == ["inbox", "integration"] else [edit["description"]])
    report("code excerpts are in the project source", missing)
    theirs = json.loads((repo / "factory/authoring.json").read_text())["runs"]
    ours = json.loads((HERE / "data/authoring.json").read_text())["runs"]
    report("recorded costs match factory/authoring.json", [a["description"] for a, b in zip(ours, theirs)
           if (a["tokens"], a["elapsedMs"], a["steps"]) != (b["tokens"], b["elapsedMs"], [{k: s[k] for k in ("stepId", "cache", "elapsedMs", "tokens")} for s in b["steps"]])])


def check_videos(folder):
    for v in VIDEOS:
        path = folder / f"{v}.mp4"
        info = json.loads(subprocess.check_output(["ffprobe", "-v", "error", "-show_streams", "-show_format", "-count_packets", "-of", "json", str(path)]))
        kinds = [s["codec_type"] for s in info["streams"]]
        pic, total = info["streams"][0], cues(v)[1]
        bad = []
        if kinds != ["video", "subtitle"]:
            bad.append(kinds)
        if (pic["width"], pic["height"], pic["avg_frame_rate"]) != (W, H, f"{FPS}/1"):
            bad.append((pic["width"], pic["height"], pic["avg_frame_rate"]))
        if abs(float(pic["duration"]) - total) > .05 or int(pic["nb_read_packets"]) != round(total * FPS):
            bad.append(("duration", pic["duration"], total, pic["nb_read_packets"]))
        text = subprocess.check_output(["ffmpeg", "-v", "error", "-i", str(path), "-map", "0:s", "-f", "webvtt", "-"], text=True)
        bad += [t for _, _, t in cues(v)[0] if t not in text]
        subprocess.run(["ffmpeg", "-v", "error", "-xerror", "-threads", "1", "-i", str(path), "-map", "0:v", "-f", "null", "-"], check=True)
        report(f"{v}.mp4: {float(pic['duration']):.2f} s, {W}x{H} at {FPS} fps, no audio, all captions embedded, decodes", bad)


def main():
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--repo", type=pathlib.Path)
    p.add_argument("--videos", type=pathlib.Path)
    a = p.parse_args()
    check_bundle()
    if a.repo:
        check_repo(a.repo)
    if a.videos:
        check_videos(a.videos)
    raise SystemExit(0 if ok else 1)


if __name__ == "__main__":
    main()
