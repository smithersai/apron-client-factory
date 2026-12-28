# Sources and verification

This factory targets a single Relay client in Swift or Rust for the [Apron protocol](https://github.com/shazow/apron/blob/528b570efebcefe241834f6a073476a254aa61f6/PROTOCOL.md). Six protocol replay fixtures in [history/apron/fixtures](history/apron/fixtures/) retain [Andrey Petrov’s MIT license](history/apron/fixtures/LICENSE). Local search and navigation draw on [apron-web](https://github.com/apron-chat/apron-web/blob/6ee2128ded49a0efb424f8a2f78aa80c02d60765/docs/behavior.md), [SideTable](https://github.com/vrypan/SideTable) and [Whisk](https://github.com/stevedylandev/whisk).

[Smithers](https://github.com/smithersai/smithers/tree/4a3a9fc3c27ec50fcefffc49ca821336d19ce729/packages/smithers/agent/src) supplies the two pinned VibeLang source modules in [history/library](history/library/) under its [MIT license](history/library/LICENSE). The compiler maps their AgentAction import to the public package. The factory uses [llama.cpp](https://github.com/ggml-org/llama.cpp/releases/tag/b13382) and [Qwen2.5-Coder-3B-Instruct](https://huggingface.co/Qwen/Qwen2.5-Coder-3B-Instruct-GGUF). Their downloads are separately licensed and hash checked. Neither is redistributed here.

## Boundaries and evidence

The [platform library](clients/support/) owns AppKit UI, transport, persistence and endpoint validation. Smithers generates the protocol reducer, inbox, composer, workflow, shared types and C ABI integration. The platform library is compiled from source and linked at build time. It is excluded from the generated workspace. No previous Swift or Rust implementation supplies generation input.

The legacy benchmark in apron.vibe and apron-custom.vibe is separate. Its [historical proposal manifest](clients/generation.json) is kept for compiler tests. The [audit](clients/legacy-audit.json) found zero matches between the 20 reviewed source files and the corresponding recorded proposals. We have no complete historical record of those repairs. No previous acceptance score or demo applies to the new history. Old source files remain in the Git history for audit purposes only.

Local builds are ad hoc signed for testing. Do not distribute or run unreviewed output. Treat cache fingerprints as integrity checks under a trusted Git revision, not independent attestations from a model vendor.
## How to inspect the run

The [product brief](factory/product.json) feeds a [Smithers flow](factory/ApronFactory.vibe). Each action reads declared upstream files from its new workspace. It constructs the step prompt and computes `StepKey.content` over the model and provider identity, system and task text, selected requirements, declared file boundaries, and input hashes. The provider identity includes the digest of the Gemini adapter, which pins the CLI version, effort and tool-use policy. The target language, toolchain rules and ABI participate where applicable. Changing a compiler installation re-runs the native build. The compiled artifacts are never cache inputs.

[Records](factory/records/manifest.json) contain the first author receipts for each selected step, SHA-256 references to plain text outputs, and Smithers journal stream IDs and sequence numbers. The [lock](factory/records.sha256) pins the manifest. A replay verifies these records, hydrates Smithers CacheStore and ArtifactStore, runs the graph and emits reuse evidence to a new SQL journal. A step writes exactly one output. The four features run concurrently between the shared contracts and the integration step.

Treat the Git revision as the trust root. Hashes detect accidental changes and inconsistencies. They do not prove who controlled an external model service. Authored files are normalized by stripping any enclosing code fence and trimming surrounding whitespace. The provider requires a successful single-turn result from the requested XHigh model and rejects tool events. Model calls use the hosted subscription and may take minutes. Only offline replay is inference-free.

### What changed

Gemini 4 Neon XHigh authored the graph, runner, verification code, skill and README. Codex integrated the CLI adapter, corrected graph capture and journal provenance, tightened isolation and added independent tests. Initial Neon source generation encountered errors and timeouts. The pinned client history starts afresh with Gemini 4 Hydrogen XHigh. No previous implementation was read into the prompts.

The [authoring report](factory/authoring.json) describes completed runs and records the original failures. The initial Swift run had seven misses. Changing only language to Rust reused the shared specification and produced six misses. Both compiled and failed six of thirty replay projections. Room updates carry batched changes. Rust also accumulated resolved IDs, breaking Undo. We clarified these two rules in the reducer brief, then reran both targets. Each correction reused five outputs and regenerated two. An intermediate incomplete attempt was stopped when the second issue appeared. The separate Swift mention-first experiment reused five steps and regenerated inbox and integration. Only verified outputs are pinned. We made no manual changes to generated modules.

Elapsed time and token counts in the report cover completed model steps in those runs. Failed, interrupted and setup calls, CLI startup outside the flow, builds and testing are excluded. USD is unknown for subscription calls. The reports contain local observations, not independent vendor attestations.

### Reproduce

Follow the [configuration skill](.agents/skills/configure-apron/SKILL.md) for setup. Run `bun run test` for the negative controls and `bun run check` for five offline builds plus both directions of a loopback exchange. The builds cover the three recorded combinations and two presentation variants that reuse those records. The same suite checks each app with the upstream protocol cases, an offscreen native test driver linked to the release objects, keyboard interaction, isolated preferences across restarts, and seeded replay properties. It rejects an unknown offline edit and compares the observed inbox order.

The CI exchange uses the repository’s minimal loopback server. The separate local run used [apron-server-go](https://github.com/apron-chat/apron-server-go/tree/b9ca7aa55c6cd87c188f9412786c82b483994dcb). To use your own trusted local copy, append `--server /absolute/path/to/aprond` to the interop command. It binds to loopback and uses a fresh test database. The test drivers connect as local guests, send, reply, resolve and undo. This does not verify public services, long-lived credentials or distribution signing. To run the generated Rust core against that server without a Mac, see [history/aprond](history/aprond/README.md).
