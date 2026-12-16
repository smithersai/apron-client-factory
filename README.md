```text
Clone https://github.com/smithersai/apron-client-factory, read .agents/skills/configure-apron/SKILL.md, and generate and verify a macOS Apron client for my book club using Harbor. Use "book" and "chapter" as triggers, make an editable draft about adding the pick to my reading list, and leave Relay at default.
```

Paste that prompt into your coding agent. The [configure-apron skill](.agents/skills/configure-apron/SKILL.md) walks it through the details. Local Qwen designs a focus filter and an editable quick reply from your request. Smithers pairs reviewed native templates with generated Swift and Rust modules, builds both local apps on Apple Silicon, and tests them offline with fictional messages. Full from-empty generation is experimental, and there is no public release.

Press `F` to filter, `T` to draft, and `Return` to send. Click either local demo for its full-size screenshot.

## Harbor

Swift room chat for a book club.

[![Harbor book club demo](docs/harbor.gif)](docs/harbor.png)

## Relay

Rust keyboard-first unread inbox for on-call support.

[![Relay on-call support demo](docs/relay.gif)](docs/relay.png)
