import AppKit
import ApplicationServices
import ServiceManagement
import Security

/// Owns the daemon process and everything the menu shows.
@MainActor
final class BridgeController: ObservableObject {
    // Published state shown in the menu
    @Published var daemonUp = false
    @Published var canControl = false          // true only when WE started the daemon (we hold the control secret)
    @Published var pluginConnected = false
    @Published var fileName: String?
    @Published var writeMode = false
    @Published var note: String?
    @Published var launchAtLogin = false
    @Published var connectedClients: Set<String> = []

    private(set) var token: String?
    private var port = 47615
    private var logLines: [String] = []

    private var process: Process?
    private var stdinPipe: Pipe?
    private var stopping = false
    private var restartCount = 0
    private let controlSecret: String = BridgeController.randomHex(24)
    private var pollTimer: Timer?

    private let pluginName = "Figma Bridge"      // development plugin name in Figma's Plugins > Development menu
    private let figmaBundleID = "com.figma.Desktop"

    // MARK: derived strings
    var mcpURL: String { "http://localhost:\(port)/mcp" }
    var recentLog: String { logLines.suffix(80).joined(separator: "\n") }
    var menuBarSymbol: String { daemonUp ? (pluginConnected ? "bolt.horizontal.circle.fill" : "bolt.horizontal.circle") : "bolt.slash.circle" }
    var daemonLine: String {
        guard daemonUp else { return "Daemon: stopped" }
        return canControl ? "Daemon: running (port \(port))" : "Daemon: running, not managed (port \(port))"
    }
    var pluginLine: String {
        guard daemonUp else { return "Figma plugin: -" }
        return pluginConnected ? "Figma plugin: connected (\(fileName ?? "?"))" : "Figma plugin: not connected"
    }

    // MARK: lifecycle
    init() {
        if CommandLine.arguments.contains("--selftest-connect") { selfTestConnect() }   // never returns; touches only $FIGMA_BRIDGE_HOME
        launchAtLogin = (SMAppService.mainApp.status == .enabled)
        loadConfig()
        installShim()
        refreshClients()
        startDaemon()
        pollTimer = Timer.scheduledTimer(withTimeInterval: 2, repeats: true) { [weak self] _ in
            Task { @MainActor in await self?.poll() }
        }
        Task { await poll() }
        if CommandLine.arguments.contains("--selftest") { Task { await self.selfTest() } }
    }

    /// Headless check of the supervisor path: daemon up and managed, write mode on/off through the real control switch.
    /// Run: FigmaBridge.app/Contents/MacOS/FigmaBridge --selftest   (quit any running copy first)
    private func selfTest() async {
        var failures = 0
        func check(_ name: String, _ ok: Bool) { print("\(ok ? "PASS" : "FAIL")  \(name)"); if !ok { failures += 1 } }
        for _ in 0..<20 { await poll(); if daemonUp && canControl { break }; try? await Task.sleep(nanoseconds: 500_000_000) }
        check("daemon started and managed by the app", daemonUp && canControl)
        check("write mode starts OFF", daemonUp && !writeMode)
        setWriteMode(true)
        try? await Task.sleep(nanoseconds: 1_000_000_000); await poll()
        check("control switch turns write mode ON", writeMode)
        setWriteMode(false)
        try? await Task.sleep(nanoseconds: 1_000_000_000); await poll()
        check("control switch turns write mode OFF", !writeMode)
        check("MCP token is known to the app", { ensureToken(); return token != nil }())
        print(failures == 0 ? "SELFTEST PASSED" : "SELFTEST FAILED")
        stopDaemon()
        exit(failures == 0 ? 0 : 1)
    }

    func quit() {
        stopping = true
        pollTimer?.invalidate()
        stopDaemon()
        NSApplication.shared.terminate(nil)
    }

    // MARK: daemon supervision
    private func daemonDirectory() -> URL? {
        if let env = ProcessInfo.processInfo.environment["FIGMA_BRIDGE_DAEMON_DIR"] { return URL(fileURLWithPath: env) }
        if let res = Bundle.main.resourceURL?.appendingPathComponent("daemon"),
           FileManager.default.fileExists(atPath: res.appendingPathComponent("src/daemon.ts").path) { return res }
        return nil
    }

    private func findNode() -> String? {
        let candidates = ["/opt/homebrew/bin/node", "/usr/local/bin/node", "/usr/bin/node"]
        return candidates.first { FileManager.default.isExecutableFile(atPath: $0) }
    }

    func startDaemon() {
        guard process == nil else { return }
        stopping = false
        Task {
            // If something already answers on the port (e.g. a daemon started in Terminal), adopt it instead of fighting for the port.
            if await fetchHealth() != nil {
                note = "Using a daemon that is already running"
                canControl = false
                return
            }
            guard let dir = daemonDirectory() else { note = "Daemon files not found in the app bundle"; return }
            guard let node = findNode() else { note = "Node.js not found (install it: brew install node)"; return }

            let p = Process()
            p.executableURL = URL(fileURLWithPath: node)
            p.arguments = ["src/daemon.ts", "--control-stdin"]
            p.currentDirectoryURL = dir
            var env = ProcessInfo.processInfo.environment
            env["PATH"] = "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin"
            p.environment = env

            let inPipe = Pipe(), outPipe = Pipe()
            p.standardInput = inPipe
            p.standardOutput = outPipe
            p.standardError = outPipe
            outPipe.fileHandleForReading.readabilityHandler = { [weak self] h in
                let data = h.availableData
                guard !data.isEmpty, let s = String(data: data, encoding: .utf8) else { return }
                Task { @MainActor in self?.appendLog(s) }
            }
            p.terminationHandler = { [weak self] proc in
                Task { @MainActor in self?.daemonExited(status: proc.terminationStatus) }
            }
            do {
                try p.run()
                process = p
                stdinPipe = inPipe
                // Hand the control secret over on stdin; it never touches disk. Keep the pipe OPEN: when we die the pipe
                // closes and the daemon exits instead of lingering.
                inPipe.fileHandleForWriting.write((controlSecret + "\n").data(using: .utf8)!)
                canControl = true
                note = nil
            } catch {
                note = "Could not start daemon: \(error.localizedDescription)"
            }
        }
    }

    func stopDaemon() {
        stopping = true
        try? stdinPipe?.fileHandleForWriting.close()   // daemon exits on EOF
        if let p = process, p.isRunning {
            p.terminate()
        }
        process = nil
        stdinPipe = nil
        canControl = false
    }

    func restartDaemon() {
        stopDaemon()
        daemonUp = false
        pluginConnected = false
        Task {
            try? await Task.sleep(nanoseconds: 800_000_000)
            self.startDaemon()
        }
    }

    private func daemonExited(status: Int32) {
        process = nil
        stdinPipe = nil
        canControl = false
        guard !stopping else { return }
        appendLog("daemon exited with status \(status)\n")
        restartCount += 1
        if restartCount <= 5 {
            note = "Daemon stopped, restarting (\(restartCount)/5)"
            Task {
                try? await Task.sleep(nanoseconds: 2_000_000_000)
                self.startDaemon()
            }
        } else {
            note = "Daemon keeps crashing: see Logs > Copy recent daemon output"
        }
    }

    private func appendLog(_ s: String) {
        for line in s.split(separator: "\n", omittingEmptySubsequences: true) { logLines.append(String(line)) }
        if logLines.count > 400 { logLines.removeFirst(logLines.count - 400) }
    }

    // MARK: status polling and control
    private struct Health: Decodable {
        let ok: Bool
        let pluginConnected: Bool
        let file: String?
        let writeMode: Bool
        let controlEnabled: Bool?
    }

    private func fetchHealth() async -> Health? {
        guard let url = URL(string: "http://127.0.0.1:\(port)/health") else { return nil }
        var req = URLRequest(url: url, timeoutInterval: 1.5)
        req.setValue("localhost:\(port)", forHTTPHeaderField: "Host")
        guard let (data, resp) = try? await URLSession.shared.data(for: req),
              (resp as? HTTPURLResponse)?.statusCode == 200 else { return nil }
        return try? JSONDecoder().decode(Health.self, from: data)
    }

    private var pollCount = 0
    private func poll() async {
        pollCount += 1
        if pollCount % 5 == 0 { refreshClients() }
        if let h = await fetchHealth() {
            daemonUp = true
            pluginConnected = h.pluginConnected
            fileName = h.file
            writeMode = h.writeMode
            if process != nil { restartCount = 0 }
        } else {
            daemonUp = false
            pluginConnected = false
        }
    }

    func setWriteMode(_ on: Bool) {
        guard canControl, let url = URL(string: "http://127.0.0.1:\(port)/control/mode") else { return }
        writeMode = on  // optimistic; poll corrects it
        var req = URLRequest(url: url)
        req.httpMethod = "POST"
        req.setValue("localhost:\(port)", forHTTPHeaderField: "Host")
        req.setValue(controlSecret, forHTTPHeaderField: "x-bridge-control")
        req.setValue("application/json", forHTTPHeaderField: "content-type")
        req.httpBody = try? JSONSerialization.data(withJSONObject: ["write": on])
        Task {
            _ = try? await URLSession.shared.data(for: req)
            await poll()
        }
    }

    // MARK: config (token) shared with the daemon
    private var stateDir: URL { Connectors.stateDir }

    private func loadConfig() {
        let f = stateDir.appendingPathComponent("bridge.json")
        if let data = try? Data(contentsOf: f),
           let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any] {
            token = obj["token"] as? String
            if let p = obj["port"] as? Int { port = p }
        }
    }

    // After the daemon first starts it creates bridge.json; pick up the token when it appears.
    private func ensureToken() { if token == nil { loadConfig() } }

    // MARK: launching the Figma plugin via Accessibility
    func launchPlugin() {
        guard AXIsProcessTrusted() else {
            // Triggers the system prompt that takes the user to Privacy & Security > Accessibility. Granting is the user's call.
            let opts = ["AXTrustedCheckOptionPrompt": true] as CFDictionary
            _ = AXIsProcessTrustedWithOptions(opts)
            note = "Grant Accessibility to Figma Bridge, then try again"
            return
        }
        guard let figma = NSRunningApplication.runningApplications(withBundleIdentifier: figmaBundleID).first else {
            note = "Figma is not running"
            return
        }
        note = "Opening the plugin..."
        let name = pluginName
        let pid = figma.processIdentifier
        Task.detached {
            await MainActor.run { _ = figma.activate(options: [.activateAllWindows]) }
            try? await Task.sleep(nanoseconds: 800_000_000)
            var attempts = 0
            while attempts < 2 {
                attempts += 1
                let pressed = BridgeController.pressMenu(pid: pid, path: ["Plugins", "Development", name])
                // Verify: the plugin should connect to the daemon within a few seconds. Retry once if not.
                for _ in 0..<8 {
                    try? await Task.sleep(nanoseconds: 700_000_000)
                    if await MainActor.run(body: { self.pluginConnected }) {
                        await MainActor.run { self.note = nil }
                        return
                    }
                }
                if !pressed { break }
            }
            await MainActor.run { self.note = "Plugin did not connect. Is the dev plugin imported in Figma?" }
        }
    }

    /// Walk the app's menu bar by title and press the leaf.
    nonisolated static func pressMenu(pid: pid_t, path: [String]) -> Bool {
        let app = AXUIElementCreateApplication(pid)
        var current: AXUIElement
        var bar: CFTypeRef?
        guard AXUIElementCopyAttributeValue(app, kAXMenuBarAttribute as CFString, &bar) == .success, let barEl = bar else { return false }
        current = barEl as! AXUIElement
        for (i, title) in path.enumerated() {
            guard let item = axChildren(current).first(where: { axTitle($0) == title }) else { return false }
            AXUIElementPerformAction(item, kAXPressAction as CFString)
            if i == path.count - 1 { return true }
            Thread.sleep(forTimeInterval: 0.25)
            // An item's submenu is its AXMenu child
            guard let menu = axChildren(item).first else { return false }
            current = menu
        }
        return false
    }

    nonisolated static func axChildren(_ el: AXUIElement) -> [AXUIElement] {
        var v: CFTypeRef?
        AXUIElementCopyAttributeValue(el, kAXChildrenAttribute as CFString, &v)
        return (v as? [AXUIElement]) ?? []
    }
    nonisolated static func axTitle(_ el: AXUIElement) -> String? {
        var v: CFTypeRef?
        AXUIElementCopyAttributeValue(el, kAXTitleAttribute as CFString, &v)
        return v as? String
    }

    // MARK: connect AI clients (all via the stdio shim)
    private func installShim() {
        let bundled = Bundle.main.resourceURL?.appendingPathComponent("shim/shim.mjs")
        do { try Connectors.installShim(from: bundled) } catch { note = "Shim install failed: \(error.localizedDescription)" }
    }

    func refreshClients() {
        connectedClients = Set(Connectors.clients.filter { Connectors.isConnected($0) }.map { $0.id })
    }

    func toggleClient(_ c: ClientSpec) {
        installShim()
        do {
            if case .snippetOnly = c.kind { copy(Connectors.zedSnippet()); note = "Zed snippet copied: paste it into settings.json"; return }
            note = connectedClients.contains(c.id) ? try Connectors.disconnect(c) : try Connectors.connect(c)
        } catch { note = error.localizedDescription }
        refreshClients()
    }

    /// Headless check of every connector against a throw-away home directory.
    /// Run: FIGMA_BRIDGE_HOME=/tmp/fakehome FigmaBridge --selftest-connect
    private func selfTestConnect() -> Never {
        var failures = 0
        func check(_ name: String, _ ok: Bool) { print("\(ok ? "PASS" : "FAIL")  \(name)"); if !ok { failures += 1 } }
        guard Connectors.testMode else { print("refusing: set FIGMA_BRIDGE_HOME to a scratch directory"); exit(2) }
        do { try Connectors.installShim(from: Bundle.main.resourceURL?.appendingPathComponent("shim/shim.mjs")) } catch { check("shim installs: \(error)", false) }
        check("shim installed to the state dir", FileManager.default.fileExists(atPath: Connectors.shimPath))
        for c in Connectors.clients {
            if case .snippetOnly = c.kind { check("\(c.name): snippet mentions shim", Connectors.zedSnippet().contains(Connectors.shimPath)); continue }
            do {
                _ = try Connectors.connect(c)
                check("\(c.name): connect writes the entry", Connectors.isConnected(c))
                _ = try Connectors.connect(c)     // idempotent
                check("\(c.name): connect twice is harmless", Connectors.isConnected(c))
                _ = try Connectors.disconnect(c)
                check("\(c.name): disconnect removes it", !Connectors.isConnected(c))
            } catch { check("\(c.name): \(error.localizedDescription)", false) }
        }
        // merge safety: other servers and settings survive; non-JSON is refused
        let cd = Connectors.url("Library/Application Support/Claude/claude_desktop_config.json")
        try? FileManager.default.createDirectory(at: cd.deletingLastPathComponent(), withIntermediateDirectories: true)
        try? #"{"theme":"dark","mcpServers":{"other":{"command":"x"}}}"#.write(to: cd, atomically: true, encoding: .utf8)
        _ = try? Connectors.connect(Connectors.clients.first { $0.id == "claude-desktop" }!)
        let merged = Connectors.readJSON(cd)
        check("merge keeps other servers and settings", (merged?["theme"] as? String) == "dark" && ((merged?["mcpServers"] as? [String: Any])?["other"] != nil))
        check("backup written once", FileManager.default.fileExists(atPath: cd.appendingPathExtension("figmabridge.bak").path))
        let cur = Connectors.url(".cursor/mcp.json")
        try? "// comment\n{ \"mcpServers\": {} }".write(to: cur, atomically: true, encoding: .utf8)
        var refused = false
        do { _ = try Connectors.connect(Connectors.clients.first { $0.id == "cursor" }!) } catch { refused = true }
        check("non-JSON config is refused and left untouched", refused && ((try? String(contentsOf: cur, encoding: .utf8)) ?? "").hasPrefix("// comment"))
        let cx = Connectors.url(".codex/config.toml")
        try? "model = \"x\"\n\n[mcp_servers.keep]\ncommand = \"y\"\n".write(to: cx, atomically: true, encoding: .utf8)
        _ = try? Connectors.connect(Connectors.clients.first { $0.id == "codex" }!)
        _ = try? Connectors.disconnect(Connectors.clients.first { $0.id == "codex" }!)
        let toml = (try? String(contentsOf: cx, encoding: .utf8)) ?? ""
        check("Codex TOML: user content preserved, block removed", toml.contains("[mcp_servers.keep]") && toml.contains("model = ") && !toml.contains("figma-bridge"))
        print(failures == 0 ? "SELFTEST-CONNECT PASSED" : "SELFTEST-CONNECT FAILED")
        exit(failures == 0 ? 0 : 1)
    }

    func copy(_ s: String) {
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString(s, forType: .string)
    }

    // MARK: files, login item
    func openAuditLog() { NSWorkspace.shared.open(stateDir.appendingPathComponent("audit.jsonl")) }
    func openStateFolder() { NSWorkspace.shared.open(stateDir) }

    func setLaunchAtLogin(_ on: Bool) {
        do {
            if on { try SMAppService.mainApp.register() } else { try SMAppService.mainApp.unregister() }
        } catch { note = "Login item: \(error.localizedDescription)" }
        launchAtLogin = (SMAppService.mainApp.status == .enabled)
    }

    private static func randomHex(_ bytes: Int) -> String {
        var b = [UInt8](repeating: 0, count: bytes)
        _ = SecRandomCopyBytes(kSecRandomDefault, bytes, &b)
        return b.map { String(format: "%02x", $0) }.joined()
    }
}
