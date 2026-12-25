"""Product: change a brief, get a client core, prove that it works."""
import json, pathlib
from kit import *

X = json.loads((pathlib.Path(__file__).parent / "data/example.json").read_text())
RUST, CORE = X["runs"]["rust"], X["core"]
GREEN, DIM, GOLD = "#7FD6B4", "#9AA3B8", "#F2B48F"


def intro(k):
    k.text(64, 120, "PRODUCT TUTORIAL", 20, TEAL, "b")
    k.text(64, 154, "From a brief to a checked Relay core", 54, INK, "d")
    for i, (n, s) in enumerate([("Choose", "Pick Rust and a teal accent"), ("Plan", "See what can be reused"),
                                ("Replay", "Write the source files offline"), ("Check", "Run the core on real frames")]):
        a, x = k.p(0, .3 + .25 * i), 64 + i * 292
        k.box(x, 270, 276, 150, CARD, TEAL, a=a)
        k.text(x + 22, 288, str(i + 1), 34, TEAL, "d", a, on=CARD)
        k.text(x + 58, 294, n, 27, INK, "b", a, on=CARD)
        k.para(x + 22, 342, s, 21, 236, color=SOFT, a=a, on=CARD)
    a = k.p(1)
    k.box(64, 452, 1152, 116, EMBER_L, None, a=a)
    k.text(90, 470, "Scope of this run", 21, EMBER, "b", a, on=EMBER_L)
    k.para(90, 502, "Run on Linux x86_64. The Mac app needs Apple Silicon, so we checked the generated Rust core and did not build the app.", 21, 1100, a=a, on=EMBER_L)
    k.note("Before you start: Node, Bun and Rust, then bun run prepare:factory")


def choose(k):
    k.title("STEP 1: CHOOSE", "Save your choices as a new brief", TEAL)
    k.panel(64, 140, 1152, 128, "Command")
    k.mono(86, 176, "node factory/choose.mjs --language rust --accent teal \\", 22, a=k.p(0, .1))
    k.mono(86, 212, "  --out .vibe/reader.json", 22, a=k.p(0, .1))
    k.text(64, 296, "What the chooser reports", 23, INK, "b", k.p(1))
    rows = [("language", "rust", "Changes the generated core", INDIGO), ("inbox", "chronological", "Left at the default", SOFT),
            ("accent", "teal", "Changes only the Mac window", TEAL)]
    for i, (n, v, why, c) in enumerate(rows):
        a, y = k.p(1, .2 * i), 336 + i * 76
        k.box(64, y, 1152, 64, a=a)
        k.text(90, y + 32, n, 23, SOFT, "m", a, "lm", on=CARD)
        k.text(330, y + 32, v, 24, c, "b", a, "lm", on=CARD)
        k.text(620, y + 32, why, 23, INK, "r", a, "lm", on=CARD)
    k.note("The chooser never overwrites a file, runs a build or calls a model.")


def plan(k):
    k.title("STEP 2: PLAN", "Ask what can be reused before you run", TEAL)
    k.panel(64, 140, 1152, 92, "Command")
    k.mono(86, 176, "node factory/generate.mjs --product .vibe/reader.json --plan", 22, a=k.p(0, .1))
    names = list(X["plans"]["rust"].items())
    for i, (n, status) in enumerate(names):
        a, x, y = k.p(1, .12 * i), 64 + (i % 4) * 292, 268 + (i // 4) * 112
        k.box(x, y, 276, 94, TEAL_L, TEAL, a=a)
        k.text(x + 22, y + 16, n, 24, INK, "b", a, on=TEAL_L)
        k.text(x + 22, y + 52, status, 22, TEAL, "m", a, on=TEAL_L)
    a = k.p(2)
    k.text(64, 512, "All seven say reuse", 28, TEAL, "b", a)
    k.text(64, 550, "Every file this brief needs is already in the pinned records.", 23, INK, "r", a)
    k.note("Planning writes no files and makes no model calls.")


def replay(k):
    k.title("STEP 3: REPLAY", "Write the client source, offline", TEAL)
    k.panel(64, 140, 760, 440, "node factory/generate.mjs --product .vibe/reader.json")
    for i, s in enumerate(RUST["steps"]):
        a, y = k.p(0, .5 + .25 * i, .3), 188 + i * 44
        k.mono(86, y, "[HIT]", 21, GREEN, a)
        k.mono(176, y, s["stepId"], 21, a=a)
        k.mono(350, y, s["path"], 21, DIM, a)
    k.mono(86, 500, "Cache: 7 hit(s), 0 miss(es)", 22, GREEN, k.p(1))
    k.mono(86, 532, "Mode:  offline replay (zero inference)", 20, DIM, k.p(1))
    for i, (big, small) in enumerate([("6", "Rust files written"), ("0", "model tokens used"), (f"{RUST['elapsedMs'] / 1000:.1f} s", "replay time in our run")]):
        a, y = k.p(1, .2 * i), 140 + i * 150
        k.box(850, y, 366, 140, a=a)
        k.text(876, y + 18, big, 50, TEAL, "d", a, on=CARD)
        k.text(876, y + 90, small, 23, INK, "r", a, on=CARD)
    k.note("Plus one specification file, spec/architecture.md. Times vary by machine.")


ARRIVE = [("100", "ops", "structured mention notice"), ("20", "dev", "regular message"), ("2", "ops", "general update"),
          ("105", "ops", "own message"), ("12", "ops", "please check this @SELF ..."), ("10", "dev", "hey @selfie lookalike")]


def check(k):
    k.title("STEP 4: CHECK", "Send messages in, read the inbox out", TEAL)
    k.text(64, 134, "Messages in arrival order", 23, SOFT, "b")
    k.text(700, 134, "Unread inbox from the core", 23, SOFT, "b")
    for i, (mid, room, body) in enumerate(ARRIVE):
        a, y, own = k.p(0, .2 + .2 * i), 172 + i * 66, mid == "105"
        k.box(64, y, 500, 56, CARD, RULE, a=a)
        k.text(130, y + 28, mid, 24, SOFT if own else INDIGO, "b", a, "rm", on=CARD)
        k.text(150, y + 28, room, 20, SOFT, "m", a, "lm", on=CARD)
        k.text(206, y + 28, body, 21, SOFT if own else INK, "r", a, "lm", on=CARD, maxw=350)
        if own:
            continue
        p = k.p(1, .15 * CORE["inbox"].index(mid), .7)
        y2 = 172 + CORE["inbox"].index(mid) * 66
        k.arrow(568, y + 28, 694, y2 + 28, INDIGO, p, 2)
        k.box(700, y2, 516, 56, INDIGO_L, INDIGO, a=p)
        k.text(766, y2 + 28, mid, 24, INDIGO, "b", p, "rm", on=INDIGO_L)
        k.text(790, y2 + 28, body, 21, INK, "r", p, "lm", on=INDIGO_L, maxw=410)
    a = k.p(2)
    k.text(700, 516, "105 is missing on purpose", 23, EMBER, "b", a)
    k.text(700, 546, "You sent it, so it is not unread.", 21, INK, "r", a)
    k.note("Fictional messages. Real output of apron_event in the Rust core, compiled for Linux.")


def actions(k):
    k.title("STEP 4: CHECK", "Try the three things a person does next", TEAL)
    cols = [("Resolve", '{"resolved": ["12"]}', "Inbox", " ".join(CORE["resolve_12"]), "12 leaves the inbox", EMBER, 0),
            ("Undo", '{"resolved": []}', "Inbox", " ".join(CORE["undo"]), "12 comes back in order", INDIGO, 1),
            ("Reply", '{"compose": "On it", ...}', "Request", 'reply_to: "12"', "Built, never sent for you", TEAL, 2)]
    for i, (n, sent, lab, got, why, c, cue) in enumerate(cols):
        a, x = k.p(cue), 64 + i * 390
        k.box(x, 144, 372, 300, a=a)
        k.text(x + 24, 162, n, 30, c, "d", a, on=CARD)
        k.text(x + 24, 214, "Event sent", 19, SOFT, "b", a, on=CARD)
        k.text(x + 24, 242, sent, 20, INK, "m", a, on=CARD, maxw=330)
        k.text(x + 24, 292, lab + " returned", 19, SOFT, "b", a, on=CARD)
        k.text(x + 24, 320, got, 24, INK, "m", a, on=CARD, maxw=330)
        k.text(x + 24, 390, why, 22, c, "b", a, on=CARD, maxw=330)
    a = k.p(2, .4)
    k.box(64, 470, 1152, 98, TEAL_L, None, a=a)
    k.text(90, 486, "Full reply request", 19, TEAL, "b", a, on=TEAL_L)
    k.text(90, 520, json.dumps(CORE["reply"]), 21, INK, "m", a, on=TEAL_L, maxw=1110)
    k.note("Values are read from data/example.json, written by example/run_example.py.")


def proof(k):
    k.title("DID IT WORK?", "Look for these two signals", TEAL)
    f = X["fixtures"]
    k.box(64, 140, 562, 430)
    k.text(90, 160, "1. The protocol fixtures pass", 26, TEAL, "b", on=CARD)
    for i in range(30):
        p = k.p(0, .3 + .04 * i, .25)
        k.box(92 + (i % 10) * 50, 214 + (i // 10) * 50, 40, 40, TEAL, None, 6, a=p, on=CARD)
    k.text(90, 384, f"{f['passed']} of {f['total']}", 50, TEAL, "d", k.p(0, 1.3), on=CARD)
    k.para(90, 456, "replay cases match, taken from Apron's own fixtures. The Mac suite has 41 checks. The other 11 need the app.", 21, 510, a=k.p(0, 1.3), on=CARD)
    a = k.p(1)
    k.box(654, 140, 562, 430, a=a)
    k.text(680, 160, "2. An unknown change is refused", 26, EMBER, "b", a, on=CARD)
    k.para(680, 204, "Ask for a new Support filter that has no record:", 21, 510, a=a, on=CARD)
    if a > .5:
        k.panel(680, 274, 510, 170)
        k.mono(700, 292, "author    workflow", 21, GOLD)
        k.mono(700, 324, "pending   integration", 21, GOLD)
        k.mono(700, 368, "Error: Offline replay", 21)
        k.mono(700, 398, "cache miss ... workflow", 21)
    k.text(680, 462, "Exit code 1, no guess", 27, EMBER, "b", a, on=CARD)
    k.para(680, 504, "It stops instead of inventing code.", 21, 510, a=a, on=CARD)
    k.note("Both results come from our run of commit b3f0bf4.")


def finish(k):
    k.title("NEXT", "Build the app on an Apple Silicon Mac", TEAL)
    k.panel(64, 146, 1152, 130, "Command (not run in this video)")
    k.mono(86, 184, "node factory/generate.mjs --product .vibe/reader.json \\", 22)
    k.mono(86, 220, "  --build --preview", 22)
    k.text(64, 312, "It worked if", 25, INK, "b", k.p(0, .3))
    for i, s in enumerate(["the command exits with status 0", 'verification-report.json says "ok": true', "the previews folder holds eight screenshots"]):
        a, y = k.p(0, .5 + .3 * i), 366 + i * 52
        k.dot(78, y + 14, 8, TEAL, a)
        k.text(104, y, s, 25, INK, "r", a)
    a = k.p(1)
    k.text(64, 540, "Relay is signed for local testing only. Do not hand it out.", 23, EMBER, "s", a)
    k.note("Source: configure-apron runbook and apron-testing skill in the repository.")


SCENES = [
    Scene("intro", intro, ["Let's make a Rust version of the Relay chat client, without calling a model.",
                           "We ran every step up to the Mac app build, which needs a Mac."]),
    Scene("choose", choose, ["First, save your choices. The original brief stays untouched.",
                             "Language changes the generated code. The accent color does not."]),
    Scene("plan", plan, ["Next, ask for a plan.", "Each of the seven steps gets a status.",
                         "Reuse means a pinned file already matches your brief."]),
    Scene("replay", replay, ["Now drop the plan flag. The factory writes each file after checking its hash.",
                             "Seven hits, zero misses, about half a second."]),
    Scene("check", check, ["We compiled that Rust code and sent it six messages, out of order.",
                           "The inbox comes back sorted by number: 2, 10, 12, 20, 100.",
                           "Your own message, 105, is left out."]),
    Scene("actions", actions, ["Resolve message 12 and it leaves the inbox.", "Undo, and it returns to its place.",
                               "Reply builds a request for the right message."]),
    Scene("proof", proof, ["How do you know it worked? All 30 protocol replay cases match.",
                           "And when a brief needs code nobody has recorded, the replay stops with an error."]),
    Scene("finish", finish, ["On a Mac, add the build and preview flags to get the full app and its report.",
                             "Then check the report before you trust the app."], hold=1.2),
]
