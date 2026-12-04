// ClaudeMod.swift — installs, removes and reports Myna Play, the Claude Code
// mod that draws "Myna controls" (Play, Bold, Summary, Chat, Queue, Pause,
// Stop) under each finished Claude reply and adds /myna.
//
// The mod ships inside Myna.app as a directory marketplace named "myna"
// (Contents/Resources/setup/claude-mod, staged from integrations/claude by
// dist/stage-setup.sh, tests left out). Install copies it to a stable place,
// ~/Library/Application Support/Myna/claude-mod, since the app bundle is
// replaced on every update, then lets Claude Code's own CLI register it:
//
//   claude plugin marketplace add <that folder>
//   claude plugin install myna-play@myna
//
// Remove runs `claude plugin uninstall` and `claude plugin marketplace
// remove`. Myna never edits Claude Code's settings files itself: the mod's
// three options go through `claude plugin configure --values-stdin`.
//
// Separate from the Stop + Notification hook setup installs
// (myna-cc-announce.py): that one feeds the pill, the toasts and hands-free
// reading; this one draws controls inside Claude Code. Either works alone.
import Foundation

/// The mod's options, as plugin.json's `userConfig` declares them.
struct ClaudeModOptions: Equatable, Sendable {
    var model: String = ClaudeMod.haiku
    var nameSessions = false
    var costLine = "off"

    /// What `claude plugin configure --values-stdin` takes: single-line strings.
    var values: [String: String] {
        ["model": model, "nameSessions": nameSessions ? "true" : "false", "costLine": costLine]
    }
}

/// One installed copy of the mod, as `claude plugin list --json` reports it.
struct ClaudeModInstall: Equatable, Sendable {
    let id: String
    let version: String
    let enabled: Bool
    /// Where Claude Code reads the mod from, for a directory marketplace.
    let folder: String?
    let errors: [String]

    /// Installed by Myna (from Application Support), not by hand.
    func isManaged(stableFolder: URL) -> Bool {
        id == ClaudeMod.pluginID && (folder?.hasPrefix(stableFolder.path) ?? false)
    }
}

enum ClaudeModStatus: Equatable, Sendable {
    case checking
    /// No `claude` command on the login shell's PATH or the usual places.
    case noClaudeCode
    /// Claude Code is there but predates mods.
    case tooOld(version: String)
    case notInstalled(version: String)
    case installed(ClaudeModInstall, ClaudeModOptions)
}

enum ClaudeModError: LocalizedError, Equatable {
    case notBundled
    case marketplaceTaken(path: String)
    case command(String)

    var errorDescription: String? {
        switch self {
        case .notBundled:
            return "This copy of Myna doesn't include the Claude Code mod."
        case .marketplaceTaken(let path):
            return "Claude Code already has a marketplace named “myna”, from \(path). Remove it there first."
        case .command(let message):
            return message
        }
    }
}

enum ClaudeMod {
    static let marketplace = "myna"
    static let plugin = "myna-play"
    static let pluginID = "myna-play@myna"
    static let haiku = "claude-haiku-5-5"
    static let sonnet = "claude-sonnet-5-5"

    /// ~/Library/Application Support/Myna/claude-mod — the marketplace folder
    /// Claude Code reads from once installed.
    static var stableFolder: URL {
        let base = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first
            ?? URL(fileURLWithPath: NSHomeDirectory()).appendingPathComponent("Library/Application Support")
        return base.appendingPathComponent("Myna/claude-mod", isDirectory: true)
    }

    /// The copy inside Myna.app.
    static var bundledFolder: URL? {
        guard let url = Bundle.main.resourceURL?.appendingPathComponent("setup/claude-mod", isDirectory: true),
              FileManager.default.fileExists(atPath: url.appendingPathComponent(".claude-plugin/marketplace.json").path)
        else { return nil }
        return url
    }

    // MARK: - status

    static func status() async -> ClaudeModStatus {
        guard let cli = await ClaudeCLI.locate() else { return .noClaudeCode }
        let version = ClaudeModParse.version(await cli.run(["--version"]).stdout) ?? "unknown"
        let help = await cli.run(["plugin", "--help"])
        guard ClaudeModParse.supportsMods(pluginHelp: help.stdout + help.stderr) else {
            return .tooOld(version: version)
        }
        let list = await cli.run(["plugin", "list", "--json"])
        guard let install = ClaudeModParse.install(fromPluginList: list.stdout) else {
            return .notInstalled(version: version)
        }
        let configured = await cli.run(["plugin", "configure", install.id, "--json"])
        return .installed(install, ClaudeModParse.options(fromConfigure: configured.stdout))
    }

    // MARK: - install / remove

    static func install(options: ClaudeModOptions = ClaudeModOptions()) async throws {
        guard let cli = await ClaudeCLI.locate() else { throw ClaudeModError.command("Claude Code isn't installed.") }
        let folder = try copyBundle()
        switch try await marketplacePath(cli) {
        case nil:
            try await cli.check(["plugin", "marketplace", "add", folder.path])
        case let path? where path == folder.path:
            _ = await cli.run(["plugin", "marketplace", "update", marketplace])
        case let path?:
            throw ClaudeModError.marketplaceTaken(path: path)
        }
        let config = options.values.sorted { $0.key < $1.key }.flatMap { ["--config", "\($0.key)=\($0.value)"] }
        try await cli.check(["plugin", "install", pluginID] + config)
        Log(.app).info("ClaudeMod: installed \(pluginID) from \(folder.path)")
    }

    static func remove(_ install: ClaudeModInstall) async throws {
        guard let cli = await ClaudeCLI.locate() else { throw ClaudeModError.command("Claude Code isn't installed.") }
        try await cli.check(["plugin", "uninstall", install.id])
        // Only the marketplace Myna added goes; one set up by hand stays.
        if install.isManaged(stableFolder: stableFolder),
           try await marketplacePath(cli) == stableFolder.path {
            try await cli.check(["plugin", "marketplace", "remove", marketplace])
            try? FileManager.default.removeItem(at: stableFolder)
        }
        Log(.app).info("ClaudeMod: removed \(install.id)")
    }

    static func configure(_ install: ClaudeModInstall, options: ClaudeModOptions) async throws {
        guard let cli = await ClaudeCLI.locate() else { throw ClaudeModError.command("Claude Code isn't installed.") }
        let json = try JSONSerialization.data(withJSONObject: options.values, options: [.sortedKeys])
        try await cli.check(["plugin", "configure", install.id, "--values-stdin"], stdin: json)
    }

    /// After a Myna update: when Myna installed the mod and the app now
    /// carries a newer one, copies it over and tells Claude Code. Runs no
    /// command at all when nothing changed.
    static func refreshIfStale() async {
        guard let bundled = bundledFolder,
              FileManager.default.fileExists(atPath: stableFolder.path),
              let new = ClaudeModParse.pluginVersion(in: bundled),
              ClaudeModParse.pluginVersion(in: stableFolder) != new
        else { return }
        do {
            _ = try copyBundle()
            if let cli = await ClaudeCLI.locate() {
                _ = await cli.run(["plugin", "marketplace", "update", marketplace])
                _ = await cli.run(["plugin", "update", pluginID])
            }
            Log(.app).info("ClaudeMod: refreshed the installed mod to \(new)")
        } catch {
            Log(.app).warn("ClaudeMod: couldn't refresh the mod: \(error.localizedDescription)")
        }
    }

    private static func copyBundle() throws -> URL {
        guard let bundled = bundledFolder else { throw ClaudeModError.notBundled }
        let manager = FileManager.default
        let folder = stableFolder
        try manager.createDirectory(at: folder.deletingLastPathComponent(), withIntermediateDirectories: true)
        if manager.fileExists(atPath: folder.path) { try manager.removeItem(at: folder) }
        try manager.copyItem(at: bundled, to: folder)
        return folder
    }

    /// The folder Claude Code's "myna" marketplace reads from, if it has one.
    private static func marketplacePath(_ cli: ClaudeCLI) async throws -> String? {
        let listed = await cli.run(["plugin", "marketplace", "list", "--json"])
        return ClaudeModParse.marketplacePath(named: marketplace, in: listed.stdout)
    }
}

// MARK: - parsing (pure, unit-tested)

enum ClaudeModParse {
    /// "2.1.299 (Claude Code)" → "2.1.299".
    static func version(_ output: String) -> String? {
        output.split(whereSeparator: \.isWhitespace).first.map(String.init).flatMap { $0.first?.isNumber == true ? $0 : nil }
    }

    /// Mods (hooks modules, `userConfig`) arrived with `claude plugin test`
    /// and `claude plugin configure`; a Claude Code without both would
    /// install the mod and silently never run it.
    static func supportsMods(pluginHelp: String) -> Bool {
        let commands = pluginHelp.split(separator: "\n").compactMap { line in
            line.split(whereSeparator: \.isWhitespace).first.map(String.init)
        }
        return commands.contains("test") && commands.contains("configure")
    }

    /// The first installed myna-play, Myna's own copy first.
    static func install(fromPluginList json: String) -> ClaudeModInstall? {
        guard let rows = try? JSONSerialization.jsonObject(with: Data(json.utf8)) as? [[String: Any]] else { return nil }
        let mine = rows.filter { ($0["id"] as? String)?.hasPrefix(ClaudeMod.plugin + "@") == true }
        guard let row = mine.first(where: { $0["id"] as? String == ClaudeMod.pluginID }) ?? mine.first,
              let id = row["id"] as? String
        else { return nil }
        return ClaudeModInstall(
            id: id,
            version: row["folderVersion"] as? String ?? row["version"] as? String ?? "",
            enabled: row["enabled"] as? Bool ?? true,
            folder: row["readFromFolder"] as? String,
            errors: row["errors"] as? [String] ?? []
        )
    }

    /// `claude plugin configure <id> --json`'s `inputs`: each value a string.
    static func options(fromConfigure json: String) -> ClaudeModOptions {
        var options = ClaudeModOptions()
        guard let root = try? JSONSerialization.jsonObject(with: Data(json.utf8)) as? [String: Any],
              let inputs = root["inputs"] as? [String: Any]
        else { return options }
        if let model = inputs["model"] as? String, [ClaudeMod.haiku, ClaudeMod.sonnet].contains(model) {
            options.model = model
        }
        options.nameSessions = "\(inputs["nameSessions"] ?? "false")" == "true"
        if let cost = inputs["costLine"] as? String, ["off", "usd", "usd+inr"].contains(cost) {
            options.costLine = cost
        }
        return options
    }

    static func marketplacePath(named name: String, in json: String) -> String? {
        guard let rows = try? JSONSerialization.jsonObject(with: Data(json.utf8)) as? [[String: Any]],
              let row = rows.first(where: { $0["name"] as? String == name })
        else { return nil }
        return row["path"] as? String ?? row["installLocation"] as? String ?? "elsewhere"
    }

    static func pluginVersion(in marketplaceFolder: URL) -> String? {
        let manifest = marketplaceFolder.appendingPathComponent("\(ClaudeMod.plugin)/.claude-plugin/plugin.json")
        guard let data = try? Data(contentsOf: manifest),
              let root = try? JSONSerialization.jsonObject(with: data) as? [String: Any]
        else { return nil }
        return root["version"] as? String
    }
}

// MARK: - the claude command

/// Runs the `claude` CLI the way the person's terminal would find it. A GUI
/// app's PATH is minimal, so the command is looked up through a login shell
/// first, then in the places Claude Code's installers put it.
struct ClaudeCLI: Sendable {
    let executable: URL
    let environment: [String: String]

    struct Output: Sendable {
        let status: Int32
        let stdout: String
        let stderr: String
    }

    static func locate() async -> ClaudeCLI? {
        let shell = ProcessInfo.processInfo.environment["SHELL"] ?? "/bin/zsh"
        // Both answers in one login shell: the command's path and the PATH it runs under.
        let probe = await runProcess(
            URL(fileURLWithPath: shell),
            ["-lc", "command -v claude; printf '%s' \"$PATH\""],
            environment: ProcessInfo.processInfo.environment,
            timeout: 8
        )
        let lines = probe.stdout.split(separator: "\n").map(String.init)
        var environment = SetupController.scriptEnvironment()
        if let path = lines.last, path.contains("/") { environment["PATH"] = path + ":" + (environment["PATH"] ?? "") }
        let home = NSHomeDirectory()
        let candidates = lines.filter { $0.hasPrefix("/") && $0.hasSuffix("/claude") } + [
            "\(home)/.local/bin/claude",
            "\(home)/.claude/local/claude",
            "/opt/homebrew/bin/claude",
            "/usr/local/bin/claude",
            "\(home)/.npm-global/bin/claude",
            "\(home)/.bun/bin/claude",
        ]
        guard let found = candidates.first(where: { FileManager.default.isExecutableFile(atPath: $0) }) else {
            return nil
        }
        return ClaudeCLI(executable: URL(fileURLWithPath: found), environment: environment)
    }

    func run(_ arguments: [String], stdin: Data? = nil) async -> Output {
        await Self.runProcess(executable, arguments, environment: environment, stdin: stdin, timeout: 120)
    }

    /// Runs and throws the command's own last line of output when it fails.
    func check(_ arguments: [String], stdin: Data? = nil) async throws {
        let out = await run(arguments, stdin: stdin)
        guard out.status == 0 else {
            // The reason is on stderr ("✘ Failed to install …"); stdout only has progress.
            let lastLine = { (text: String) in
                text.split(separator: "\n")
                    .map { $0.trimmingCharacters(in: .whitespaces) }
                    .last { !$0.isEmpty && !$0.contains("SessionEnd hook") && !$0.hasPrefix("[rtk]") }
                    .map { $0.hasPrefix("✘") ? String($0.dropFirst()).trimmingCharacters(in: .whitespaces) : $0 }
            }
            let said = lastLine(out.stderr) ?? lastLine(out.stdout)
            Log(.app).warn("ClaudeMod: claude \(arguments.joined(separator: " ")) exited \(out.status): \(said ?? "")")
            throw ClaudeModError.command(said ?? "claude \(arguments.prefix(2).joined(separator: " ")) failed (\(out.status)).")
        }
    }

    private static func runProcess(
        _ executable: URL,
        _ arguments: [String],
        environment: [String: String],
        stdin: Data? = nil,
        timeout: TimeInterval
    ) async -> Output {
        await Task.detached { runBlocking(executable, arguments, environment: environment, stdin: stdin, timeout: timeout) }.value
    }

    private static func runBlocking(
        _ executable: URL,
        _ arguments: [String],
        environment: [String: String],
        stdin: Data?,
        timeout: TimeInterval
    ) -> Output {
        let process = Process()
        process.executableURL = executable
        process.arguments = arguments
        process.environment = environment
        process.currentDirectoryURL = URL(fileURLWithPath: NSHomeDirectory())
        let out = Pipe()
        let err = Pipe()
        let input = Pipe()
        process.standardOutput = out
        process.standardError = err
        process.standardInput = input
        do {
            try process.run()
        } catch {
            return Output(status: -1, stdout: "", stderr: error.localizedDescription)
        }
        if let stdin { input.fileHandleForWriting.write(stdin) }
        try? input.fileHandleForWriting.close()
        let deadline = DispatchWorkItem { if process.isRunning { process.terminate() } }
        DispatchQueue.global().asyncAfter(deadline: .now() + timeout, execute: deadline)
        // stderr drains on its own queue so neither pipe can fill and stall the other.
        let errData = LockedData()
        let group = DispatchGroup()
        group.enter()
        DispatchQueue.global().async {
            errData.set(err.fileHandleForReading.readDataToEndOfFile())
            group.leave()
        }
        let outData = out.fileHandleForReading.readDataToEndOfFile()
        group.wait()
        process.waitUntilExit()
        deadline.cancel()
        return Output(
            status: process.terminationStatus,
            stdout: String(bytes: outData, encoding: .utf8) ?? "",
            stderr: String(bytes: errData.get(), encoding: .utf8) ?? ""
        )
    }
}

private final class LockedData: @unchecked Sendable {
    private let lock = NSLock()
    private var data = Data()
    func set(_ new: Data) { lock.lock(); data = new; lock.unlock() }
    func get() -> Data { lock.lock(); defer { lock.unlock() }; return data }
}
