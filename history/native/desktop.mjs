// Part of the host instructions, so an edit invalidates only the affected file
// and consumers. The historical prompt manifests remain byte-for-byte intact.
export function desktopBrief(language, feature) {
  const inbox = language === "rust"
  const common =
    "Use native AppKit controls with VoiceOver labels. Verify a 770×536 window and a larger layout, keyboard-only and light/dark appearances. Keep loading, empty, unavailable, error and retry states distinct."
  const interaction = inbox
    ? "Use an indigo cross-room inbox with room labels and counts. J/K move within filtered results, R replies, D resolves locally and U undoes without a request. Never intercept text input."
    : "Use a teal conversation view with a scrollable room list, author initials, quoted reply context and a focused composer."
  switch (feature) {
    case "presentation":
      return common + " " + interaction +
        " Show local time from decimal millisecond IDs and the user's full reaction set. Respect private preview throughout."
    case "rooms":
      return "⌘K switches rooms, ⌘F filters loaded messages by sender or text locally, Escape clears. Support apron-web user:@id and room:#id filters, quoted names and accent-insensitive phrases. Mark matches. Return opens context, O jumps to a loaded original, Escape restores the filtered selection. Keep drafts and room plus message IDs stable. Test duplicate titles, empty matches and private preview."
    case "transport":
      return inbox ?
        "Use the pinned tungstenite dependency for live frames, keeping mocks in tests." :
        "Use Foundation.URLSessionWebSocketTask directly. Never import a WebSocket package. No mocks outside test files."
    case "accounts":
      return (inbox ? "" : "For credential storage use Apple Security APIs, never KeychainAccess. ") +
        "Accept a pasted https://link.apron.chat/#server=wss://example.invalid/&room=42 only after explicit connect. Reject unknown fields, duplicate keys, token forwarding and non-WSS. Select by exact ID, never auto-join."
    case "integration":
      return common + " " + interaction +
        " Keep a clear sidebar, a message search, discoverable shortcuts and an above-composer reply preview. Test a room link without joining, search without sending, private preview, and retained drafts."
    default:
      return ""
  }
}

// Reject a sign-up flow invented by a small model before other lanes import it.
export function checkAccountContract(text) {
  if (/\b(?:func|fn)\s+(?:create_?account|sign_?up|register_?user)\s*\(|\blogin\s*\([^)]*password\s*:/i.test(text)) {
    throw Error("Unsupported account creation or password API in Apron guest contract")
  }
  const account = text.match(/\bprotocol\s+ProtectedAccountStore\s*\{([^}]*)\}/)?.[1]
  if (account !== undefined) {
    const methods = [...account.replace(/\/\/[^\n]*/g, "").matchAll(/\bfunc\s+(\w+)\s*\(/g)].map(m => m[1])
    for (const operation of [/^(load|read|get|retrieve)/i, /^(save|set|store|update)/i, /^(delete|remove|clear)/i]) {
      if (!methods.some(m => operation.test(m))) throw Error("Incomplete protected token store contract")
    }
  }
  if (/\/\/\s*implementation (?:to|goes here)|\bunimplemented!\s*\(/i.test(text)) {
    throw Error("Unfinished shared interface")
  }
}

// A text check only. Real frames and secure storage still require observation.
export function checkTransport(text) {
  if (/\b(class|struct|enum|actor)\s+\w*Mock\w*/.test(text) &&
      !/\b(URLSessionWebSocketTask|webSocketTask|tungstenite)\b/.test(text)) {
    throw Error("Only a mock transport was generated")
  }
}

// A second independent compiler failure exceeds our one-feature repair policy.
// Cancel the remaining queue when the current run cannot produce a passing app.
export function requireRepairCapacity(diagnostics, attempts) {
  const failed = Object.entries(diagnostics).filter(([name, entry]) =>
    name !== "bootstrap" && name !== "contracts" && entry.result === "fail"
  )
  if (failed.length > (attempts ? 1 : 0)) {
    throw Error("Compiler failures exceed repair capacity: " + failed.map(([name]) => name).join(", "))
  }
}
