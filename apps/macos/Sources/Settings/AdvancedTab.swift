// AdvancedTab.swift — updates, floating pill, logging, feedback, cache, and reset.
import AppKit
import SwiftUI

public struct AdvancedTab: View {
    @ObservedObject var viewModel: SettingsViewModel
    let updates: UpdateController?
    @State private var resetConfirming = false
    @State private var lastAction: String?

    // Floating-pill master toggle (Lane A, v0.2.x). Default ON.
    // Persisted under the same dev.myna.app.* keyspace as the other
    // settings; not modelled in SettingsViewModel because the pill
    // module reads the raw UserDefaults key directly to avoid a
    // dependency on SettingsViewModel from FloatingPill.
    @AppStorage("dev.myna.app.showFloatingPill") private var showFloatingPill: Bool = true

    public init(viewModel: SettingsViewModel, updates: UpdateController? = nil) {
        self.viewModel = viewModel
        self.updates = updates
    }

    public var body: some View {
        Form {
            if let updates {
                UpdatesSettingsSection(updates: updates)
            }
            Section("Floating pill") {
                Toggle("Show floating pill while speaking", isOn: $showFloatingPill)
                Toggle("Keep floating pill always visible", isOn: $viewModel.pillAlwaysVisible)
                    .disabled(!showFloatingPill)
                Toggle("Live captions in the pill", isOn: $viewModel.pillLiveCaptions)
                    .disabled(!showFloatingPill)
                // swiftlint:disable:next line_length
                Text("A small chip appears at the bottom of your active display when Myna is speaking. Hover to expand into a mini-player. Turn on \u{201C}always visible\u{201D} to keep the chip on screen even when nothing is playing — drag it anywhere and Myna will remember.")
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }
            Section("Logging") {
                Picker("Level:", selection: $viewModel.logLevel) {
                    ForEach(LogLevel.allCases, id: \.self) { level in
                        Text(level.rawValue.capitalized).tag(level.rawValue)
                    }
                }
                Button("Open Logs folder") {
                    NSWorkspace.shared.activateFileViewerSelecting([LogFileMirror.shared.currentLogURL])
                }
            }
            Section("Feedback") {
                HStack {
                    Button("Report a Problem…") { FeedbackLauncher.shared.present(kind: .problem) }
                    Button("Send Feedback…") { FeedbackLauncher.shared.present(kind: .idea) }
                }
            }
            Section("Cache") {
                Button("Clear cache") {
                    let ok = viewModel.clearCache()
                    lastAction = ok ? "cleared ~/Library/Caches/Myna/" : "could not clear cache"
                }
            }
            Section("Reset") {
                Button("Reset all settings") { resetConfirming = true }
                    .foregroundStyle(.red)
                    .confirmationDialog(
                        "Reset every Myna preference?",
                        isPresented: $resetConfirming,
                        titleVisibility: .visible
                    ) {
                        Button("Reset", role: .destructive) {
                            viewModel.resetAll()
                            lastAction = "all settings reset to defaults"
                        }
                        Button("Cancel", role: .cancel) {}
                    }
            }
            if let lastAction {
                Section {
                    Text(lastAction).font(.caption).foregroundStyle(.secondary)
                }
            }
        }
        .formStyle(.grouped)
        .frame(width: 520, height: 400)
    }
}

private struct UpdatesSettingsSection: View {
    @ObservedObject var updates: UpdateController

    var body: some View {
        Section("Updates") {
            if updates.state.needsAttention {
                HStack(spacing: 10) {
                    Image(
                        systemName: updates.state.isReadyToInstall
                            ? "arrow.clockwise.circle.fill"
                            : "arrow.down.circle.fill"
                    )
                    .foregroundStyle(Color.accentColor)
                    VStack(alignment: .leading, spacing: 2) {
                        Text(UpdateCopy.bannerTitle(for: updates.state))
                            .fontWeight(.semibold)
                        Text(UpdateCopy.bannerMessage(for: updates.state))
                            .font(.caption)
                            .foregroundStyle(.secondary)
                    }
                    Spacer()
                    Button(UpdateCopy.actionTitle(for: updates.state)) {
                        updates.installNow()
                    }
                    .buttonStyle(.borderedProminent)
                }
            }
            LabeledContent("Version", value: updates.currentVersionDescription)
            LabeledContent("Last checked", value: UpdateCopy.lastCheckText(for: updates.lastUpdateCheckDate))
            HStack {
                Button("Check for Updates") {
                    updates.checkForUpdates()
                }
                .disabled(!updates.canCheckForUpdates)
            }
            Toggle("Check for updates automatically", isOn: $updates.automaticallyChecksForUpdates)
            Toggle("Download updates in the background", isOn: $updates.automaticallyDownloadsUpdates)
                .disabled(!updates.automaticallyChecksForUpdates)
        }
    }
}
