---
name: apron-behavior
description: Change a Relay inbox policy, focus filter or reply draft, or design an independently tested extension to the Apron client factory.
---

# Behavior, Workflow, and Novel Extensions

Work from the repository root after [setup](../configure-apron/references/runbook.md). Use new output paths throughout. Keep tests local. Never send a live message or opt into hosted generation without authorization.

Use this branch when changing inbox triage ordering, customizing the focus workflow, adding inbox notes, or extending the factory with a novel feature.

## 1. Inbox ordering (`--inbox chronological|mentions`)

- `chronological` (`prioritizeMentions: false`): unread messages sort strictly by numeric ascending `message_id` (tie-broken by UTF-8 `room_id`). Pinned offline for both Swift and Rust.
- `mentions` (`prioritizeMentions: true`): messages mentioning the current user (`body.mentions` or `@user` token in `body.text`) rank ahead of non-mentions while preserving numeric ascending order within each group. Pinned offline for Swift only.

Pinned Swift mention-first build (works with any presentation controls):

```sh
node factory/choose.mjs \
  --language swift \
  --inbox mentions \
  --accent teal \
  --out .vibe/product-swift-mentions.json

node factory/generate.mjs \
  --product .vibe/product-swift-mentions.json \
  --out .vibe/runs/swift-mentions-build \
  --build --preview
```

Rust mention-first is not pre-pinned. Always run strict offline preflight first (`node factory/generate.mjs --product <file>`) to observe the actual cache miss before opting into `--author`.

## 2. Custom workflow filter and editable draft (unpinned)

Workflow profile options must satisfy the strict intent schema:

- `--workflow-label`: matches `^[A-Z][a-zA-Z ]{2,12}$` (for example `Support`)
- `--workflow-triggers a,b`: two independent lowercase words matching `^[a-z]{3,18}$` (neither may contain the other)
- `--workflow-draft`: one English sentence matching `^[A-Z][a-zA-Z ,'-]{15,90}[.!?]$`

```sh
node factory/choose.mjs \
  --workflow-label Support \
  --workflow-triggers billing,refund \
  --workflow-draft "I am reviewing your billing request and will reply shortly." \
  --out .vibe/product-support.json

# Inspect reuse and missing records without model calls
node factory/generate.mjs \
  --product .vibe/product-support.json \
  --plan
```

Expect an author step for workflow and pending integration. After review, verify BILLING and refund both match, unrelated chat disappears, and T inserts an editable draft without sending anything.

## 3. Custom inbox policy note (`--inbox-note`, unpinned)

```sh
node factory/choose.mjs \
  --inbox-note "Keep replies to the current user grouped clearly." \
  --out .vibe/product-inbox-note.json

node factory/generate.mjs \
  --product .vibe/product-inbox-note.json \
  --plan
```

Because `--inbox-note` requests custom behavior outside the default assertions, add an independent test checking that exact behavior before accepting a newly authored build (see [$apron-testing](../apron-testing/SKILL.md)).

## 4. Extension route for novel features

Keep one product brief and one Smithers factory. First decide where the novel feature belongs:

1. **Core protocol, triage, composer, or workflow logic**: express it in a branched product intent under `.vibe/` (or extend the validated schema in `history/software-factory/prompts.mjs` if adding a structured field) so the existing 6-module Smithers graph generates only the invalidated modules.
2. **Native UI, window chrome, transport, or deterministic build toggles**: implement in the shared host (`clients/support`), validate the option in `prompts.mjs` and `factory/choose.mjs` (rejecting unknown fields and invalid values), and record native observations in `verification-report.json`.

Follow the same discipline for every unpinned change:

1. Branch the intent with `node factory/choose.mjs --out .vibe/<name>.json`.
2. Add an independent behavioral assertion that verifies the new requirement while keeping all existing protocol, privacy, fuzz, and negative mutation gates intact.
3. Run strict offline preflight (`node factory/generate.mjs --product <file> --out <preflight-dir>`) to see the actual step that misses.
4. Only with explicit user opt-in, run `node factory/generate.mjs --product <file> --out <author-dir> --author` (see [runbook](../configure-apron/references/runbook.md) for subscription and authoring limits).
5. Inspect `<author-dir>/run-report.json` and read every generated file under `<author-dir>/workspace/src/` before running explicit `factory/cli.mjs build --allow-build` and `factory/cli.mjs verify`.
