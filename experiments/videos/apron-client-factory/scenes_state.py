"""State: who builds Apron clients, and where does this factory stand?"""
import json, pathlib
from kit import *

D = json.loads((pathlib.Path(__file__).parent / "data/state.json").read_text())
R, DAY = D["repositories"], "25 Dec 2026"
ME = R["smithersai/apron-client-factory"]


def intro(k):
    k.text(64, 150, "STATE OF THE PROJECT", 20, INDIGO, "b")
    k.text(64, 184, "Apron Client Factory", 68, INK, "d")
    k.text(64, 276, f"Public evidence as of {DAY}", 28, SOFT)
    for i, (head, sub, c, l) in enumerate([
        ("One brief", "factory/product.json", INDIGO, INDIGO_L),
        ("Seven steps", "a Smithers workflow", TEAL, TEAL_L),
        ("A Relay client", "Swift or Rust core, macOS app", EMBER, EMBER_L)]):
        a, x = k.p(0, .3 + i * .35), 64 + i * 396
        k.box(x, 380, 340, 130, l, c, a=a)
        k.text(x + 24, 404, head, 30, c, "b", a, on=l)
        k.text(x + 24, 454, sub, 20, INK, "r", a, on=l, maxw=300)
        if i:
            k.arrow(x - 50, 445, x - 8, 445, SOFT, k.p(0, .2 + i * .35))


def history(k):
    k.title("PROJECT HISTORY", "Thirteen commits in three days")
    y = 210
    k.line([(110, y), (1170, y)], RULE, 4)
    marks = [(150, "16 Dec", "Started, then restarted", "Generation claims were retracted the same day. Real, sealed author records replaced templates.", EMBER, 1),
             (500, "17-18 Dec", "Sign-in and focus fixes", "Existing Apron accounts, a Safari fallback, unread counts and keyboard focus.", TEAL, 1),
             (850, "18 Dec", "Tool upgrade", "New Node, Smithers and Effect versions, then an update to the workflow code.", INDIGO, 2)]
    for i, (x, day, head, body, c, cue) in enumerate(marks):
        a, told = k.p(0, .2 + .3 * i), k.p(cue, 1.6 * i if cue == 1 else 0)
        k.dot(x, y, 11, c, a)
        k.text(x - 12, y - 62, day, 24, c, "b", a)
        k.box(x - 20, 244, 326, 210, CARD, RULE, a=a)
        k.text(x, 262, head, 23, INK, "b", a, on=CARD, maxw=290)
        k.para(x, 304, body, 20, 288, color=SOFT, a=told, on=CARD)
    a = k.p(2, .5)
    k.text(64, 500, f"Tags: {ME['tags']}", 26, INK, "b", a)
    k.text(210, 500, f"Pull requests: {ME['pullRequestRefs']}, merged", 26, INK, "b", a)
    k.text(560, 500, "Builds: ad hoc signed, for local testing", 26, INK, "b", a)
    k.note("Source: Git history at b3f0bf4 (dates in UTC), pull request refs, README.")


def works(k):
    k.title("WORKFLOWS TODAY", "Three client variants replay offline")
    heads = [("Variant", 90), ("Pinned steps", 520), ("Desktop checks", 730), ("Unread order", 950)]
    k.box(64, 140, 1152, 262)
    for s, x in heads:
        k.text(x, 160, s, 20, SOFT, "b", on=CARD)
    for i, (n, order) in enumerate([("Swift, by message ID", "2 10 12 20 100"), ("Rust, by message ID", "2 10 12 20 100"), ("Swift, mentions first", "12 100 2 10 20")]):
        a, y = k.p(0, .3 + .25 * i), 208 + i * 62
        k.line([(84, y - 10), (1196, y - 10)], RULE, 1.5)
        k.text(90, y + 6, n, 25, INK, "s", a, on=CARD)
        k.text(520, y + 6, "7 of 7", 25, TEAL, "b", a, on=CARD)
        k.text(730, y + 6, "41 of 41", 25, TEAL, "b", a, on=CARD)
        k.text(950, y + 8, order, 22, INK, "m", a, on=CARD, maxw=250)
    a = k.p(1)
    k.box(64, 426, 562, 140, TEAL_L, None, a=a)
    k.text(88, 444, "Offline by default", 24, TEAL, "b", a, on=TEAL_L)
    k.para(88, 482, "15 pinned records cover all three variants. Replay calls no model.", 21, 510, a=a, on=TEAL_L)
    a = k.p(2)
    k.box(654, 426, 562, 140, EMBER_L, None, a=a)
    k.text(678, 444, "New behavior is opt-in", 24, EMBER, "b", a, on=EMBER_L)
    k.para(678, 482, "It needs a hosted Gemini subscription and a review of the new code.", 21, 510, a=a, on=EMBER_L)
    k.note("Source: factory/authoring.json, recorded by the project on macOS. Not rerun here.")


def growth(k):
    k.title("PROTOCOL ACTIVITY", "Apron itself is about three months old")
    months = list(D["coreCommitsByMonth"].items())
    base, top = 500, 190
    for v in (0, 100, 200, 300):
        y = base - v * .9
        k.line([(130, y), (760, y)], RULE, 1.5)
        k.text(116, y, str(v), 18, SOFT, anchor="rm")
    names = {"2026-09": "Sep", "2026-10": "Oct", "2026-11": "Nov", "2026-12": "Dec"}
    sub = {"2026-09": "from the 19th", "2026-12": "to the 23rd"}
    for i, (m, v) in enumerate(months):
        p, x = k.p(0, .2 + .15 * i, .8), 165 + i * 150
        k.box(x, base - v * .9 * p, 96, v * .9 * p, INDIGO, None, 4)
        k.text(x + 48, base - v * .9 - 30, str(v), 23, INK, "b", k.p(0, .8 + .15 * i), "ma")
        k.text(x + 48, base + 10, names[m], 21, INK, "s", anchor="ma")
        if m in sub:
            k.text(x + 48, base + 36, sub[m], 18, SOFT, anchor="ma")
    k.text(64, 134, "Commits per month, protocol plus three reference projects", 21, SOFT)
    a = k.p(1)
    k.box(810, 176, 406, 360, a=a)
    k.text(836, 196, "Protocol", 21, SOFT, "b", a, on=CARD)
    k.text(836, 224, "Version 11", 38, INK, "d", a, on=CARD)
    k.para(836, 290, f"The factory pins the text of 15 Dec. Main has {D['protocolCommitsSincePin']} later commits, still version 11.", 22, 354, a=a, on=CARD)
    k.para(836, 440, "Commits show work, not people using it.", 22, 354, color=EMBER, face="s", a=a, on=CARD)
    k.note("Source: Git history of apron, apron-web, apron-server-go, apron-server-cloudflare. Merges included.")


def rivals(k):
    k.title("COMPETITION", "Other clients already speak Apron")
    items = [("apron-web", "Browser", "Reference client, live at web.apron.chat", R["apron-chat/apron-web"], INDIGO),
             ("SideTable", "macOS 15+", "Native app with a .dmg and update checks", R["vrypan/SideTable"], TEAL),
             ("whisk", "Terminal", "Marked as early development", R["stevedylandev/whisk"], SOFT),
             ("Relay", "macOS 14+, Apple Silicon", "This project. Build it yourself, no download", ME, EMBER)]
    k.text(780, 138, "Commits", 20, SOFT, "b")
    k.text(1060, 138, "Last commit", 20, SOFT, "b")
    for i, (n, plat, what, r, c) in enumerate(items):
        a, y = k.p([0, 0, 1, 2][i], [.2, 1.6, 0, 0][i]), 172 + i * 102
        k.box(64, y, 1152, 88, EMBER_L if n == "Relay" else CARD, c if n == "Relay" else RULE, a=a)
        on = EMBER_L if n == "Relay" else CARD
        k.text(88, y + 14, n, 27, c if c != SOFT else INK, "b", a, on=on)
        k.text(260, y + 18, plat, 22, INK, "s", a, on=on, maxw=480)
        k.text(88, y + 52, what, 20, SOFT, "r", a, on=on, maxw=600)
        k.box(780, y + 34, 170 * r["commits"] / 430 * a, 20, c, None, 4)
        k.text(790 + 170 * r["commits"] / 430, y + 44, str(r["commits"]), 21, INK, "b", a, "lm", on=on)
        day, mon = int(r["lastCommit"][8:]), {"10": "Oct", "12": "Dec"}[r["lastCommit"][5:7]]
        k.text(1060, y + 44, f"{day} {mon}", 22, INK, "s", a, "lm", on=on)
    k.note(f"Source: each project's README and Git history, counted {DAY}.")


def unknown(k):
    k.title("ADOPTION", "What the public record does not show", EMBER)
    for i, (n, why) in enumerate([("Users", "No published count"), ("Downloads", "No release to download"),
                                  ("Stars and forks", "GitHub API not available here"), ("Revenue", "Nothing published")]):
        a, x, y = k.p(0, .2 + .2 * i), 64 + (i % 2) * 586, 150 + (i // 2) * 150
        k.box(x, y, 566, 130, a=a)
        k.text(x + 26, y + 20, n, 27, INK, "b", a, on=CARD)
        k.text(x + 26, y + 60, "Unavailable", 25, EMBER, "b", a, on=CARD)
        k.text(x + 210, y + 63, why, 21, SOFT, "r", a, on=CARD, maxw=340)
    a = k.p(1)
    k.box(64, 462, 1152, 104, INDIGO_L, None, a=a)
    k.text(90, 480, "Bottom line", 21, INDIGO, "b", a, on=INDIGO_L)
    k.text(90, 514, "A young experiment with recorded passing checks. Outside adoption is not yet visible.", 25, INK, "s", a, on=INDIGO_L, maxw=1100)
    k.note(f"Checked {DAY}. We label missing figures instead of estimating them.")


SCENES = [
    Scene("intro", intro, ["This project turns one product brief into a native chat client.",
                           "The chat protocol is called Apron. The client is called Relay."]),
    Scene("history", history, ["The public history is short: thirteen commits, 16 to 18 December 2026.",
                               "On day one the team withdrew early generation claims and started again with sealed records.",
                               "There are no tagged releases. Builds are signed only for local testing."]),
    Scene("works", works, ["Three variants are ready today. The project recorded 41 of 41 desktop checks for each.",
                           "Anyone with the repository can replay them offline, with no model calls.",
                           "Anything new needs a hosted model, and a person to review its code."]),
    Scene("growth", growth, ["The protocol and its reference projects started in September and have stayed busy.",
                             "The factory targets version 11, which is still the current version."]),
    Scene("rivals", rivals, ["Relay has company. There is a reference web client, and a Mac app called SideTable.",
                             "whisk covers the terminal, but has been quiet since October.",
                             "What sets Relay apart is how it is made: you edit a brief, not the client."]),
    Scene("unknown", unknown, ["We found no public figures for users, downloads or revenue.",
                               "In short: its recorded checks pass, it is very new, and adoption is unproven."], hold=1.2),
]
