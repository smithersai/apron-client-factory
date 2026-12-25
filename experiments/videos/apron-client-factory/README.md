# Apron Client Factory videos

Three silent, captioned explainers drawn from code. Each one is 1280x720 at 30 fps.

| Video | Question it answers | Length |
| --- | --- | --- |
| `state` | How far along is the project, and what else speaks Apron? | 79 s |
| `product` | How do I go from a brief to a checked client core? | 80 s |
| `engineering` | Why does one changed value re-run two steps out of seven? | 88 s |

Captions are drawn into the picture, embedded as an optional subtitle track, and saved in `captions/` for a later voiceover.

## Render and check

You need Python 3.10 or later, `ffmpeg` with libx264, and the Inter and DejaVu Sans Mono fonts. Font paths are at the top of `kit.py`.

```sh
python3 -m pip install -r requirements.txt   # in a virtual environment
python3 render.py --out /path/to/output
python3 check.py --repo ../../.. --videos /path/to/output
```

Preview one caption of a scene with `python3 render.py --frame product check 1 preview.png`. After editing a caption, run `python3 render.py --captions`.

## Rerun the example

Prepare the repository as its runbook describes, then use a new output directory:

```sh
bun run prepare:factory
cargo fetch --locked --manifest-path clients/rust/Cargo.toml
python3 experiments/videos/apron-client-factory/example/run_example.py --repo . --out /tmp/apron-example
```

It plans and replays three pinned variants offline, compiles the generated Rust core as a shared library, and runs 30 protocol replay cases against it. It also confirms that an unrecorded change stops with an error. Results go to `results.json` in the output directory. The videos read the saved copy in `data/example.json`.

`data/collect_state.py --work NEW_DIR` recounts the repository figures. It needs network access.

## What was not checked

- The macOS app was not built. That needs Apple Silicon and Xcode tools. The 41 of 41 desktop results and the mentions-first order come from the project's own `factory/authoring.json`.
- The Swift sources were replayed and hash checked, not compiled.
- Authoring times and tokens are single recorded runs, not a benchmark.
- Users, downloads, stars, forks and revenue are shown as unavailable.

## Tested with

Python 3.13.18, Pillow 13.0.0, ffmpeg 6.1.1, Inter and DejaVu Sans Mono on Linux x86_64. The example used Node 26.15.1, Bun 1.4.5 and Rust 1.97.0.

Sources for every figure are in [CITATIONS.md](CITATIONS.md).
