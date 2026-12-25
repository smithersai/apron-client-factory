"""Engineering: one boolean changes. Why do two steps run again, and not seven?"""
import json, pathlib
from kit import *

ROOT = pathlib.Path(__file__).parent / "data"
TRACE = {r["stepId"]: r for r in json.loads((ROOT / "example.json").read_text())["trace"]}
RUNS = json.loads((ROOT / "authoring.json").read_text())["runs"]
COLD, EDIT = RUNS[0], RUNS[4]
KEYWORD, DIM, HOT = "#9DB2FF", "#9AA3B8", "#F2B48F"

# Verbatim project lines (leading indent removed). check.py compares them with the checkout.
CODE = {
    "history/software-factory/prompts.mjs": ["case \"inbox\":", "inbox: product.features.inbox,"],
    "history/software-factory/cache.mjs": ["for (const file of sortedUpstream) {",
                                           "inputs[\"upstream:\" + file.path] = StepKey.digestInput(file.sha256)"],
    "history/software-factory/engine.mjs": ["const cached = await storeRuntime.runPromise(lookupCache(stepKey, expectedProvenance))",
                                            "if (mode === \"replay\") {",
                                            "throw new OfflineCacheMissError(step.id, step.actionName, stepKey, product.language, provider.identity.model)"],
    "factory/ApronFactory.vibe": ["|> Node.andThen(%, contractsAction.call({ stepId: \"contracts\" }))", "Node.all({"],
    "factory/records/blobs/da513dcc92": ["if activeInboxPolicy.prioritizeMentions && lhs.mentioned != rhs.mentioned {", "return lhs.mentioned"],
}

POS = {"spec": (64, 310), "contracts": (300, 310), "reducer": (570, 160), "inbox": (570, 260),
       "composer": (570, 360), "workflow": (570, 460), "integration": (900, 310)}
EDGES = [("spec", "contracts")] + [("contracts", n) for n in ("reducer", "inbox", "composer", "workflow")] + \
        [(n, "integration") for n in ("reducer", "inbox", "composer", "workflow")]


def graph(k, status, show=lambda n: 1.0, sub=None, w=196, h=72):
    for a, b in EDGES:
        (x1, y1), (x2, y2) = POS[a], POS[b]
        k.arrow(x1 + w + 2, y1 + h / 2, x2 - 4, y2 + h / 2, SOFT, min(show(a), show(b)), 2)
    for n, (x, y) in POS.items():
        c, l = {"plain": (INDIGO, CARD), "same": (TEAL, TEAL_L), "new": (EMBER, EMBER_L)}[status(n)]
        k.box(x, y, w, h, l, c, 10, 2.5 if status(n) == "new" else 1.5, show(n))
        k.text(x + w / 2, y + 12, n, 23, INK, "b", show(n), "ma", on=l)
        k.text(x + w / 2, y + 42, sub(n) if sub else "writes 1 file", 18, c, "m" if sub else "r", show(n), "ma", on=l, maxw=w - 12)


def question(k):
    k.text(64, 84, "ENGINEERING", 20, INDIGO, "b")
    k.text(64, 116, "One boolean, two steps", 60, INK, "d")
    k.panel(64, 220, 1152, 150, "Two versions of the brief: factory/product.json and our saved copy")
    k.mono(90, 264, '- "prioritizeMentions": false,', 26, HOT, k.p(0, .2))
    k.mono(90, 308, '+ "prioritizeMentions": true,', 26, "#7FD6B4", k.p(0, .8))
    for i, (big, s, c, l) in enumerate([("5 steps", "keep their key and are reused", TEAL, TEAL_L), ("2 steps", "get a new key and new code", EMBER, EMBER_L)]):
        a, x = k.p(1, .3 * i), 64 + i * 586
        k.box(x, 404, 566, 160, l, None, a=a)
        k.text(x + 28, 424, big, 50, c, "d", a, on=l)
        k.text(x + 28, 500, s, 25, INK, "r", a, on=l)
    k.note("Traced at commit b3f0bf4 with the project's own key and prompt code.")


def dag(k):
    k.title("factory/ApronFactory.vibe", "Seven actions, four of them in parallel")
    order = {"spec": 0, "contracts": 1, "reducer": 2, "inbox": 2, "composer": 2, "workflow": 2, "integration": 3}
    show = {n: k.p(0, .2 + .35 * v) for n, v in order.items()}
    graph(k, lambda n: "plain", show.get)
    a = k.p(1)
    k.text(64, 420, "Hard file boundary", 23, INDIGO, "b", a)
    k.para(64, 452, "Each action may read only the files that it declares.", 21, 420, a=a)
    k.para(900, 420, "Integration reads all six files before it.", 21, 300, a=a)
    k.note("Every later step also reads the spec file. Source: stepDefinitions() and Node.all")


def slices(k):
    k.title("prompts.mjs: specSliceFor()", "Each step sees only its part of the brief")
    k.panel(64, 144, 560, 270, "history/software-factory/prompts.mjs")
    src = ['case "inbox":', "  return {", "    version: product.version,", "    protocol: product.protocol,",
           "    language: product.language,", "    inbox: product.features.inbox,", "  }"]
    for i, s in enumerate(src):
        k.mono(88, 184 + i * 31, s, 20, HOT if "features" in s else KEYWORD if i < 2 else "#E8EBF4", k.p(0, .1))
    k.text(700, 144, "Did the step's slice change?", 23, SOFT, "b")
    for i, (n, r) in enumerate(TRACE.items()):
        a, y, yes = k.p(1, .12 * i), 182 + i * 56, r["briefSliceChanged"]
        l = EMBER_L if yes else CARD
        k.box(700, y, 516, 48, l, EMBER if yes else RULE, a=a)
        k.text(724, y + 24, n, 23, INK, "b", a, "lm", on=l)
        k.text(1192, y + 24, "changed" if yes else "same", 22, EMBER if yes else SOFT, "s", a, "rm", on=l)
    a = k.p(2)
    k.box(64, 440, 560, 130, EMBER_L, None, a=a)
    k.para(90, 460, "The slice explains inbox. It does not explain integration, whose slice is the same.", 24, 510, a=a, on=EMBER_L)
    k.note("Right: measured by example/trace_keys.mjs for this edit.")


def key(k):
    k.title("cache.mjs: computeStepKey()", "The key also covers every upstream file")
    parts = [("Step and version", INDIGO), ("Prompt and slice", INDIGO), ("Model and provider", INDIGO), ("Upstream file hashes", EMBER)]
    for i, (s, c) in enumerate(parts):
        a, y = k.p(0, .2 * i), 144 + i * 62
        l = EMBER_L if c == EMBER else CARD
        k.box(64, y, 330, 50, l, c, a=a)
        k.text(229, y + 25, s, 22, INK, "s", a, "mm", on=l)
        k.arrow(400, y + 25, 520, 262, c, k.p(0, .3 + .2 * i))
    a = k.p(0, 1)
    k.box(528, 216, 250, 92, INDIGO_L, INDIGO, a=a)
    k.text(653, 246, "StepKey.content", 23, INDIGO, "m", a, "mm", on=INDIGO_L)
    k.text(653, 280, "one hash", 20, INK, "r", a, "mm", on=INDIGO_L)
    k.arrow(784, 262, 856, 262, INDIGO, k.p(0, 1.2))
    a = k.p(0, 1.4)
    k.box(862, 216, 354, 92, NIGHT, None, a=a)
    k.text(1039, 262, TRACE["integration"]["after"][:17] + "...", 23, "#FFFFFF", "m", a, "mm", on=NIGHT, maxw=330)
    k.panel(64, 418, 1152, 150, "history/software-factory/cache.mjs")
    a = k.p(1)
    k.mono(88, 456, "for (const file of sortedUpstream) {", 21, KEYWORD, a)
    k.mono(88, 490, '  inputs["upstream:" + file.path] = StepKey.digestInput(file.sha256)', 21, HOT, a, maxw=1100)
    k.mono(88, 524, "}", 21, KEYWORD, a)
    k.note("Simplified: the key also covers tools, declared outputs and the read and write sets.")


def result(k):
    k.title("THE TRACE", "The change travels along the file edges")
    p1, p2 = k.p(0) > .5, k.p(1) > .5
    hot = lambda n: (n == "inbox" and p1) or (n == "integration" and p2)
    graph(k, lambda n: "new" if hot(n) else "same", sub=lambda n: TRACE[n]["after" if hot(n) else "before"][:13])
    a = k.p(0, .2)
    k.text(64, 160, "inbox", 24, EMBER, "b", a)
    k.para(64, 192, "Its slice of the brief changed, so its key and its file changed.", 21, 400, a=a)
    a = k.p(1, .2)
    k.text(900, 160, "integration", 24, EMBER, "b", a)
    k.para(900, 192, "Its slice is the same. One input is new: src/inbox.swift.", 21, 310, a=a)
    a = k.p(2)
    k.text(64, 440, "Five keys are identical", 24, TEAL, "b", a)
    k.para(64, 472, "Green steps can be reused as they are.", 21, 400, a=a)
    k.note("Key prefixes are real, from the pinned records in factory/records/manifest.json")


def engine(k):
    k.title("engine.mjs: runFactory()", "Hit, refuse or author")
    k.box(64, 206, 230, 84, INDIGO_L, INDIGO)
    k.text(179, 234, "lookupCache", 22, INDIGO, "m", anchor="mm", on=INDIGO_L)
    k.text(179, 264, "by step key", 20, INK, anchor="mm", on=INDIGO_L)
    rows = [("Hit", "Verify hashes and evidence, then write file", TEAL, TEAL_L, 0, 144),
            ("Miss, offline", "Stop with OfflineCacheMissError", EMBER, EMBER_L, 1, 222),
            ("Miss, with --author", "Ask the hosted model, then record the result", INDIGO, INDIGO_L, 2, 300)]
    for n, s, c, l, cue, y in rows:
        p = k.p(cue)
        k.arrow(298, 248, 404, y + 33, c, p)
        k.box(410, y, 806, 66, l, c, a=p)
        k.text(432, y + 33, n, 23, c, "b", p, "lm", on=l)
        k.text(690, y + 33, s, 22, INK, "r", p, "lm", on=l, maxw=515)
    k.panel(64, 394, 1152, 180, "history/software-factory/engine.mjs (argument lists shortened)")
    k.mono(88, 427, "const cached = ... lookupCache(stepKey, expectedProvenance)", 21, a=k.p(0))
    k.mono(88, 459, 'if (mode === "replay") {', 21, KEYWORD, k.p(1))
    k.mono(88, 491, "  throw new OfflineCacheMissError(step.id, ...)", 21, HOT, k.p(1))
    k.mono(88, 523, "}", 21, KEYWORD, k.p(1))
    k.note("Our offline replay of this edit: 7 hits, 0 misses, because both variants are pinned.")


def cost(k):
    k.title("RECORDED COST", "Tokens per step, first run and mentions edit")
    order = ["spec", "contracts", "reducer", "inbox", "composer", "workflow", "integration"]
    x0, scale = 230, 560 / 100000
    for v in (0, 25, 50, 75, 100):
        x = x0 + v * 1000 * scale
        k.line([(x, 176), (x, 540)], RULE, 1.5)
        k.text(x, 546, f"{v}k", 18, SOFT, anchor="ma")
    k.box(64, 138, 18, 18, "#8A90A0", None, 4)
    k.text(92, 136, "First Swift run, 7 steps", 20, INK)
    k.box(370, 138, 18, 18, EMBER, None, 4)
    k.text(398, 136, "Mentions edit, 2 steps", 20, INK)
    for i, n in enumerate(order):
        y = 182 + i * 51
        c, e = [next(s for s in r["steps"] if s["stepId"] == n) for r in (COLD, EDIT)]
        k.text(x0 - 14, y + 20, n, 21, INK, "s", anchor="rm")
        k.box(x0, y, c["tokens"] * scale * k.p(0, .1 * i, .7), 19, "#8A90A0", None, 3)
        if e["tokens"]:
            k.box(x0, y + 21, e["tokens"] * scale * k.p(1, 0, .7), 19, EMBER, None, 3)
        else:
            k.text(x0 + 6, y + 21, "reused, 0", 18, TEAL, "s", k.p(1, .3))
    for i, (r, c, s) in enumerate([(COLD, SOFT, "First run"), (EDIT, EMBER, "Edit")]):
        a, y = k.p(i, .5), 144 + i * 150
        k.box(860, y, 356, 136, a=a)
        k.text(884, y + 14, s, 21, c, "b", a, on=CARD)
        k.text(884, y + 42, f"{r['tokens'] / 1000:.0f}k tokens", 36, INK, "d", a, on=CARD)
        k.text(884, y + 94, f"{r['elapsedMs'] / 60000:.1f} minutes", 23, SOFT, "r", a, on=CARD)
    a = k.p(2)
    k.box(860, 444, 356, 130, EMBER_L, None, a=a)
    k.para(884, 460, "Single runs, not a benchmark. The first run failed 6 checks and was fixed later.", 21, 312, a=a, on=EMBER_L)
    k.note("Source: factory/authoring.json, runs 1 and 5. Model steps only, no build time.")


def outcome(k):
    k.title("THE RESULT", "New rule, same protocol")
    a, b = RUNS[2]["acceptance"]["observedOrder"], EDIT["acceptance"]["observedOrder"]
    k.text(64, 170, "By ID", 23, SOFT, "b", anchor="lm")
    k.text(64, 310, "Mentions first", 23, EMBER, "b", anchor="lm")
    for n in a:
        m, x1, x2 = n in ("12", "100"), 280 + a.index(n) * 130, 280 + b.index(n) * 130
        c, l = (EMBER, EMBER_L) if m else (INDIGO, CARD)
        k.box(x1, 142, 100, 56, l, c)
        k.text(x1 + 50, 170, n, 25, c, "b", anchor="mm", on=l)
        p = k.p(0, .3, .9)
        k.arrow(x1 + 50, 202, x2 + 50, 278, c, p, 2)
        k.box(x2, 282, 100, 56, l, c, a=p)
        k.text(x2 + 50, 310, n, 25, c, "b", p, "mm", on=l)
    k.para(960, 146, "12 and 100 mention you. Both groups stay in number order.", 21, 256)
    k.panel(64, 366, 1152, 106, "Generated src/inbox.swift")
    k.mono(88, 397, "if activeInboxPolicy.prioritizeMentions && lhs.mentioned != rhs.mentioned {", 20, KEYWORD, k.p(0), 1100)
    k.mono(88, 426, "    return lhs.mentioned", 20, HOT, k.p(0))
    for i, (h, s) in enumerate([("Limit 1", "Any byte change in inbox.swift re-runs integration, even if its functions look the same."),
                                ("Limit 2", "Hashes catch changes. They do not prove which model wrote a file.")]):
        q, x = k.p(1 + i), 64 + i * 586
        k.box(x, 488, 566, 98, INDIGO_L, None, a=q)
        k.text(x + 22, 500, h, 20, INDIGO, "b", q, on=INDIGO_L)
        k.para(x + 22, 526, s, 20, 526, 1.3, a=q, on=INDIGO_L)
    k.text(64, 600, "Orders recorded by the project on macOS. We replayed this Swift source but did not compile it.", 18, SOFT)


SCENES = [
    Scene("question", question, ["Put mentions first in the inbox. That is one value in the brief.",
                                 "Only two of the seven steps need new code. Let's trace why."]),
    Scene("dag", dag, ["Four feature steps run side by side, then integration joins them.",
                       "Each step can read only the files it declares."]),
    Scene("slices", slices, ["First, the brief is cut up. The inbox step gets the inbox section.",
                             "For our edit, only the inbox slice changes.",
                             "So why does integration run again too?"]),
    Scene("key", key, ["Each step has a key: one hash over the inputs that shape its output.",
                       "That includes the hash of every upstream file the step reads."]),
    Scene("result", result, ["Inbox gets a new key because its instructions changed.",
                             "Integration gets one because it reads the new inbox file.",
                             "The other five keys match exactly."]),
    Scene("engine", engine, ["The engine looks up each key. A hit is verified before the file is written.",
                             "Offline, a miss is an error.", "Only the author flag lets it call a model."]),
    Scene("cost", cost, ["In the recorded first run, seven steps used about 309 thousand tokens.",
                         "The mentions edit used about 121 thousand, for two steps.",
                         "These are single runs, so read them as examples."]),
    Scene("outcome", outcome, ["The recorded inbox now starts with 12 and 100, the two mentions.",
                               "The trade-off: tracking whole files is safe, but can repeat work.",
                               "And a hash shows that a file is unchanged, not who wrote it."], hold=1.2),
]
