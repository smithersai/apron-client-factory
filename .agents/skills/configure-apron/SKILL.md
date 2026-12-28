---
name: configure-apron
description: Guide users through Apron Relay design, behavior, presentation, workflow, and testing choices in this Smithers software factory. Use for interactive or CLI product branching, pinned offline Swift and Rust replays, native presentation controls, independent verification checks, opt-in authoring, and extending Relay with novel features.
---

# Configure Apron

Work from the repository root. This repository builds the local macOS Apron Relay (`apron-v11`) client from one product brief ([factory/product.json](../../../factory/product.json)) and one Smithers factory ([factory/ApronFactory.vibe](../../../factory/ApronFactory.vibe)), linked to the shared native host library in `clients/support`. Use [factory/choose.mjs](../../../factory/choose.mjs) to explore choices and save branched product intents without triggering model calls or builds.

## How to guide the adventure

- Act directly on what the user already chose. Avoid long questionnaires and avoid asking redundant confirmation before safe offline commands (`choose.mjs`, offline preflight, pinned `--build`, or offline tests).
- If the user has not chosen a direction yet, offer these four testable routes in one concise prompt and elicit only the decision needed for the next command:
  1. **Pinned offline build & verify** — Swift chronological, Rust chronological, or Swift mention-first, optionally with custom presentation controls.
  2. **Design & presentation** — Switch language (`swift` vs `rust`) and native presentation options (`accent`, `reading`, `launch`, `slash-search`).
  3. **Behavior, workflow & novel features** — Mention-first inbox, custom focus filter/draft, `--inbox-note`, or an extension path for new capabilities.
  4. **Tests & comparisons** — Run offline verification gates, inspect startup/restart presentation observations, or run Swift/Rust loopback WebSocket interop.
- Always save edits to a fresh file under `.vibe/` via `node factory/choose.mjs --out <new-file>` and use fresh directories under `.vibe/runs/`. Never edit `factory/product.json` or `factory/records`.
- Use hosted authoring only when requested. Inspect fresh model output before building it. Preserve failed observations.

## Choose your branch

Read only the reference matching the user's current route:

- **Setup, prerequisites, and authoring constraints** -> [references/runbook.md](references/runbook.md)
- **Language and native presentation controls** -> [$apron-design](../apron-design/SKILL.md)
- **Inbox policy, workflow profile, and novel extensions** -> [$apron-behavior](../apron-behavior/SKILL.md)
- **Concrete tests, verification reports, and interop** -> [$apron-testing](../apron-testing/SKILL.md)

## Try a branch

After [setup](references/runbook.md), run the picker with `node factory/choose.mjs --interactive` in a terminal. For agents, translate the user's choices into flags. For example, a keyboard-first Rust build with large type can be saved, inspected, built and previewed like this.

```sh
node factory/choose.mjs --language rust --accent teal --reading large --launch private --slash-search on --out .vibe/reader.json
node factory/generate.mjs --product .vibe/reader.json --plan
node factory/generate.mjs --product .vibe/reader.json --build --preview
```

If all steps show `reuse`, continue offline. Otherwise explain which action needs authoring, which inputs are pending and what would be sent to the configured provider. Keep the requested choices intact. Offer a nearby pinned variant only as an option.

Keep tests local and the protocol and privacy gates intact. Show the app, verification report, and one compact and one full screenshot. Describe the shared AppKit code separately from the generated Swift or Rust core. For another path, pass the saved file as `--product` and write to a new `--out`.

## Account handoff

Explain **Sign in with browser** for existing accounts. A name in the guest field cannot authenticate the user. Leave passkeys, credentials and sending to the user. Verify the offline `account` result in the build report. See [account support](references/runbook.md#account-support) for the supported server flow and guest draft recovery.

## Tested behavior

<!-- smithers:examples -->
- Pressing Enter or choosing skip keeps the current inbox rules. [Test](https://github.com/smithersai/apron-client-factory/blob/main/factory/choices.test.mjs#L141)
- Choosing an occupied file preserves the existing brief and lets you save elsewhere. [Test](https://github.com/smithersai/apron-client-factory/blob/main/factory/choices.test.mjs#L148)
<!-- tests 9a8406f7108cb0c7f555c495a1c0a8839fbfeee2aa0431c44ae4fa5a584a164a -->
<!-- /smithers:examples -->
