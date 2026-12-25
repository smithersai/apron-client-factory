#!/usr/bin/env python3
"""Checked example behind the product and engineering videos.

Usage: run_example.py --repo CHECKOUT --out NEW_DIR [--node NODE]

1. Saves two briefs with the project's own chooser (Rust, and Swift mentions first).
2. Plans and replays them offline with the project's own factory. No model calls.
3. Compiles the generated Rust core for this machine as a shared library.
   This is NOT the project's macOS app build. It covers the core only.
4. Drives apron_event over the C ABI and compares results with the project's
   fixtures and with the inbox order its macOS checks recorded.
5. Traces why the mentions edit changes two of the seven step keys.

The checkout must already be prepared (bun run prepare:factory) and the crates fetched
(cargo fetch --locked --manifest-path clients/rust/Cargo.toml).
"""
import argparse, ctypes, json, os, pathlib, platform, re, shutil, subprocess

HERE = pathlib.Path(__file__).resolve().parent


def sh(cmd, cwd, env=None, expect=0):
    r = subprocess.run([str(c) for c in cmd], cwd=cwd, env=env, text=True, capture_output=True)
    if r.returncode != expect:
        raise SystemExit(f"{cmd} exited {r.returncode}, expected {expect}\n{r.stdout}{r.stderr}")
    return r.stdout + r.stderr


class Core:
    """The three-function C ABI of a generated Relay core."""

    def __init__(self, path):
        self.lib = ctypes.CDLL(str(path))
        self.lib.apron_event.argtypes = [ctypes.c_char_p]
        self.lib.apron_event.restype = ctypes.c_void_p
        self.lib.apron_free.argtypes = [ctypes.c_void_p]
        self.lib.apron_free.restype = None
        self.lib.apron_triage.restype = ctypes.c_int

    def raw(self, data):
        ptr = self.lib.apron_event(data)
        try:
            return ctypes.string_at(ptr).decode()
        finally:
            self.lib.apron_free(ptr)

    def event(self, value):
        return json.loads(self.raw(json.dumps(value).encode()))


def build_core(repo, workspace, out):
    """Same crate settings as history/software-factory/build.mjs, but a cdylib."""
    bridge = out / "bridge"
    bridge.mkdir()
    shutil.copyfile(repo / "clients/rust/Cargo.lock", bridge / "Cargo.lock")
    (bridge / "Cargo.toml").write_text(
        '[package]\nname = "relay"\nversion = "0.1.0"\nedition = "2021"\n'
        '[lib]\ncrate-type = ["cdylib"]\npath = '
        + json.dumps(str(workspace / "src/integration.rs"))
        + '\n[dependencies]\nserde_json = "1"\n[profile.release]\npanic = "abort"\nopt-level = "s"\n'
    )
    sh(["cargo", "build", "--release", "--locked", "--offline", "-j", "1"], bridge)
    ext = "dylib" if platform.system() == "Darwin" else "so"
    return bridge / "target/release" / f"librelay.{ext}"


def check_fixtures(core, repo):
    """The 15 upstream replay variants, with and without a jsonrpc key."""
    passed, failed, snapshots = 0, [], 0
    for path in sorted((repo / "history/apron/fixtures").glob("*.json")):
        fixture = json.loads(path.read_text())
        for variant in fixture["variants"]:
            for extra in (False, True):
                state, ok = core.event({"reset": True}), True
                for step in variant["steps"]:
                    if "receive" in step:
                        frame = dict(step["receive"], **({"jsonrpc": "2.0"} if extra else {}))
                        state = core.event({"frame": frame})
                    else:
                        snapshots += 1
                        ok &= {"rooms": state["rooms"]} == step["expect"]
                snapshots += 1
                ok &= {"rooms": state["rooms"]} == fixture["expected"]
                passed += ok
                if not ok:
                    failed.append(f"{path.stem}/{variant['name']}/{'extra' if extra else 'plain'}")
    return {"passed": passed, "total": passed + len(failed), "failed": failed, "snapshots": snapshots}


def message(room, mid, who, text, mentions=None):
    body = {"text": text, **({"mentions": mentions} if mentions else {})}
    return {"frame": {"method": "message", "params": {
        "room_id": room, "message_id": mid, "log_id": mid, "from": {"user_id": who, "name": who}, "body": body}}}


def check_inbox(core):
    """Fictional messages. Arrival order is shuffled so numeric sorting is visible."""
    core.event({"reset": True, "user": "self"})
    for item in [
        message("ops", "100", "erin", "structured mention notice", ["self"]),
        message("dev", "20", "dave", "regular message"),
        message("ops", "2", "alice", "general update"),
        message("ops", "105", "self", "own message"),
        message("ops", "12", "carol", "please check this @SELF right now"),
    ]:
        core.event(item)
    ids = lambda out: [m["message_id"] for m in out["inbox"]]
    result = {"triage": core.lib.apron_triage()}
    result["inbox"] = ids(core.event(message("dev", "10", "bob", "hey @selfie lookalike")))
    result["key_j"] = core.event({"key": "j", "index": 0})["index"]
    result["reply"] = core.event({"compose": "On it", "mode": "Reply", "target": "12", "room": "ops"})["request"]
    result["resolve_12"] = ids(core.event({"resolved": ["12"]}))
    result["undo"] = ids(core.event({"resolved": []}))
    result["focus"] = core.event({"focus": [
        {"message_id": "1", "body": {"text": "INCIDENT open"}}, {"message_id": "2", "body": {"text": "lunch?"}}]})["ids"]
    result["malformed"] = core.raw(b"not json")
    order = ["2", "10", "12", "20", "100"]
    assert result == {
        "triage": 1, "inbox": order, "key_j": 1,
        "reply": {"body": {"text": "On it"}, "reply_to": {"message_id": "12"}, "room_id": "ops"},
        "resolve_12": ["2", "10", "20", "100"], "undo": order, "focus": ["1"], "malformed": "{}",
    }, result
    return result


def main():
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--repo", required=True, type=pathlib.Path)
    p.add_argument("--out", required=True, type=pathlib.Path)
    p.add_argument("--node", default="node", help="Node 24.2 or later (project CI pins 26.15.1)")
    a = p.parse_args()
    repo, out = a.repo.resolve(), a.out.resolve()
    out.mkdir(parents=True)  # refuses to reuse a directory
    node = lambda *args, expect=0: sh([a.node, *args], repo, expect=expect)

    briefs = {
        "rust": ["--language", "rust", "--accent", "teal"],
        "mentions": ["--inbox", "mentions"],
        "support": ["--workflow-label", "Support", "--workflow-triggers", "billing,refund",
                    "--workflow-draft", "I am reviewing your billing request and will reply shortly."],
    }
    plans, runs = {}, {}
    for name, flags in briefs.items():
        node("factory/choose.mjs", *flags, "--out", out / f"{name}.json")
        text = node("factory/generate.mjs", "--product", out / f"{name}.json", "--plan")
        plans[name] = {m[2]: m[1] for m in re.finditer(r"^(reuse|author|pending)\s+(\w+)", text, re.M)}
    assert set(plans["rust"].values()) == {"reuse"} and len(plans["rust"]) == 7
    assert plans["support"]["workflow"] == "author" and plans["support"]["integration"] == "pending"

    for name, product in [("swift", "factory/product.json"), ("rust", out / "rust.json"), ("mentions", out / "mentions.json")]:
        node("factory/generate.mjs", "--product", product, "--out", out / f"run-{name}")
        r = json.loads((out / f"run-{name}/run-report.json").read_text())
        assert (r["hits"], r["misses"], r["tokens"]) == (7, 0, 0)
        runs[name] = {"hits": r["hits"], "misses": r["misses"], "tokens": r["tokens"], "elapsedMs": round(r["elapsedMs"]),
                      "steps": [{k: s[k] for k in ("stepId", "stepKey", "path", "sha256", "cache")} for s in r["steps"]]}
    refused = node("factory/generate.mjs", "--product", out / "support.json", "--out", out / "run-support", expect=1)
    assert "Offline replay cache miss for ApronFactory/workflow" in refused

    core = Core(build_core(repo, out / "run-rust/workspace", out))
    fixtures = check_fixtures(core, repo)
    assert not fixtures["failed"], fixtures
    trace = json.loads(node(HERE / "trace_keys.mjs", repo, out / "mentions.json"))
    result = {
        "commit": sh(["git", "rev-parse", "HEAD"], repo).strip() if (repo / ".git").exists() else None,
        "platform": f"{platform.system()} {platform.machine()}",
        "node": node("--version").strip(), "rustc": sh(["rustc", "--version"], repo).strip(),
        "macosAppBuilt": False, "plans": plans, "runs": runs,
        "supportReplay": {"exit": 1, "error": re.search(r"Error: (.*?) \(", refused)[1]},
        "fixtures": fixtures, "core": check_inbox(core), "trace": trace,
    }
    (out / "results.json").write_text(json.dumps(result, indent=1) + "\n")
    print(json.dumps({k: result[k] for k in ("platform", "plans", "fixtures", "core")}, indent=1))
    print("OK", out / "results.json")


if __name__ == "__main__":
    main()
