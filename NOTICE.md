# Sources and verification

This factory targets a single Relay client in Swift or Rust for the [Apron protocol](https://github.com/shazow/apron/blob/528b570efebcefe241834f6a073476a254aa61f6/PROTOCOL.md). Six protocol replay fixtures in [history/apron/fixtures](history/apron/fixtures/) retain [Andrey Petrov’s MIT license](history/apron/fixtures/LICENSE). Local search and navigation draw on [apron-web](https://github.com/apron-chat/apron-web/blob/6ee2128ded49a0efb424f8a2f78aa80c02d60765/docs/behavior.md), [SideTable](https://github.com/vrypan/SideTable) and [Whisk](https://github.com/stevedylandev/whisk).

[Smithers](https://github.com/smithersai/smithers/tree/4a3a9fc3c27ec50fcefffc49ca821336d19ce729/packages/smithers/agent/src) supplies the two pinned VibeLang source modules in [history/library](history/library/) under its [MIT license](history/library/LICENSE). The compiler maps their AgentAction import to the public package. The factory uses [llama.cpp](https://github.com/ggml-org/llama.cpp/releases/tag/b13382) and [Qwen2.5-Coder-3B-Instruct](https://huggingface.co/Qwen/Qwen2.5-Coder-3B-Instruct-GGUF). Their downloads are separately licensed and hash checked. Neither is redistributed here.

## Boundaries and evidence

The [platform library](clients/support/) owns AppKit UI, transport, persistence and endpoint validation. Smithers generates the protocol reducer, inbox, composer, workflow, shared types and C ABI integration. The platform library is compiled from source and linked at build time. It is excluded from the generated workspace. No previous Swift or Rust implementation supplies generation input.

The legacy benchmark in apron.vibe and apron-custom.vibe is separate. Its [historical proposal manifest](clients/generation.json) is kept for compiler tests. The [audit](clients/legacy-audit.json) found zero matches between the 20 reviewed source files and the corresponding recorded proposals. We have no complete historical record of those repairs. No previous acceptance score or demo applies to the new history. Old source files remain in the Git history for audit purposes only.

Local builds are ad hoc signed for testing. Do not distribute or run unreviewed output. Treat cache fingerprints as integrity checks under a trusted Git revision, not independent attestations from a model vendor.
