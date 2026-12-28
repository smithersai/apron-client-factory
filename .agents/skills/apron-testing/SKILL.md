---
name: apron-testing
description: Check a saved Apron Relay client, compare Swift and Rust builds, test cache reuse, and verify native controls or local WebSocket interoperability.
---

# Concrete Tests, Verification, and Comparisons

Work from the repository root after [setup](../configure-apron/references/runbook.md). Use new output paths throughout. Keep tests local. Never send a live message or opt into hosted generation without authorization.

Use this branch to verify builds, compare variants, run cross-language interop, or add independent checks for new behavior. Ensure setup from [runbook](../configure-apron/references/runbook.md) is complete first.

## 1. Factory and record integrity tests (offline)

```sh
node --test history/factory.test.mjs factory/records.test.mjs factory/choices.test.mjs
```

<!-- smithers:examples -->
- Pressing Enter or choosing skip keeps the current inbox rules. [Test](https://github.com/smithersai/apron-client-factory/blob/main/factory/choices.test.mjs#L141)
- Choosing an occupied file preserves the existing brief and lets you save elsewhere. [Test](https://github.com/smithersai/apron-client-factory/blob/main/factory/choices.test.mjs#L148)
<!-- tests 9a8406f7108cb0c7f555c495a1c0a8839fbfeee2aa0431c44ae4fa5a584a164a -->
<!-- /smithers:examples -->

For the full local comparison, run `node factory/check.mjs`. This exercises Swift, Rust, Swift mentions first, a private Ember build and a Teal keyboard build. Check the printed directory for `check.json`. The two presentation edits must reuse the same seven step keys as their base, change the executable, and preserve inbox behavior. The Rust and Swift baseline projections must agree.

The full comparison also tests the Safari fallback with a real loopback HTTP callback. This separate check links the shared host with a stub core and substitutes the browser and Apron peer. It covers switching away from a stalled browser, rejecting invalid callbacks, redeeming a test code and closing the listener. Generated cores retain their offline sandbox for the account suite. Report real Safari page visibility and live account sign-in separately from the automated checks.

## 2. Strict offline preflight (zero inference, zero build)

Checks `factory/records` against `factory/records.sha256` and computes real step keys without writing a workspace. A missing key is marked `author`. A dependent with unknown inputs is `pending`. Omit `--plan` for a strict replay that stops on a miss.

```sh
node factory/generate.mjs \
  --product factory/product.json --plan
```

## 3. Full offline replay, native build, and verification

Available for pinned offline combinations (baseline Swift chronological, baseline Rust chronological, Swift mention-first — each with any presentation controls):

```sh
node factory/generate.mjs \
  --product factory/product.json \
  --out .vibe/runs/swift-build \
  --build --preview
```

`verifyBuiltClient` runs the same language-independent gates for both Swift and Rust and writes `<out>/build/verification-report.json`:

- Offline wire and projection checks (`history/native/verify.mjs`)
- Offscreen AppKit first launch and restart with outbound IP denied (`history/native/observe.m`), including `presentation.first` and `presentation.restart` observations (`accentRGB` in thousandths, `messageSize` in points, `privateOnLaunch`, `slashSearch`)
- Account checks (`account`) with a simulated browser and test peer. Require zero writes as a read-only guest, rejected unsafe pages and callbacks, S256 verification, explicit guest draft recovery, token reconnect and draft retention on denial
- Apron Desktop v11 suite (`history/apron/eval.mjs`)
- Keyboard triage suite, workflow focus filter and editable draft checks
- Inbox policy ordering check (`chronological` vs `mentions`)
- Deterministic property/fuzz suite and negative mutation controls

Inspect `build/previews/` for actual offscreen AppKit screenshots. Pressing / from the message list should focus search only when enabled. Typing / in a reply must always insert a slash. Both behaviors are exercised by the native observer. Private launch also checks masked text and disabled sending.

## 4. Concrete comparison experiments

### Swift vs Rust parity and loopback WebSocket interop

After building both a Swift client and a Rust client, link test drivers to the verified release objects and run loopback WebSocket interop:

```sh
node factory/cli.mjs interop \
  --swift-build .vibe/runs/swift-build/build \
  --rust-build .vibe/runs/rust-build/build \
  --out .vibe/runs/interop
```

### Chronological vs mention-first inbox order

Build baseline Swift chronological and Swift mention-first offline. Expect IDs 2, 10, 12, 20, 100 in chronological order and 12, 100, 2, 10, 20 with mentions first. Compare `inboxPolicy.observedOrder` in both `<out>/build/verification-report.json` files.

### Presentation startup and restart persistence

Build a default client and a customized presentation client (for example `--accent ember --reading large --launch private --slash-search on`), then compare the startup and restart `presentation` sections in both `<out>/build/verification-report.json` files.

## 5. Review and explicit build after `--author`

`factory/generate.mjs` refuses to combine `--author` and `--build`. After inspecting `<out>/run-report.json` and every file in `<out>/workspace/src/`, compile and verify explicitly:

```sh
node factory/cli.mjs build \
  --workspace <out>/workspace \
  --product <product.json> \
  --out <out>/build \
  --allow-build

node factory/cli.mjs verify \
  --build <out>/build \
  --product <product.json>
```

For custom inbox notes or novel features, run your independent assertion alongside `factory/cli.mjs verify`. Never weaken existing gates to force a pass.

## 6. Verification handoff

Require exit status `0` and `"ok": true` in `<out>/build/verification-report.json`. Report actual hits/misses and elapsed time from `<out>/run-report.json` along with exact local paths to `<out>/build/release/Relay.app`, `<out>/run-report.json`, `<out>/build/build-manifest.json`, and `<out>/build/verification-report.json`. Preserve any failure output intact.
