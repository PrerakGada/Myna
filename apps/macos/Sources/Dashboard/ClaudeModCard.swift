// ClaudeModCard.swift — the Reading pane's "Myna controls in Claude Code"
// card: installs or removes the Myna Play mod (ClaudeMod) and sets its three
// options. Everything goes through the `claude` CLI, so the card reports what
// Claude Code itself says, re-read each time the card appears.
//
// Its own file, like ClaudeHandsFreeCard, so the Reading pane includes it
// with one line.
import AppKit
import SwiftUI

@MainActor
final class ClaudeModModel: ObservableObject {
    @Published private(set) var status: ClaudeModStatus = .checking
    /// What the card is doing right now ("Installing…"), when busy.
    @Published private(set) var working: String?
    @Published private(set) var problem: String?
    /// Shown after a change, until the next one.
    @Published private(set) var note: String?
    @Published var options = ClaudeModOptions()
    /// The options as Claude Code last reported or saved them.
    private var saved = ClaudeModOptions()

    func refresh() async {
        status = .checking
        status = await ClaudeMod.status()
        if case .installed(_, let current) = status {
            saved = current
            options = current
        }
    }

    func install() async {
        await perform("Installing…", done: "Installed. Start a new Claude Code session, or run /reload-plugins in an open one.") {
            try await ClaudeMod.install(options: self.options)
        }
    }

    func remove(_ install: ClaudeModInstall) async {
        await perform("Removing…", done: "Removed. Open Claude Code sessions keep the controls until they restart.") {
            try await ClaudeMod.remove(install)
        }
    }

    /// Saves the options when the person changed them (not when a refresh loaded them).
    func apply(_ install: ClaudeModInstall) async {
        let wanted = options
        guard wanted != saved, working == nil else { return }
        await perform("Saving…", done: "Saved. New sessions use it; run /reload-plugins in an open one.", refresh: false) {
            try await ClaudeMod.configure(install, options: wanted)
            self.saved = wanted
        }
    }

    private func perform(_ label: String, done: String, refresh: Bool = true, _ work: @escaping () async throws -> Void) async {
        working = label
        problem = nil
        note = nil
        do {
            try await work()
            note = done
        } catch {
            problem = error.localizedDescription
        }
        working = nil
        if refresh { await self.refresh() }
    }
}

struct ClaudeModCard: View {
    @StateObject private var model = ClaudeModModel()

    var body: some View {
        DashCard {
            VStack(alignment: .leading, spacing: 0) {
                DashSectionTitle("Myna controls in Claude Code")
                    .padding(.bottom, 4)
                Text("A row under each finished Claude Code reply: Play, Bold claims, Summary, Chat "
                    + "summary, Queue, Pause and Stop, plus /myna in any session. Myna must be running. "
                    + "Summary and Chat make one small Claude call each, on your Claude Code login.")
                    .font(DashboardDesign.captionFont)
                    .foregroundStyle(DashboardDesign.secondary)
                    .fixedSize(horizontal: false, vertical: true)
                    .padding(.bottom, 6)
                statusRow
                if let line = model.problem ?? model.note {
                    Text(line)
                        .font(DashboardDesign.captionFont)
                        .foregroundStyle(model.problem == nil ? DashboardDesign.secondary : DashboardDesign.accent)
                        .fixedSize(horizontal: false, vertical: true)
                        .padding(.bottom, 4)
                }
                if case .installed(let install, _) = model.status {
                    DashDivider()
                    optionRows(install)
                }
            }
        }
        .task { await model.refresh() }
    }

    @ViewBuilder private var statusRow: some View {
        switch model.status {
        case .checking:
            DashRow("Checking Claude Code…") { ProgressView().controlSize(.small) }
        case .noClaudeCode:
            DashRow(
                "Claude Code isn't installed",
                help: "Myna looks for the claude command the way your terminal finds it. "
                    + "Install Claude Code, then check again."
            ) {
                HStack(spacing: 8) {
                    Button("Get Claude Code") {
                        NSWorkspace.shared.open(URL(string: "https://claude.com/claude-code")!)
                    }
                    checkAgain
                }
            }
        case .tooOld(let version):
            DashRow(
                "Claude Code \(version) is too old for mods",
                help: "Run claude update in a terminal, then check again."
            ) {
                checkAgain
            }
        case .notInstalled:
            DashRow("Not installed") {
                busyOr { Button("Install") { Task { await model.install() } } }
            }
        case .installed(let install, _):
            DashRow(installedTitle(install), help: installedHelp(install)) {
                busyOr { Button("Remove") { Task { await model.remove(install) } } }
            }
        }
    }

    @ViewBuilder private func optionRows(_ install: ClaudeModInstall) -> some View {
        DashRow(
            "Model for Summary and Chat",
            help: "Haiku is the cheaper; Sonnet writes closer summaries."
        ) {
            Picker("", selection: $model.options.model) {
                Text("Haiku 5.5").tag(ClaudeMod.haiku)
                Text("Sonnet 5.5").tag(ClaudeMod.sonnet)
            }
            .labelsHidden().pickerStyle(.segmented).fixedSize()
        }
        DashDivider()
        DashRow(
            "Name my sessions",
            help: "After the first turn and every third after, one call names the session and gives "
                + "it a colour, so many open sessions are easy to tell apart. A name you type stops it."
        ) {
            Toggle("", isOn: $model.options.nameSessions).labelsHidden().toggleStyle(.switch)
        }
        DashDivider()
        DashRow(
            "Show what summaries cost",
            help: "At Claude API rates, in each summary's box. On a Pro or Max login the calls use "
                + "your plan instead of being billed. /myna cost always reports."
        ) {
            Picker("", selection: $model.options.costLine) {
                Text("Off").tag("off")
                Text("Dollars").tag("usd")
                Text("Dollars and rupees").tag("usd+inr")
            }
            .labelsHidden().fixedSize()
        }
        .onChange(of: model.options) { _ in
            Task { await model.apply(install) }
        }
    }

    private func installedTitle(_ install: ClaudeModInstall) -> String {
        if !install.errors.isEmpty { return "Installed, but Claude Code can't load it" }
        if !install.enabled { return "Installed, turned off in Claude Code" }
        return "Installed · \(install.version)"
    }

    private func installedHelp(_ install: ClaudeModInstall) -> String? {
        if let error = install.errors.first { return error }
        if !install.isManaged(stableFolder: ClaudeMod.stableFolder) {
            return "Your own copy (\(install.id)\(install.folder.map { ", from \($0)" } ?? "")). "
                + "Myna doesn't update it; Remove uninstalls it."
        }
        if !install.enabled { return "Turn it back on with claude plugin enable \(install.id)." }
        return nil
    }

    private var checkAgain: some View {
        Button("Check again") { Task { await model.refresh() } }
    }

    @ViewBuilder private func busyOr(@ViewBuilder _ control: () -> some View) -> some View {
        if let working = model.working {
            HStack(spacing: 6) {
                ProgressView().controlSize(.small)
                Text(working).font(DashboardDesign.captionFont).foregroundStyle(DashboardDesign.secondary)
            }
        } else {
            control()
        }
    }
}
