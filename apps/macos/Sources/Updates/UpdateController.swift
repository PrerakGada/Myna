// UpdateController.swift — Sparkle 2 beta-friendly update lifecycle.
//
// Owns a single SPUStandardUpdaterController (never a static singleton so
// callers cannot accidentally spin up two updaters) and turns Sparkle's
// background downloads + gentle reminders into unmistakable in-app state:
//   • .idle
//   • .available(version:)       — gentle reminder when background download is off
//   • .readyToInstall(version:)  — downloaded quietly; one click restarts to install
//
// Under XCTest, `start()` refuses to construct live Sparkle so tests never hit
// the network or spawn updater XPC services; tests pass a fake `UpdateBackend`.

import AppKit
import Combine
import Foundation
import Sparkle
import SwiftUI

/// User-facing update availability state surfaced across the menu bar,
/// popover, Dashboard, and Settings.
public enum UpdateState: Equatable, Sendable {
    case idle
    case available(version: String)
    case readyToInstall(version: String)

    /// True whenever the UI should highlight an actionable update.
    public var needsAttention: Bool {
        switch self {
        case .idle:
            false
        case .available, .readyToInstall:
            true
        }
    }

    /// The advertised update version, if an update is available or staged.
    public var version: String? {
        switch self {
        case .idle:
            nil
        case .available(let version), .readyToInstall(let version):
            version
        }
    }

    /// True once Sparkle has downloaded and staged the update for install-on-quit.
    public var isReadyToInstall: Bool {
        if case .readyToInstall = self { return true }
        return false
    }
}

/// Consistent, non-technical copy shared across every update surface.
public enum UpdateCopy {
    public static func bannerTitle(for state: UpdateState) -> String {
        switch state {
        case .idle:
            ""
        case .available(let version):
            "Myna \(version) Available"
        case .readyToInstall(let version):
            "Myna \(version) is ready"
        }
    }

    public static func bannerMessage(for state: UpdateState) -> String {
        switch state {
        case .idle:
            ""
        case .available:
            "A new version of Myna is ready to download."
        case .readyToInstall:
            "Downloaded in the background. Restart Myna to finish updating."
        }
    }

    public static func actionTitle(for state: UpdateState) -> String {
        switch state {
        case .idle:
            "Check for Updates"
        case .available:
            "Update Now"
        case .readyToInstall:
            "Restart to Update"
        }
    }

    /// Short caption for the narrow popover footer column.
    public static func compactActionTitle(for state: UpdateState) -> String {
        switch state {
        case .idle:
            "Updates"
        case .available:
            "Update"
        case .readyToInstall:
            "Restart"
        }
    }

    public static func tooltipSuffix(for state: UpdateState) -> String? {
        switch state {
        case .idle:
            nil
        case .available(let version):
            "Update \(version) available"
        case .readyToInstall(let version):
            "Update \(version) ready to install"
        }
    }

    public static func menuBarTooltip(for state: UpdateState) -> String {
        if let suffix = tooltipSuffix(for: state) {
            return "Myna — \(suffix)"
        }
        return "Myna"
    }

    public static func lastCheckText(for date: Date?, now: Date = Date()) -> String {
        guard let date else { return "Never checked" }
        let elapsed = now.timeIntervalSince(date)
        if elapsed < 60 && elapsed >= -5 {
            return "Just now"
        }
        let formatter = RelativeDateTimeFormatter()
        formatter.unitsStyle = .full
        return formatter.localizedString(for: date, relativeTo: now)
    }
}

/// Injectable updater seam so unit tests exercise `UpdateController` without
/// starting Sparkle or making network requests.
@MainActor
public protocol UpdateBackend: AnyObject {
    var canCheckForUpdates: Bool { get }
    var automaticallyChecksForUpdates: Bool { get set }
    var automaticallyDownloadsUpdates: Bool { get set }
    var lastUpdateCheckDate: Date? { get }
    var sessionInProgress: Bool { get }

    func start()
    func checkForUpdates()
    func checkForUpdatesInBackground()
}

/// Owns Myna's single Sparkle updater instance and publishes observable
/// state for every UI surface.
@MainActor
public final class UpdateController: NSObject, ObservableObject {
    @Published public private(set) var state: UpdateState = .idle
    @Published public private(set) var canCheckForUpdates: Bool = false

    @Published public var automaticallyChecksForUpdates: Bool = true {
        didSet {
            guard !isSyncingFromUpdater, oldValue != automaticallyChecksForUpdates else { return }
            if let injectedBackend {
                injectedBackend.automaticallyChecksForUpdates = automaticallyChecksForUpdates
            } else {
                controller?.updater.automaticallyChecksForUpdates = automaticallyChecksForUpdates
            }
        }
    }

    @Published public var automaticallyDownloadsUpdates: Bool = true {
        didSet {
            guard !isSyncingFromUpdater, oldValue != automaticallyDownloadsUpdates else { return }
            if let injectedBackend {
                injectedBackend.automaticallyDownloadsUpdates = automaticallyDownloadsUpdates
            } else {
                controller?.updater.automaticallyDownloadsUpdates = automaticallyDownloadsUpdates
            }
        }
    }

    @Published public private(set) var lastUpdateCheckDate: Date?

    /// Installed app version string formatted as `"0.6.0 (21)"`.
    public let currentVersionDescription: String

    private var controller: SPUStandardUpdaterController?
    private let injectedBackend: (any UpdateBackend)?
    private var immediateInstall: (() -> Void)?
    private var cancellables: Set<AnyCancellable> = []
    private var launchCheckTask: Task<Void, Never>?
    private var hasStarted = false
    private var isSyncingFromUpdater = false
    private let launchCheckDelay: Duration
    private let activateApp: @MainActor () -> Void
    private let log = Log(.updates)

    public init(
        bundle: Bundle = .main,
        backend: (any UpdateBackend)? = nil,
        launchCheckDelay: Duration = .seconds(10),
        activateApp: @escaping @MainActor () -> Void = { NSApp.activate(ignoringOtherApps: true) }
    ) {
        self.injectedBackend = backend
        self.launchCheckDelay = launchCheckDelay
        self.activateApp = activateApp
        self.currentVersionDescription = Self.versionDescription(for: bundle)
        super.init()

        if let backend {
            syncFromBackend(backend)
        }
    }

    /// Explicitly starts Sparkle (or the injected backend) once and schedules
    /// a quiet background check shortly after launch. Never starts live Sparkle
    /// inside an XCTest host.
    public func start() {
        guard !hasStarted else { return }

        if let injectedBackend {
            hasStarted = true
            injectedBackend.start()
            syncFromBackend(injectedBackend)
            scheduleLaunchCheck()
            return
        }

        guard !Self.isRunningTests else {
            log.info("updates: skipping live Sparkle startup under XCTest")
            return
        }

        hasStarted = true
        let standardController = SPUStandardUpdaterController(
            startingUpdater: false,
            updaterDelegate: self,
            userDriverDelegate: self
        )
        self.controller = standardController
        standardController.startUpdater()
        bindSparkleUpdater(standardController.updater)
        scheduleLaunchCheck()
    }

    /// Cancels any pending launch background check task.
    public func stop() {
        launchCheckTask?.cancel()
        launchCheckTask = nil
    }

    /// Brings Myna forward so Sparkle's dialog is never hidden behind other
    /// windows from the `.accessory` menu bar popover, then starts an
    /// interactive update check.
    public func checkForUpdates() {
        activateApp()
        if let injectedBackend {
            injectedBackend.checkForUpdates()
            lastUpdateCheckDate = injectedBackend.lastUpdateCheckDate
            return
        }
        controller?.checkForUpdates(nil)
    }

    /// Installs a staged background update immediately if ready; otherwise
    /// opens Sparkle's update dialog to download/install.
    ///
    /// Note: `immediateInstall` is intentionally NOT cleared on invocation.
    /// Sparkle 2.3+ supports calling it again if app termination is cancelled.
    public func installNow() {
        if let immediateInstall {
            log.info("updates: invoking immediate installation block")
            immediateInstall()
            return
        }
        checkForUpdates()
    }

    /// The underlying Sparkle updater once started (nil under tests or before `start()`).
    public var updater: SPUUpdater? { controller?.updater }

    // MARK: - state transition handlers (also callable from unit tests)

    func handleWillInstallUpdateOnQuit(
        version: String,
        immediateInstallationBlock: @escaping () -> Void
    ) {
        immediateInstall = immediateInstallationBlock
        state = .readyToInstall(version: version)
        refreshLastCheckDate()
        log.info("updates: \(version) staged and ready to install on restart")
    }

    func handleWillShowUpdate(handleShowingUpdate: Bool, version: String) {
        guard !handleShowingUpdate, state == .idle else { return }
        state = .available(version: version)
        refreshLastCheckDate()
        log.info("updates: \(version) available for download")
    }

    func handleWillFinishUpdateSession() {
        if case .available = state {
            state = .idle
        }
        refreshLastCheckDate()
    }

    func refreshLastCheckDate() {
        if let injectedBackend {
            lastUpdateCheckDate = injectedBackend.lastUpdateCheckDate
            canCheckForUpdates = injectedBackend.canCheckForUpdates
        } else if let updater = controller?.updater {
            lastUpdateCheckDate = updater.lastUpdateCheckDate
        }
    }

    // MARK: - private helpers

    private func bindSparkleUpdater(_ updater: SPUUpdater) {
        syncFromSparkle(updater)

        updater.publisher(for: \.canCheckForUpdates)
            .receive(on: DispatchQueue.main)
            .sink { [weak self] value in
                self?.canCheckForUpdates = value
            }
            .store(in: &cancellables)

        updater.publisher(for: \.automaticallyChecksForUpdates)
            .receive(on: DispatchQueue.main)
            .sink { [weak self] value in
                self?.applySynced { self?.automaticallyChecksForUpdates = value }
            }
            .store(in: &cancellables)

        updater.publisher(for: \.automaticallyDownloadsUpdates)
            .receive(on: DispatchQueue.main)
            .sink { [weak self] value in
                self?.applySynced { self?.automaticallyDownloadsUpdates = value }
            }
            .store(in: &cancellables)
    }

    private func syncFromSparkle(_ updater: SPUUpdater) {
        applySynced {
            canCheckForUpdates = updater.canCheckForUpdates
            automaticallyChecksForUpdates = updater.automaticallyChecksForUpdates
            automaticallyDownloadsUpdates = updater.automaticallyDownloadsUpdates
            lastUpdateCheckDate = updater.lastUpdateCheckDate
        }
    }

    private func syncFromBackend(_ backend: any UpdateBackend) {
        applySynced {
            canCheckForUpdates = backend.canCheckForUpdates
            automaticallyChecksForUpdates = backend.automaticallyChecksForUpdates
            automaticallyDownloadsUpdates = backend.automaticallyDownloadsUpdates
            lastUpdateCheckDate = backend.lastUpdateCheckDate
        }
    }

    private func applySynced(_ body: () -> Void) {
        isSyncingFromUpdater = true
        defer { isSyncingFromUpdater = false }
        body()
    }

    private func scheduleLaunchCheck() {
        launchCheckTask?.cancel()
        let delay = launchCheckDelay
        launchCheckTask = Task { @MainActor [weak self] in
            try? await Task.sleep(for: delay)
            guard !Task.isCancelled, let self else { return }
            self.runScheduledLaunchCheck()
        }
    }

    private func runScheduledLaunchCheck() {
        if let injectedBackend {
            guard injectedBackend.automaticallyChecksForUpdates,
                  !injectedBackend.sessionInProgress else { return }
            injectedBackend.checkForUpdatesInBackground()
            refreshLastCheckDate()
            return
        }
        guard let updater = controller?.updater,
              updater.automaticallyChecksForUpdates,
              !updater.sessionInProgress else { return }
        updater.checkForUpdatesInBackground()
    }

    private static var isRunningTests: Bool {
        ProcessInfo.processInfo.environment["XCTestConfigurationFilePath"] != nil
    }

    public static func versionDescription(for bundle: Bundle = .main) -> String {
        let short =
            bundle.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String
            ?? "0.0.0"
        if let build = bundle.object(forInfoDictionaryKey: "CFBundleVersion") as? String,
           !build.isEmpty {
            return "\(short) (\(build))"
        }
        return short
    }
}

// MARK: - SPUUpdaterDelegate

extension UpdateController: SPUUpdaterDelegate {
    public func updater(
        _ updater: SPUUpdater,
        willInstallUpdateOnQuit item: SUAppcastItem,
        immediateInstallationBlock immediateInstallHandler: @escaping () -> Void
    ) -> Bool {
        handleWillInstallUpdateOnQuit(
            version: item.displayVersionString,
            immediateInstallationBlock: immediateInstallHandler
        )
        return true
    }

    public func updater(
        _ updater: SPUUpdater,
        didFinishUpdateCycleFor updateCheck: SPUUpdateCheck,
        error: (any Error)?
    ) {
        refreshLastCheckDate()
    }
}

// MARK: - SPUStandardUserDriverDelegate

extension UpdateController: @preconcurrency SPUStandardUserDriverDelegate {
    public var supportsGentleScheduledUpdateReminders: Bool { true }

    public func standardUserDriverShouldHandleShowingScheduledUpdate(
        _ update: SUAppcastItem,
        andInImmediateFocus immediateFocus: Bool
    ) -> Bool {
        false
    }

    public func standardUserDriverWillHandleShowingUpdate(
        _ handleShowingUpdate: Bool,
        forUpdate update: SUAppcastItem,
        state: SPUUserUpdateState
    ) {
        handleWillShowUpdate(
            handleShowingUpdate: handleShowingUpdate,
            version: update.displayVersionString
        )
    }

    public func standardUserDriverWillFinishUpdateSession() {
        handleWillFinishUpdateSession()
    }
}

/// SwiftUI menu item that triggers an update install or check depending on
/// current state.
public struct CheckForUpdatesMenuItem: View {
    @ObservedObject private var controller: UpdateController

    public init(_ controller: UpdateController) {
        self.controller = controller
    }

    public var body: some View {
        Button(UpdateCopy.actionTitle(for: controller.state)) {
            if controller.state.needsAttention {
                controller.installNow()
            } else {
                controller.checkForUpdates()
            }
        }
        .disabled(!controller.state.needsAttention && !controller.canCheckForUpdates)
    }
}
