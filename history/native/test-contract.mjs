// The host supplies a single deterministic test entry point. Tests have no
// access to reference implementations, acceptance fixtures or provider tools.
export function testContract(path) {
  const name = path.split("/")[1].split(".")[0]
  if (!/^[a-z]+$/.test(name)) throw Error("Unknown test module")
  return path.endsWith(".swift") ?
    "Foundation and production module declarations only. No XCTest, Testing, @testable or sibling imports. Define @MainActor func check_" +
    name +
    "() async throws. Use executable precondition assertions on actual production values, including a failure case. Use unique private helper names. No @main." :
    "Use standard Rust #[test] and assert_eq! or assert! in a self-contained sibling test module. Import production modules via crate::. No test-only dependencies or new main."
}
export function testSources(sources, tests) {
  const checks = [], files = { ...sources }
  for (const [path, text] of Object.entries(tests)) {
    testContract(path)
    const name = path.split("/")[1].split(".")[0]
    if (!text.trim()) throw Error("Empty test " + path)
    if (path.endsWith(".swift")) checks.push("  try await check_" + name + "()")
    files["test" + path.slice(5)] = text
  }
  if (!Object.keys(tests).length) throw Error("No generated tests")
  if (checks.length) {
    files["runner.swift"] = "@MainActor func runGeneratedChecks() async throws {\n" + checks.join("\n") + "\n}\n"
  }
  return files
}
