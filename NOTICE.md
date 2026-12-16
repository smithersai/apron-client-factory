# Sources and verification

This factory builds Harbor and Relay for the [Apron protocol](https://github.com/shazow/apron/blob/528b570efebcefe241834f6a073476a254aa61f6/PROTOCOL.md). Six protocol replay fixtures in [history/apron/fixtures](history/apron/fixtures/) retain [Andrey Petrov’s MIT license](history/apron/fixtures/LICENSE). Local search and navigation draw on [apron-web](https://github.com/apron-chat/apron-web/blob/6ee2128ded49a0efb424f8a2f78aa80c02d60765/docs/behavior.md), [SideTable](https://github.com/vrypan/SideTable) and [Whisk](https://github.com/stevedylandev/whisk).

[Smithers](https://github.com/smithersai/smithers/tree/4a3a9fc3c27ec50fcefffc49ca821336d19ce729/packages/smithers/agent/src) supplies the two pinned VibeLang source modules in [history/library](history/library/) under its [MIT license](history/library/LICENSE). The compiler maps their AgentAction import to the public package. The factory uses [llama.cpp](https://github.com/ggml-org/llama.cpp/releases/tag/b13382) and [Qwen2.5-Coder-3B-Instruct](https://huggingface.co/Qwen/Qwen2.5-Coder-3B-Instruct-GGUF). Their downloads are separately licensed and hash checked. Neither is redistributed here.

The [native templates](clients/) share AppKit UI and transport code. Swift and Rust independently implement the client state and their generated filters. The historical prompt and file-hash manifest in clients/generation.json identifies the original proposals. These required substantial manual work. The reviewed release gate records changed sources and rejects treating a reviewed build as pristine generation. The 92 checks cover protocol and paired-client behavior. Additional generated-filter, keyboard, restart, replay and packaging checks are mandatory. Demos use native AppKit views with scripted local peers and fictional messages.

## Development

Follow the [skill](.agents/skills/configure-apron/SKILL.md) for prerequisites and setup. Run `bun run test` for negative controls, fixture-based compiler and provenance tests. Run `bun run check` to compile and verify the uncustomized applications. Local builds are ad-hoc signed for development.

[apron.vibe](apron.vibe) and [apron-custom.vibe](apron-custom.vibe) define the experimental from-empty benchmark. The experimental generator in history/native/generate.mjs works with private run directories and the stages swift, edit and rust. It can produce uncompilable proposals. It never supplies inputs to the template release build. Keep unreviewed output isolated.
