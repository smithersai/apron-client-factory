```text
Clone https://github.com/smithersai/apron-client-factory and read .agents/skills/configure-apron/SKILL.md. Guide me through the language, inbox, presentation, and workflow choices, build and verify a pinned Relay client offline, and show what tests I can run next.
```

Build a native macOS Apron client from [one editable brief](factory/product.json) and a [Smithers workflow](factory/ApronFactory.vibe). The agent saves your choices, shows what can be reused, and gives you a local app, screenshots and a test report.

[![Claude Code reads the Apron skill, saves a Swift brief, checks all seven records, builds Relay and shows the native inbox and reply view](docs/agent-build.gif)](docs/agent-build.png)

*Condensed replay of a real Claude Code session after setup. We asked for Swift, mentions first, the Ember accent, large text and `/` to search. The factory reused all seven records and passed 41 desktop checks offline. Messages are fictional.*

[Open the full-size result](docs/agent-build.png) · [Watch Relay in use](docs/relay.gif) · [Compare the default inbox](docs/relay.png)

| Pick a path | Try it |
| --- | --- |
| [Design](.agents/skills/apron-design/SKILL.md) | Compare Ember and Teal, large text, private startup and / to search |
| [Features](.agents/skills/apron-behavior/SKILL.md) | Put mentions first or plan an editable support reply |
| [Tests](.agents/skills/apron-testing/SKILL.md) | Compare Swift and Rust, keyboard behavior and a local two-way exchange |

Swift and Rust with chronological inboxes and Swift with mentions first replay offline after [setup](.agents/skills/configure-apron/references/runbook.md). All appearance choices work with these records. New behavior can require opt-in hosted Gemini authoring and code review.

Smithers generates the client core. The [shared native library](clients/support/) provides AppKit, networking and persistence. Builds are ad hoc signed for local testing on Apple Silicon.

**Already have an Apron account?** Enter `server.apron.chat`, choose **Sign in with browser**, and use your existing sign-in method. If your browser opens without a sign-in page, choose **Sign in with Safari** in Relay. Check the account in the sidebar. If you wrote a message as a guest, open the same room and choose **Restore guest draft** to review it. Signing in never sends a message. Disconnecting clears the session token.

[Generation runs, failures and verification](NOTICE.md#how-to-inspect-the-run)

## Benchmark offline planning

After `bun run prepare:factory`, run `bun run bench` at the repository root.
It compares separate record verification and preview with the CLI's combined
pass. Both check all records against the pinned manifest. The recorded Swift
brief should reuse all seven steps. Renaming the workflow should leave one
step to author and integration pending. The benchmark checks that the two
paths produce identical plans. It does no authoring or native build.

The JSON reports wall and process CPU milliseconds per plan for nine
alternating pairs after two warmup pairs. Each sample averages three plans.
Compare the medians and sample spread on the same machine and Node version.
Runtime startup, setup and result comparisons are excluded.

## Check Relay replay evidence

Run `node --test factory/property-replay.test.mjs` with Node 26.15.1 to check the event format without building a client. The tests cover duplicate messages, inbox resolution and draft delivery. A missing event or a passing summary in place of observations fails verification. Inspect the first mismatched event before rerunning the native checks.

## Tested behavior

<!-- smithers:examples -->
- Pressing Enter or choosing skip keeps the current inbox rules. [Test](https://github.com/smithersai/apron-client-factory/blob/main/factory/choices.test.mjs#L141)
- Choosing an occupied file preserves the existing brief and lets you save elsewhere. [Test](https://github.com/smithersai/apron-client-factory/blob/main/factory/choices.test.mjs#L148)
<!-- tests 9a8406f7108cb0c7f555c495a1c0a8839fbfeee2aa0431c44ae4fa5a584a164a -->
<!-- /smithers:examples -->

[Refresh these examples](https://github.com/smithersai/action/blob/40d0826e9f0fab38e189aa64ab8fa6a25af23303/docs/README.md) after changing the tests.
