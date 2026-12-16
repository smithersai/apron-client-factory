---
name: apron-design
description: Choose and compare Apron Relay native appearance, keyboard search and privacy defaults. Use for generated screenshots from local builds.
---

# Design and Native Presentation

Work from the repository root after [setup](../configure-apron/references/runbook.md). Use new output paths throughout. Keep tests local. Never send a live message or opt into hosted generation without authorization.

For a reader who scans many rooms, offer standard type and slash search. For screen sharing, suggest private preview. For longer conversations, show large type and compare a compact window before choosing. Keep existing settings unless the user selects changes.

## Core language

- `--language swift` (default) or `--language rust`.
- Both targets produce six core modules linked against the shared Objective-C host library (`clients/support`, compiled to `libapron_platform.a`) over `apron_event`, `apron_free`, and `apron_triage = 1`.
- Baseline Swift chronological and baseline Rust chronological are pinned offline. Mention-first is pinned on Swift only (see [$apron-behavior](../apron-behavior/SKILL.md) for Rust mention-first).

## Native presentation controls

Presentation controls are deterministic native build options, not model prompts. They require zero model calls and combine freely with any language, inbox ordering, or workflow profile.

| CLI flag | Values | Default | `product.presentation` key |
| --- | --- | --- | --- |
| `--accent` | `indigo`, `teal`, `ember` | `indigo` | `accent` |
| `--reading` | `standard`, `large` | `standard` | `reading` |
| `--launch` | `visible`, `private` | `visible` | `privateOnLaunch` (`false` / `true`) |
| `--slash-search` | `off`, `on` | `off` | `slashSearch` (`false` / `true`) |

The chooser and product validator enforce these rules.

- `product.presentation` is optional. When present, all four keys must be present with valid values. Unknown keys or invalid option values are rejected.
- `--slash-search on` enables the optional `/` key shortcut to focus search in the inbox.
- Passing `--product <saved.json>` resumes or branches from an existing intent while preserving all unspecified selections.

Private preview masks the transcript and pauses sending. Draft text and connection settings may remain visible. Avoid private data in previews. The native observer uses fictional messages. It captures the startup privacy setting in `relay.png`, then turns masking off for the light, dark, focus and reply examples.

## Testable design tasks

### 1. Build a pinned Rust client with custom presentation

```sh
node factory/choose.mjs \
  --language rust \
  --accent ember \
  --reading large \
  --launch private \
  --slash-search on \
  --out .vibe/product-rust-ember.json

node factory/generate.mjs \
  --product .vibe/product-rust-ember.json \
  --out .vibe/runs/rust-ember-build \
  --build --preview
```

Open `.vibe/runs/rust-ember-build/build/previews/relay-compact-light.png` and `relay-full-dark.png` in that directory. Check long message wrapping and the gap between the keyboard hint and Open. Confirm `"ok": true` and inspect the startup and restart `presentation` observations in `.vibe/runs/rust-ember-build/build/verification-report.json`.

### 2. Branch an existing intent without losing prior choices

```sh
node factory/choose.mjs \
  --product .vibe/product-rust-ember.json \
  --accent teal \
  --launch visible \
  --out .vibe/product-rust-teal-visible.json

node factory/generate.mjs \
  --product .vibe/product-rust-teal-visible.json \
  --out .vibe/runs/rust-teal-visible-build \
  --build --preview
```

Verify `language: "rust"`, `reading: "large"`, and `slashSearch: true` persisted while `accent` and `privateOnLaunch` updated. See [$apron-testing](../apron-testing/SKILL.md) for report inspection and [runbook](../configure-apron/references/runbook.md) for prerequisites.
