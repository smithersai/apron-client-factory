# Relay against a real Apron server

CI checks the Relay clients against a small loopback server written for this repository. This test runs the generated Rust core against [apron-server-go](https://github.com/apron-chat/apron-server-go) at the commit in [pin.json](pin.json). It runs on Linux and needs no Xcode, account or network once the dependencies below are cached.

| Part | What runs |
| --- | --- |
| Client core | The seven pinned records, replayed offline and compiled with the locked `serde_json` |
| Server | `aprond`, built from the pinned source, on 127.0.0.1 with a fresh SQLite file |
| Native host | **A stand-in.** `Relay` in [relay.mjs](relay.mjs) follows the session logic of `clients/support/window.m`, which needs AppKit. The test fails if that part of `window.m` changes |

The Swift core, AppKit, saved cursors after a restart, and token or browser sign-in are not covered.

## Run it

You need Node and Bun as in the [runbook](../../.agents/skills/configure-apron/references/runbook.md#prerequisites-and-preparation), Cargo, a C compiler and Go 1.27. From the repository root:

```sh
bun run prepare:factory
cargo fetch --locked --manifest-path clients/rust/Cargo.toml

commit=b9ca7aa55c6cd87c188f9412786c82b483994dcb
mkdir -p .vibe/aprond
curl -sSL https://codeload.github.com/apron-chat/apron-server-go/tar.gz/$commit | tar -xz -C .vibe/aprond
node history/aprond/build-server.mjs .vibe/aprond/apron-server-go-$commit .vibe/aprond/server

APROND=$PWD/.vibe/aprond/server bun run test:aprond
```

`build-server.mjs` refuses source that does not match the pin. To compare another commit, build it with `--drift` and pass it as `APROND_NEXT`. It must produce the same exchange. Pass a server from before Apron v11 as `APROND_OLD`. The client must refuse it without sending anything. Both are skipped when unset.

## What it checks

- Two clients exchange a message, a reply, a reaction, an edit and a deletion. A third joins later and reads history. All three must match the server's own database and [exchange.json](exchange.json).
- Forged edits and deletions, empty messages, unknown rooms and invalid history bounds are refused and change nothing.
- Ten kinds of wrong data are injected between the server and the core. Each must be reported by message and field. Duplicates, unknown fields and reordered edits must not be.
- Five runs on fresh servers and cores must give one digest. Log IDs are timestamps, so they are replaced by their rank first.

After a deliberate change, rewrite the recorded exchange with `UPDATE_EXCHANGE=1` and review the difference.

## Known gaps

Two tests describe the first and last of these. Delete each when it is fixed.

- **Member names go out of date.** Apron v11 sends current profiles in `users`, `user.new` and `user.you`. The [product brief](../../factory/product.json) tells the reducer that a `user` notification is flat, so it ignores them. After a rename, the Members label keeps the old name. When the join records are more than 200 records back, it shows `guest_1` instead of a name. Correcting that requirement means authoring the reducer and integration again. Until then a host can restate profiles, as `currentProfiles` in `relay.mjs` does.
- **The "Post denied" status never appears.** `window.m` recognizes a refused post by `error.name`. Apron v11 identifies errors by `code` only, and `aprond` sends no name, so the general failure text is shown instead. The test confirms the server side. The Mac side was read, not run.
- **The loopback server is more permissive than `aprond`.** It accepts forged edits, empty messages and unknown rooms, and it lists `reactions` but does not implement it.
