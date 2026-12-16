---
name: configure-apron
description: Customize, generate and verify local macOS Apron chat clients from a natural-language request. Use for Harbor room chat, Relay inbox workflows, focus filters, and editable quick replies in this repository.
---

# Configure Apron

Work from the repository root. Read the request and choose Harbor (Swift room chat), Relay (Rust unread inbox), or both. Always build and check the pair, then lead with the requested app. Leave the other profile at its checked-in default. If asked for capabilities beyond the two-word filter and editable reply, explain the limitation and propose a source change separately.

## Make a private brief

Start from [the working examples](../../../history/native/custom/briefs.json). Create a unique directory under `.vibe/` with mode 0700. Write a copy named `briefs.json` there and only change requested profiles. For the book club example with book and chapter the defaults already fit. Avoid secrets and real chats. Prompts stay local but labels, keywords and draft text ship inside the app.

- In each `prompt`, specify an English label of 3–13 letters and spaces starting with a capital letter, two distinct lowercase English words of 3–18 letters each, and the intent of a one-sentence English draft. Either word matches as a case-insensitive substring. Neither may contain the other. Infer reasonable defaults from the request when possible.
- Provide separate `include` and `exclude` arrays of 2–50 fictional messages each. Cover each trigger, case changes and unrelated traffic. Set `draftIncludes` to a meaningful required phrase. These assertions stay outside the model prompt. Do not change them to force a pass.

## Run locally

Check Apple Silicon macOS 14+, Xcode command line tools including Swift and clang, Node 24, Bun 1.3+, stable Rust with Cargo, and available disk space (allow 5 GB for a cold setup). Report missing prerequisites. Respect user restrictions on downloads. Never request an account, API key, payment or remote runner. Setup fetches public dependencies, a pinned llama.cpp build and a roughly 2 GB Qwen model once. Reuse an existing model directory via `FACTORY_LOCAL_DIR`. Run the following in the same shell with `brief` set to the absolute file path made above.

```sh
set -eu
bun run prepare:factory
cargo fetch --locked --manifest-path clients/rust/Cargo.toml
export FACTORY_LOCAL_DIR="${FACTORY_LOCAL_DIR:-$PWD/.vibe/models}"
sh history/factory/setup-local.sh "$FACTORY_LOCAL_DIR"
bun run generate "$brief"
```

Smithers invokes local Qwen once per profile, validates the output as data and emits native modules into fresh source templates. The release flow compiles both apps, checks their executable behavior and native controllers offline, then signs locally and verifies both archives. The 253-second generation budget excludes setup. An unmodified template-only check is available with `bun run check`. Never present that as the requested customization.

## Verify and hand off

Use the exact `.vibe/native/custom-*` path printed by this invocation. Require successful exit, `accepted: true` in its `result.json`, and both requested behaviors in `Harbor.json` and `Relay.json`. Inspect the directory named by `result.json.release`. Require `observations/provenance.json` to say pass, 92/92, including both custom checks. Confirm each ZIP digest with `shasum -a 256` against its entry in `files`. On failure report the failing check. If needed refine ambiguous prompts and rerun in a fresh directory. Preserve failures and never weaken the checks.

Return exact local links to `release/Harbor.app`, `release/Relay.app`, the packages and the report. Describe the actual filter and draft. With the message list focused, F toggles the filter and T inserts an editable reply on a selected row. Return in the composer sends. The user connects their own server. Do not sign in, send messages, publish binaries or claim Apple notarization. Experimental from-empty evaluation is separate and is never the default.
