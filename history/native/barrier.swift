    // Do not send guest credentials until this connection advertises authentication.
    private var advertisedSchemes: [String]?
    private func waitForGuest() async throws {
        for _ in 0..<200 {
            if let available = locked({ advertisedSchemes }) {
                guard available.contains("guest") else {
                    throw AccountError(message: "Guest access unavailable", recoverable: true)
                }
                return
            }
            try await Task.sleep(nanoseconds: 50_000_000)
        }
        throw AccountError(message: "No server greeting", recoverable: true)
    }
