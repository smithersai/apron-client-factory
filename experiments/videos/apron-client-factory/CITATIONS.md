# Sources

Read on 25 December 2026. Project files are at commit [`b3f0bf4`](https://github.com/smithersai/apron-client-factory/tree/b3f0bf47a44e2b1b0c709fbafe8be0612bb22985). Dates in the videos are UTC.

## State

| Claim | Source |
| --- | --- |
| 13 commits from 16 to 18 December, no tags, one pull request (merged in `a59e5ff`) | Git history and `refs/pull/*`, in `data/state.json` |
| Early generation claims retracted, then sealed records | Commits `214fc12`, `4b8e9d2`, `7e1205d` |
| Sign-in, Safari fallback, unread counts and focus | Commits `9c3a3a4`, `167ca39`, `fbc68ff`, `b7313cb` |
| Tool upgrade, then workflow code update | Commits `fb376f5`, `b3f0bf4` |
| Three variants, 41 of 41 checks, observed inbox order | `factory/authoring.json`, runs 3, 4 and 5 |
| 15 records | `factory/records/manifest.json` |
| Hosted authoring is opt-in and needs review; ad hoc signing; Apple Silicon and macOS 14 | `README.md`, `.agents/skills/configure-apron/references/runbook.md` |
| Commits per month | Git history of [apron](https://github.com/shazow/apron/tree/63b1bd84084f4c26e8876ab176ee256ac5478d8e), [apron-web](https://github.com/apron-chat/apron-web/tree/5fe04986d41e20ae413d6105a0b48ab5a3b63d65), [apron-server-go](https://github.com/apron-chat/apron-server-go/tree/a1a43f90e36a0466a14d2184abf5b4ecdba337a8), [apron-server-cloudflare](https://github.com/apron-chat/apron-server-cloudflare/tree/00801f205a8064f7f0c6924498b5b06911f2a10d) |
| Protocol version 11, four commits after the pinned text | [PROTOCOL.md](https://github.com/shazow/apron/blob/63b1bd84084f4c26e8876ab176ee256ac5478d8e/PROTOCOL.md) and history since `528b570`, the commit cited in `NOTICE.md` |
| SideTable: macOS 15, `.dmg`, update checks | [README](https://github.com/vrypan/SideTable/blob/c7bc1aa92ac241b6fbfb8730978ca10a53498c12/README.md) |
| whisk: terminal client in early development | [README](https://github.com/stevedylandev/whisk/blob/909bf26f1fe8a81aace211318c95bee0dbaa0fc0/README.md) |

Stars and forks are missing because the GitHub API was not available in the sandbox. No source for users, downloads or revenue was found in these repositories.

## Product

All commands and results are from `example/run_example.py`, saved in `data/example.json`. Messages are fictional and follow `verifyInboxPolicy` in `history/software-factory/verify.mjs`. The 30 cases are the 15 variants in `history/apron/fixtures`, each with and without a `jsonrpc` key. The fixtures come from the Apron project under the MIT license and are not copied here. Mac success signs are from the `configure-apron` and `apron-testing` skills and `factory/check.mjs`.

## Engineering

| Topic | Source |
| --- | --- |
| Step graph and file boundaries | `factory/ApronFactory.vibe`: `stepDefinitions`, `declareStep`, `buildFactory` |
| Brief slices | `history/software-factory/prompts.mjs`: `specSliceFor` |
| Step key and hit verification | `history/software-factory/cache.mjs`: `computeStepKey`, `verifyCacheHit` |
| Hit, miss and author paths | `history/software-factory/engine.mjs`: `runFactory` |
| Which keys change and why | `example/trace_keys.mjs`, saved in `data/example.json` |
| Tokens and time | `factory/authoring.json`, runs 1 and 5, copied to `data/authoring.json` |
| Generated sort rule | `src/inbox.swift` from record `da513dcc92` |
| Hashes do not prove the author | `NOTICE.md` |

Short code excerpts belong to the project and are used under its license. Diagrams, layout and text are original.
