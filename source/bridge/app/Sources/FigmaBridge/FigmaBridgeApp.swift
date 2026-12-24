import SwiftUI
import ServiceManagement

@main
struct FigmaBridgeApp: App {
    @StateObject private var bridge = BridgeController()

    var body: some Scene {
        MenuBarExtra {
            MenuContent(bridge: bridge)
        } label: {
            Image(systemName: bridge.menuBarSymbol)
        }
        .menuBarExtraStyle(.menu)
    }
}

struct MenuContent: View {
    @ObservedObject var bridge: BridgeController

    var body: some View {
        // Status block (disabled rows act as labels in a native menu)
        Text(bridge.daemonLine).disabled(true)
        Text(bridge.pluginLine).disabled(true)
        if let note = bridge.note { Text(note).disabled(true) }

        Divider()

        Toggle("Write mode", isOn: Binding(
            get: { bridge.writeMode },
            set: { bridge.setWriteMode($0) }
        ))
        .disabled(!bridge.canControl)
        if !bridge.canControl && bridge.daemonUp {
            Text("Daemon not started by this app: write switch unavailable").disabled(true)
        }

        Button("Open Figma Plugin") { bridge.launchPlugin() }
            .disabled(!bridge.daemonUp)

        Divider()

        Menu("Connect an AI client") {
            ForEach(Connectors.clients) { c in
                if case .snippetOnly = c.kind {
                    Button(c.name) { bridge.toggleClient(c) }
                } else {
                    Toggle(Connectors.isPresent(c) ? c.name : "\(c.name) (not found)", isOn: Binding(
                        get: { bridge.connectedClients.contains(c.id) },
                        set: { _ in bridge.toggleClient(c) }
                    ))
                    .disabled(!Connectors.isPresent(c))
                }
            }
            Divider()
            Button("Copy MCP URL (HTTP clients)") { bridge.copy(bridge.mcpURL) }
            Button("Copy bearer token (HTTP clients)") { bridge.copy(bridge.token ?? "") }
                .disabled(bridge.token == nil)
        }

        Menu("Logs") {
            Button("Open audit log") { bridge.openAuditLog() }
            Button("Open state folder") { bridge.openStateFolder() }
            Button("Copy recent daemon output") { bridge.copy(bridge.recentLog) }
        }

        Button("Restart daemon") { bridge.restartDaemon() }

        Toggle("Launch at login", isOn: Binding(
            get: { bridge.launchAtLogin },
            set: { bridge.setLaunchAtLogin($0) }
        ))

        Divider()
        Button("Quit Figma Bridge") { bridge.quit() }
            .keyboardShortcut("q")
    }
}
