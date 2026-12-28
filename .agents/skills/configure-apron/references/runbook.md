# Setup and authoring reference

Work from the repository root. This repository runs a Smithers software factory defined by [factory/product.json](../../../../factory/product.json) and [factory/ApronFactory.vibe](../../../../factory/ApronFactory.vibe) to produce the Apron Relay (`apron-v11`) core in Swift or Rust from an empty workspace. Do not copy templates. Previous Harbor and template-based clients are retired.

The shared Objective-C AppKit dependency in `clients/support` handles macOS UI, WebSocket transport, and local persistence. It is compiled to `libapron_platform.a` and linked directly against the generated Swift or Rust core over the three-symbol C ABI (`apron_event`, `apron_free`, `apron_triage = 1`). The generated workspace contains only the specification and the six authored modules.

## Prerequisites and preparation

Use only the tools needed for the selected branch. An existing prepared checkout can plan or replay without downloading anything. The chooser itself needs only Node.

- Apple Silicon macOS 14 or later
- Node `24.22.3`
- Bun `1.4.5`
- Xcode Command Line Tools (`swiftc`, `clang`, `ar`, `codesign`, `plutil`)
- Only Rust builds, interop and the full comparison need Rust (`cargo` and `rustc`).
- For new authoring only, `agy` CLI `1.5.32` and an active Gemini subscription. The hosted model sees the step brief and declared inputs. Never send private source or data.

Report missing dependencies for the affected branch and continue independent local checks. Never ask for API keys, tokens, or secrets.

On a fresh checkout, prepare dependencies once. These setup commands can contact package registries. Skip preparation when the checkout is already prepared. When offline, use an existing installation.

```sh
bun run prepare:factory

# Only for Rust or the full comparison. Add --offline for cached dependencies.
cargo fetch --locked --manifest-path clients/rust/Cargo.toml

# Offline tests for either language
node --test history/factory.test.mjs factory/records.test.mjs factory/choices.test.mjs
```

On a repeat run pick fresh file and directory names throughout. Keep existing evidence. If an edit changes behavior, also adapt the independent behavioral specification to check that change explicitly while retaining the protocol and privacy checks.

## Verified offline replay and build

`factory/generate.mjs` defaults to strict offline replay (zero inference) against `factory/records`, verified against the plain-hex SHA-256 lock `factory/records.sha256`, fixed model `gemini-4-hydrogen-xhigh`, and `providerId` derived from `factory/gemini.mjs`.

Reformatting a brief or sorting its JSON object keys preserves all seven pinned records. Array order still matters. For example, reordering the contracts requirements changes the architecture prompt. Check reuse with `node factory/generate.mjs --product <file> --plan` before replaying an edited brief.

Omit `--out` for a fresh directory under `.vibe/runs/` or choose an unused path. `--build` is permitted only for verified pinned offline replays (7/7 cache hits, 0 misses) and runs `buildNativeClient` followed by `verifyBuiltClient` in-process.

```sh
node factory/generate.mjs --out .vibe/runs/swift-replay --build
```

## One-field edits and selective generation

Write edited product intents to a fresh JSON file under `.vibe/` using `factory/cli.mjs edit` so `factory/product.json` and `factory/records` remain untouched.

### 1. One-field language switch (`swift` -> `rust`)

```sh
node factory/cli.mjs edit \
  --product factory/product.json \
  --out .vibe/product-rust.json \
  --language rust
```

The Rust records are pinned. Build offline and expect 7 hits and 0 misses.

```sh
node factory/generate.mjs --product .vibe/product-rust.json --out .vibe/runs/rust-replay --build
```

- Against a Swift-only seed, offline replay fails closed after hitting `spec` (1 hit) and missing `contracts`. Running with `--author` reuses `spec/architecture.md` by evidence (1 hit) and selectively generates only the 6 Rust modules (`contracts`, `reducer`, `inbox`, `composer`, `workflow`, `integration`).

### 2. One-field mention-first inbox edit (`prioritizeMentions: true`)

```sh
node factory/cli.mjs edit \
  --product factory/product.json \
  --out .vibe/product-mentions.json \
  --prioritize-mentions true
```

The Swift mentions variant is pinned. Run the same checks and compare `inboxPolicy.observedOrder` in both Swift verification reports.

```sh
node factory/generate.mjs --product .vibe/product-mentions.json --out .vibe/runs/mentions-replay --build
```

### Other edits

Use `factory/cli.mjs edit --product factory/product.json --out .vibe/request.json --inbox-note "…"` for a new inbox requirement. Add an independent assertion for the requested behavior. Run offline first. The expected miss identifies the invalidated step. If the user requested new generation via the configured subscription, use a fresh output directory and the explicit author switch. Do not fall back to a paid API.


```sh
node factory/generate.mjs \
  --product .vibe/request.json \
  --out .vibe/runs/request-author \
  --author
```

On a Swift-only seed without the mentions records, flipping `prioritizeMentions` reuses `spec`, `contracts`, `reducer`, `composer`, and `workflow` by evidence (5 hits) and selectively regenerates only `inbox` and `integration` (2 misses). Editing the workflow profile (`--workflow-label`, `--workflow-triggers`, `--workflow-draft`) similarly reuses 5 steps and regenerates only `workflow` and `integration`.

Authoring has these limits.
- Inference uses the configured `agy 1.5.32` subscription via `factory/gemini.mjs` (`gemini-4-hydrogen-xhigh`, tool use is rejected, no automatic retries, maximum 7 generation calls and an 8 minute model timeout per call).
- `factory/records` is never mutated.
- New outputs export to a new self-contained recording at `<out>/records` with `<out>/records.sha256`, preserving all verified original records via `exportSeedEntry`.

## Review new code before explicit build

`factory/generate.mjs` refuses to build newly authored code. Before compiling any workspace produced with `--author`:

1. Inspect `<out>/run-report.json` (hits, misses, digests, elapsed time).
2. Read every generated file under `<out>/workspace/src/` to confirm behavior, C ABI exports (`apron_event`, `apron_free`, `apron_triage = 1`), and absence of unexpected side effects.
3. Only after review, compile and verify explicitly via `factory/cli.mjs`:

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

When you have verified both a Swift build and a Rust build, you can also check bidirectional loopback WebSocket interop between the two Relay builds:

```sh
node factory/cli.mjs interop \
  --swift-build <swift-out>/build \
  --rust-build <rust-out>/build \
  --out .vibe/runs/interop
```

## Verification and handoff

Swift and Rust Relay builds pass through the same language-independent verification suite (`verifyBuiltClient`):
- Offline wire and projection checks (`history/native/verify.mjs`)
- Offscreen AppKit integration test across first launch and restart with outbound IP denied (`history/native/observe.m`)
- Apron Desktop v11 suite (`history/apron/eval.mjs`, 41/41)
- Keyboard triage suite (4/4)
- Workflow focus filter and editable draft checks
- Inbox policy check (confirming numeric ordering or mention-first ordering according to `prioritizeMentions`)
- Deterministic property/fuzz suite (95 cases, 1127 events)
- Negative mutation controls verifying the grader fails closed

Require exit status 0 and `"ok": true` in `<out>/build/verification-report.json`. Report hits/misses, elapsed time, the exact local path to `<out>/build/release/Relay.app`, and the report paths (`<out>/run-report.json`, `<out>/build/build-manifest.json`, `<out>/build/verification-report.json`). Preserve failures and never weaken checks to force a pass.

## Account support

The shared Mac host implements [Apron external sign-in](https://github.com/shazow/apron/blob/main/PROTOCOL.md#412-external-authentication). For an existing account on `server.apron.chat`, the user enters the server, chooses **Sign in with browser**, and completes sign-in with the original account. No invite or guest name is needed. The sign-in page must be on the same HTTPS origin as the WSS server. Servers without `external` can still offer guest or token access. The system authentication session loads only on demand. The returned token stays in memory for reconnects until disconnect or quit.

If the default browser opens without a page, use **Sign in with Safari** in Relay, including while the first attempt is waiting. This starts a fresh sign-in, opens Safari directly and leaves the default browser unchanged. The [loopback redirect](https://www.rfc-editor.org/rfc/rfc8252.html#section-7.3) returns only to this Mac on a temporary IPv4 port. Both sign-in modes expire after five minutes. Retry in Relay if the previous tab expires. A blank browser or a pending session alone does not prove authentication.

For an older account, if the first passkey picker has no matching account, dismiss the picker and choose **Continue with passkey** again on the [Apron sign-in page](https://github.com/apron-chat/apron-server-cloudflare/blob/main/src/legacy-passkeys.ts). Leave passkey selection and any upgrade to the user.

Relay respects [write permissions](https://github.com/shazow/apron/blob/main/extensions/ext_permissions.md). A read-only guest can save a local draft. Leave the original guest name in place during sign-in. In the same room, **Restore guest draft** copies it into an empty account composer for review. The original is kept. This action is hidden in private preview, in the inbox and when an account draft already exists. Only the user should submit a message.

The offline `account` checks exercise AppKit against a test peer and simulated browser callbacks. They do not prove that a particular account or passkey works on a live server.

## Limits

- Apple Silicon macOS (14+) only.
- Built `Relay.app` bundles are signed ad hoc (`codesign --sign -`) for local testing only. Do not claim Apple notarization, distribution signing, or a public release.
- `clients/support` is a shared native platform dependency, not generated output.
- Supported target languages are `swift` and `rust` only, implementing `apron-v11` over `apron_event`, `apron_free`, and `apron_triage = 1`.
- `factory/generate.mjs` treats CLI flags, product JSON, and records as untrusted and fails closed on unsupported flags, existing `--out` paths, `--author` + `--build`, or integrity mismatches.
- Never sign in to live servers, send messages, post externally, or expose secrets.

## Tested behavior

<!-- smithers:examples -->
- Pressing Enter or choosing skip keeps the current inbox rules. [Test](https://github.com/smithersai/apron-client-factory/blob/main/factory/choices.test.mjs#L141)
- Choosing an occupied file preserves the existing brief and lets you save elsewhere. [Test](https://github.com/smithersai/apron-client-factory/blob/main/factory/choices.test.mjs#L148)
<!-- tests 9a8406f7108cb0c7f555c495a1c0a8839fbfeee2aa0431c44ae4fa5a584a164a -->
<!-- /smithers:examples -->
