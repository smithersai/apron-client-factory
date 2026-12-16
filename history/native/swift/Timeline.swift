    @MainActor
    struct Timeline: View {
        @ObservedObject var model: HVChatDesktopViewModel
        var body: some View {
            VStack {
                if model.disconnected { Text("Disconnected. Reconnect to resume.").foregroundStyle(.secondary) }
                List(model.messages[model.selectedRoomID ?? ""] ?? [], id: \.id) { record in
                    Text(HVChatPresentation.safeText(record.text ?? "Message removed"))
                        .textSelection(.enabled)
                }.accessibilityIdentifier("hvchat.timeline")
            }
        }
    }
