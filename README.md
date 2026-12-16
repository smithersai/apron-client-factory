```text
Clone https://github.com/smithersai/apron-client-factory and read .agents/skills/configure-apron/SKILL.md. Build and verify Swift Relay, change only language to Rust and verify the same client, then try mention-first ordering on Swift.
```

Edit intent in [factory/product.json](factory/product.json) to rebuild Relay with [factory/ApronFactory.vibe](factory/ApronFactory.vibe), reusing actual model records. Setup and commands live in [.agents/skills/configure-apron/SKILL.md](.agents/skills/configure-apron/SKILL.md).

Swift, Rust, and the Swift mention-first variant already have pinned outputs. Each replays 7 hits after setup, no model required. On first authoring, Rust reused one specification and wrote six new language files. An unseen inbox requirement generally updates inbox and integration only, with 5 hits if inbox bytes change. Explicit opt-in authoring via a Gemini 4 Hydrogen XHigh subscription sends only the relevant prompt and modules to a hosted model and requires review.

Relay is one native macOS local prototype using a shared AppKit, transport, and persistence library compiled separately. Ad hoc builds, no downloads.

[![Relay local demo](docs/relay.gif)](docs/relay.png)

*Local demo with fictional data.*

[Generation runs, failures and verification](NOTICE.md#how-to-inspect-the-run)
