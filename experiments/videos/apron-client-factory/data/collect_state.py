#!/usr/bin/env python3
"""Recount the State video's repository figures from anonymous, read-only Git clones.

Usage: collect_state.py --work DIR [--write FILE]
Clones are bare, blobless and pinned by commit, so the commit counts are stable.
Pull request refs are live and are stored with the time they were counted.
Author identities are only counted, never stored.
"""
import argparse, collections, datetime, json, os, pathlib, subprocess

REPOS = {
    "smithersai/apron-client-factory": "b3f0bf47a44e2b1b0c709fbafe8be0612bb22985",
    "shazow/apron": "63b1bd84084f4c26e8876ab176ee256ac5478d8e",
    "apron-chat/apron-web": "5fe04986d41e20ae413d6105a0b48ab5a3b63d65",
    "apron-chat/apron-server-go": "a1a43f90e36a0466a14d2184abf5b4ecdba337a8",
    "apron-chat/apron-server-cloudflare": "00801f205a8064f7f0c6924498b5b06911f2a10d",
    "vrypan/SideTable": "c7bc1aa92ac241b6fbfb8730978ca10a53498c12",
    "stevedylandev/whisk": "909bf26f1fe8a81aace211318c95bee0dbaa0fc0",
}
CORE = ["shazow/apron", "apron-chat/apron-web", "apron-chat/apron-server-go", "apron-chat/apron-server-cloudflare"]
PINNED_PROTOCOL = "528b570efebcefe241834f6a073476a254aa61f6"
ENV = dict(os.environ, GIT_TERMINAL_PROMPT="0")


def git(*args, cwd=None):
    return subprocess.run(["git", "-c", "credential.helper=", *args], cwd=cwd, env=ENV,
                          check=True, text=True, capture_output=True).stdout.strip()


def main():
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--work", required=True, type=pathlib.Path)
    p.add_argument("--write", type=pathlib.Path)
    a = p.parse_args()
    a.work.mkdir(parents=True, exist_ok=True)
    rows, monthly = {}, collections.Counter()
    for name, sha in REPOS.items():
        url, path = "https://github.com/" + name, a.work / name.replace("/", "_")
        if not path.exists():
            git("clone", "-q", "--bare", "--filter=blob:none", url, str(path))
        dates = sorted(datetime.datetime.fromisoformat(d).astimezone(datetime.timezone.utc)
                       for d in git("log", "--format=%aI", sha, cwd=path).splitlines())
        rows[name] = {
            "sha": sha, "commits": len(dates),
            "authorAddresses": len(set(git("log", "--format=%ae", sha, cwd=path).splitlines())),
            "firstCommit": dates[0].date().isoformat(), "lastCommit": dates[-1].date().isoformat(),
            "tags": len(git("tag", "--merged", sha, cwd=path).splitlines()),
            "pullRequestRefs": len(git("ls-remote", url, "refs/pull/*/head").splitlines()),
        }
        if name in CORE:
            monthly.update(d.strftime("%Y-%m") for d in dates)
    protocol = a.work / "shazow_apron"
    result = {
        "countedAt": datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%MZ"),
        "repositories": rows, "coreRepositories": CORE, "coreCommitsByMonth": dict(sorted(monthly.items())),
        "protocolCommitsSincePin": int(git("rev-list", "--count", f"{PINNED_PROTOCOL}..{REPOS['shazow/apron']}", cwd=protocol)),
        "unavailable": ["users", "downloads", "GitHub stars and forks", "revenue"],
    }
    text = json.dumps(result, indent=1) + "\n"
    if a.write:
        a.write.write_text(text)
    print(text)


if __name__ == "__main__":
    main()
