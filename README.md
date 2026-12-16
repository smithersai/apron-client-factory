```text
Clone https://github.com/smithersai/apron-client-factory and read .agents/skills/configure-apron/SKILL.md. Guide me through the language, inbox, presentation, and workflow choices, build and verify a pinned Relay client offline, and show what tests I can run next.
```

Build a native macOS Apron client from [one editable brief](factory/product.json) and a [Smithers workflow](factory/ApronFactory.vibe). The agent saves your choices, shows what can be reused, and gives you a local app, screenshots and a test report.

| Pick a path | Try it |
| --- | --- |
| [Design](.agents/skills/apron-design/SKILL.md) | Compare Ember and Teal, large text, private startup and / to search |
| [Features](.agents/skills/apron-behavior/SKILL.md) | Put mentions first or plan an editable support reply |
| [Tests](.agents/skills/apron-testing/SKILL.md) | Compare Swift and Rust, keyboard behavior and a local two-way exchange |

[![Relay local demo](docs/relay.gif)](docs/relay.png)

*Local demo with fictional data.*

Swift and Rust with chronological inboxes and Swift with mentions first replay offline after [setup](.agents/skills/configure-apron/references/runbook.md). All appearance choices work with these records. New behavior can require opt-in hosted Gemini authoring and code review.

Smithers generates the client core. The [shared native library](clients/support/) provides AppKit, networking and persistence. Builds are ad hoc signed for local testing on Apple Silicon.

[Generation runs, failures and verification](NOTICE.md#how-to-inspect-the-run)
