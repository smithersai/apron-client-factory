#!/usr/bin/env node
// Entry point for the Apron Software Factory CLI.
import { main } from "../history/software-factory/cli.mjs"

main().catch((err) => {
  console.error(err?.message ?? String(err))
  process.exitCode = 1
})
