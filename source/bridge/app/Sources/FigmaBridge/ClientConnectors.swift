import Foundation

/// One entry per AI client the menu can connect. Every client launches the same stdio shim, so no secret is written into
/// client configs and the shim can start the app on demand.
struct ClientSpec: Identifiable {
    enum Kind {
        case jsonServers(file: String, key: String, includeType: Bool)  // Claude Desktop, Cursor, Gemini CLI, VS Code
        case codexToml(file: String)
        case claudeCodeCLI
        case snippetOnly                                                // Zed (JSONC settings: never edited automatically)
    }
    let id: String
    let name: String
    let kind: Kind
    let detectPath: String          // relative to home; the client counts as present if this exists
}

enum ConnectorError: LocalizedError {
    case message(String)
    var errorDescription: String? { if case .message(let m) = self { return m }; return nil }
}

enum Connectors {
    static let serverName = "figma-bridge"

    /// `~`, overridable for tests so they never touch real configs.
    static var home: URL {
        if let o = ProcessInfo.processInfo.environment["FIGMA_BRIDGE_HOME"] { return URL(fileURLWithPath: o) }
        return FileManager.default.homeDirectoryForCurrentUser
    }
    static var testMode: Bool { ProcessInfo.processInfo.environment["FIGMA_BRIDGE_HOME"] != nil }
    static var stateDir: URL { home.appendingPathComponent("Library/Application Support/FigmaBridge") }
    static var shimPath: String { stateDir.appendingPathComponent("shim.mjs").path }

    static let clients: [ClientSpec] = [
        ClientSpec(id: "claude-code", name: "Claude Code", kind: .claudeCodeCLI, detectPath: ".claude"),
        ClientSpec(id: "claude-desktop", name: "Claude Desktop",
                   kind: .jsonServers(file: "Library/Application Support/Claude/claude_desktop_config.json", key: "mcpServers", includeType: false),
                   detectPath: "Library/Application Support/Claude"),
        ClientSpec(id: "codex", name: "Codex", kind: .codexToml(file: ".codex/config.toml"), detectPath: ".codex"),
        ClientSpec(id: "cursor", name: "Cursor",
                   kind: .jsonServers(file: ".cursor/mcp.json", key: "mcpServers", includeType: false), detectPath: ".cursor"),
        ClientSpec(id: "gemini", name: "Gemini CLI",
                   kind: .jsonServers(file: ".gemini/settings.json", key: "mcpServers", includeType: false), detectPath: ".gemini"),
        ClientSpec(id: "vscode", name: "VS Code",
                   kind: .jsonServers(file: "Library/Application Support/Code/User/mcp.json", key: "servers", includeType: true),
                   detectPath: "Library/Application Support/Code/User"),
        ClientSpec(id: "zed", name: "Zed (copy snippet)", kind: .snippetOnly, detectPath: ".config/zed"),
    ]

    static func nodePath() -> String {
        ["/opt/homebrew/bin/node", "/usr/local/bin/node", "/usr/bin/node"].first { FileManager.default.isExecutableFile(atPath: $0) } ?? "node"
    }
    static func claudeBinary() -> String? {
        let h = FileManager.default.homeDirectoryForCurrentUser.path
        return ["\(h)/.local/bin/claude", "/opt/homebrew/bin/claude", "/usr/local/bin/claude"].first { FileManager.default.isExecutableFile(atPath: $0) }
    }
    static func url(_ rel: String) -> URL { home.appendingPathComponent(rel) }

    static func isPresent(_ c: ClientSpec) -> Bool {
        if case .claudeCodeCLI = c.kind, !testMode { return claudeBinary() != nil }
        if case .snippetOnly = c.kind { return true }
        return FileManager.default.fileExists(atPath: url(c.detectPath).path)
    }

    /// Copy the bundled shim to a stable path that client configs can reference.
    static func installShim(from bundled: URL?) throws {
        guard let src = bundled else { throw ConnectorError.message("shim missing from the app bundle") }
        try FileManager.default.createDirectory(at: stateDir, withIntermediateDirectories: true)
        let dst = URL(fileURLWithPath: shimPath)
        try? FileManager.default.removeItem(at: dst)
        try FileManager.default.copyItem(at: src, to: dst)
    }

    // MARK: status
    static func isConnected(_ c: ClientSpec) -> Bool {
        switch c.kind {
        case .jsonServers(let file, let key, _):
            guard let obj = readJSON(url(file)), let servers = obj[key] as? [String: Any] else { return false }
            return servers[serverName] != nil
        case .codexToml(let file):
            return ((try? String(contentsOf: url(file), encoding: .utf8)) ?? "").contains(codexStart)
        case .claudeCodeCLI:
            // user-scope servers live in ~/.claude.json under "mcpServers"
            guard let obj = readJSON(url(".claude.json")), let servers = obj["mcpServers"] as? [String: Any] else { return false }
            return servers[serverName] != nil
        case .snippetOnly:
            return false
        }
    }

    // MARK: connect / disconnect
    @discardableResult
    static func connect(_ c: ClientSpec) throws -> String {
        let node = nodePath(), shim = shimPath
        guard FileManager.default.fileExists(atPath: shim) else { throw ConnectorError.message("shim not installed yet") }
        switch c.kind {
        case .jsonServers(let file, let key, let includeType):
            var entry: [String: Any] = ["command": node, "args": [shim]]
            if includeType { entry["type"] = "stdio" }
            try mergeJSON(url(file), key: key, name: serverName, entry: entry)
            return "Connected \(c.name). Restart it to load the server."
        case .codexToml(let file):
            try writeCodex(url(file), node: node, shim: shim)
            return "Connected Codex. Start a new Codex session."
        case .claudeCodeCLI:
            if testMode { try mergeJSON(url(".claude.json"), key: "mcpServers", name: serverName, entry: ["type": "stdio", "command": node, "args": [shim]]); return "Connected Claude Code (test)" }
            guard let bin = claudeBinary() else { throw ConnectorError.message("Claude Code CLI not found") }
            _ = try run(bin, ["mcp", "remove", "--scope", "user", serverName], allowFailure: true)
            _ = try run(bin, ["mcp", "add", "--scope", "user", serverName, "--", node, shim])
            return "Connected Claude Code (user scope). Start a new session."
        case .snippetOnly:
            throw ConnectorError.message("Zed: use Copy snippet")
        }
    }

    @discardableResult
    static func disconnect(_ c: ClientSpec) throws -> String {
        switch c.kind {
        case .jsonServers(let file, let key, _):
            try mergeJSON(url(file), key: key, name: serverName, entry: nil)
        case .codexToml(let file):
            try removeCodex(url(file))
        case .claudeCodeCLI:
            if testMode { try mergeJSON(url(".claude.json"), key: "mcpServers", name: serverName, entry: nil) }
            else if let bin = claudeBinary() { _ = try run(bin, ["mcp", "remove", "--scope", "user", serverName], allowFailure: true) }
        case .snippetOnly: break
        }
        return "Removed from \(c.name)"
    }

    static func zedSnippet() -> String {
        """
        "context_servers": {
          "figma-bridge": {
            "command": { "path": "\(nodePath())", "args": ["\(shimPath)"] }
          }
        }
        """
    }

    // MARK: JSON merge (merge-only, one-time backup, refuses non-JSON files)
    static func readJSON(_ file: URL) -> [String: Any]? {
        guard let d = try? Data(contentsOf: file), !d.isEmpty else { return nil }
        return (try? JSONSerialization.jsonObject(with: d)) as? [String: Any]
    }

    static func mergeJSON(_ file: URL, key: String, name: String, entry: [String: Any]?) throws {
        var root: [String: Any] = [:]
        let exists = FileManager.default.fileExists(atPath: file.path)
        if exists {
            let d = try Data(contentsOf: file)
            if !d.isEmpty {
                guard let obj = (try? JSONSerialization.jsonObject(with: d)) as? [String: Any] else {
                    throw ConnectorError.message("\(file.lastPathComponent) is not plain JSON (comments?). Left untouched; add the server by hand.")
                }
                root = obj
            }
            let bak = file.appendingPathExtension("figmabridge.bak")
            if !FileManager.default.fileExists(atPath: bak.path) { try? FileManager.default.copyItem(at: file, to: bak) }
        } else if entry == nil { return }
        var servers = root[key] as? [String: Any] ?? [:]
        if let e = entry { servers[name] = e } else { servers.removeValue(forKey: name) }
        root[key] = servers
        try FileManager.default.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
        let out = try JSONSerialization.data(withJSONObject: root, options: [.prettyPrinted, .sortedKeys, .withoutEscapingSlashes])
        try out.write(to: file, options: .atomic)
    }

    // MARK: Codex TOML (managed block between markers)
    static let codexStart = "# >>> figma-bridge (managed by Figma Bridge app)"
    static let codexEnd = "# <<< figma-bridge"

    static func stripCodexBlock(_ s: String) -> String {
        guard let a = s.range(of: codexStart), let b = s.range(of: codexEnd, range: a.upperBound..<s.endIndex) else { return s }
        var t = s
        t.removeSubrange(a.lowerBound..<b.upperBound)
        return t.trimmingCharacters(in: .whitespacesAndNewlines) + (t.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? "" : "\n")
    }

    static func writeCodex(_ file: URL, node: String, shim: String) throws {
        let existing = (try? String(contentsOf: file, encoding: .utf8)) ?? ""
        let base = stripCodexBlock(existing)
        if base.contains("[mcp_servers.\(serverName)]") {
            throw ConnectorError.message("config.toml already defines [mcp_servers.figma-bridge] by hand. Left untouched.")
        }
        if !existing.isEmpty {
            let bak = file.appendingPathExtension("figmabridge.bak")
            if !FileManager.default.fileExists(atPath: bak.path) { try? FileManager.default.copyItem(at: file, to: bak) }
        }
        let block = """
        \(codexStart)
        [mcp_servers.\(serverName)]
        command = "\(node)"
        args = ["\(shim)"]
        startup_timeout_sec = 30
        \(codexEnd)
        """
        let sep = base.isEmpty ? "" : "\n"
        try FileManager.default.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
        try (base + sep + block + "\n").write(to: file, atomically: true, encoding: .utf8)
    }

    static func removeCodex(_ file: URL) throws {
        guard let existing = try? String(contentsOf: file, encoding: .utf8), existing.contains(codexStart) else { return }
        try stripCodexBlock(existing).write(to: file, atomically: true, encoding: .utf8)
    }

    // MARK: process helper
    @discardableResult
    static func run(_ exe: String, _ args: [String], allowFailure: Bool = false) throws -> String {
        let p = Process(); p.executableURL = URL(fileURLWithPath: exe); p.arguments = args
        let pipe = Pipe(); p.standardOutput = pipe; p.standardError = pipe
        try p.run(); p.waitUntilExit()
        let out = String(data: pipe.fileHandleForReading.readDataToEndOfFile(), encoding: .utf8) ?? ""
        if p.terminationStatus != 0 && !allowFailure { throw ConnectorError.message(out.trimmingCharacters(in: .whitespacesAndNewlines).prefix(200).description) }
        return out
    }
}
