import { select } from "../factory/admit.mjs"

// A reproducible compiler error in a single independently owned module is
// eligible for repair. Transport errors, empty results and unknown exits stop.
export async function escalate({ source, diagnose, infer, record, policy, attempts = 2 }) {
  if (![0, 1, 2].includes(attempts)) throw Error("Expected at most two repairs")
  let current = source
  let check = diagnose(current, 0)
  for (let i = 1; i <= attempts && check.result === "fail" && check.diagnostic.length; i++) {
    const model = select("implementation", i, policy)
    const proposal = await infer(current, check.diagnostic, model, i)
    if (!proposal.text.trim()) throw Error("Empty repair")
    const next = proposal.text.trim() + "\n"
    const result = diagnose(next, i)
    await record({ prior: current, next, model, proposal, result, attempt: i })
    current = next
    check = result
  }
  return { source: current, check }
}
