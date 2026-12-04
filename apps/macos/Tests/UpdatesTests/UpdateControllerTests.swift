// UpdateControllerTests.swift — verifies Sparkle beta Info.plist keys,
// UpdateState, UpdateCopy, UpdateController state transitions/actions, and
// badged menu-bar icon rendering without starting live Sparkle.
import AppKit
import XCTest

@testable import Myna

@MainActor
private final class FakeUpdateBackend: UpdateBackend {
    var canCheckForUpdates: Bool = true
    var automaticallyChecksForUpdates: Bool = true
    var automaticallyDownloadsUpdates: Bool = true
    var lastUpdateCheckDate: Date?
    var sessionInProgress: Bool = false

    private(set) var startCount = 0
    private(set) var checkCount = 0
    private(set) var backgroundCheckCount = 0
    var onCheck: (() -> Void)?

    func start() {
        startCount += 1
    }

    func checkForUpdates() {
        checkCount += 1
        onCheck?()
    }

    func checkForUpdatesInBackground() {
        backgroundCheckCount += 1
    }
}

@MainActor
final class UpdateControllerTests: XCTestCase {

    // MARK: - UpdateState

    func test_update_state_properties() {
        let idle = UpdateState.idle
        XCTAssertFalse(idle.needsAttention)
        XCTAssertNil(idle.version)
        XCTAssertFalse(idle.isReadyToInstall)

        let available = UpdateState.available(version: "0.7.0")
        XCTAssertTrue(available.needsAttention)
        XCTAssertEqual(available.version, "0.7.0")
        XCTAssertFalse(available.isReadyToInstall)

        let ready = UpdateState.readyToInstall(version: "0.7.0")
        XCTAssertTrue(ready.needsAttention)
        XCTAssertEqual(ready.version, "0.7.0")
        XCTAssertTrue(ready.isReadyToInstall)
    }

    // MARK: - UpdateCopy

    func test_update_copy_for_all_states() {
        XCTAssertEqual(UpdateCopy.bannerTitle(for: .idle), "")
        XCTAssertEqual(UpdateCopy.bannerMessage(for: .idle), "")
        XCTAssertEqual(UpdateCopy.actionTitle(for: .idle), "Check for Updates")
        XCTAssertEqual(UpdateCopy.compactActionTitle(for: .idle), "Updates")
        XCTAssertNil(UpdateCopy.tooltipSuffix(for: .idle))
        XCTAssertEqual(UpdateCopy.menuBarTooltip(for: .idle), "Myna")

        let available = UpdateState.available(version: "0.7.0")
        XCTAssertEqual(UpdateCopy.bannerTitle(for: available), "Myna 0.7.0 Available")
        XCTAssertFalse(UpdateCopy.bannerMessage(for: available).isEmpty)
        XCTAssertEqual(UpdateCopy.actionTitle(for: available), "Update Now")
        XCTAssertEqual(UpdateCopy.compactActionTitle(for: available), "Update")
        XCTAssertEqual(UpdateCopy.tooltipSuffix(for: available), "Update 0.7.0 available")
        XCTAssertEqual(UpdateCopy.menuBarTooltip(for: available), "Myna — Update 0.7.0 available")

        let ready = UpdateState.readyToInstall(version: "0.7.1")
        XCTAssertEqual(UpdateCopy.bannerTitle(for: ready), "Myna 0.7.1 is ready")
        XCTAssertFalse(UpdateCopy.bannerMessage(for: ready).isEmpty)
        XCTAssertEqual(UpdateCopy.actionTitle(for: ready), "Restart to Update")
        XCTAssertEqual(UpdateCopy.compactActionTitle(for: ready), "Restart")
        XCTAssertEqual(UpdateCopy.tooltipSuffix(for: ready), "Update 0.7.1 ready to install")
        XCTAssertEqual(UpdateCopy.menuBarTooltip(for: ready), "Myna — Update 0.7.1 ready to install")
    }

    func test_last_check_text_formatting() {
        let now = Date(timeIntervalSince1970: 1_750_000_000)
        XCTAssertEqual(UpdateCopy.lastCheckText(for: nil, now: now), "Never checked")
        XCTAssertEqual(
            UpdateCopy.lastCheckText(for: now.addingTimeInterval(-15), now: now),
            "Just now"
        )
        let twoHoursAgo = UpdateCopy.lastCheckText(for: now.addingTimeInterval(-7_200), now: now)
        XCTAssertFalse(twoHoursAgo.isEmpty)
        XCTAssertNotEqual(twoHoursAgo, "Never checked")
        XCTAssertNotEqual(twoHoursAgo, "Just now")
    }

    // MARK: - Info.plist Sparkle beta configuration

    func test_info_plist_preserves_eddsa_key_and_sets_beta_sparkle_keys() throws {
        let info = try XCTUnwrap(Bundle.main.infoDictionary)

        XCTAssertEqual(
            info["SUPublicEDKey"] as? String,
            "lEoEYOBRVnzZC9bysaAYSRpEuXSDmd/FagSmzv2ozHg=",
            "SUPublicEDKey must NEVER be rotated — existing installs verify against this exact key"
        )
        XCTAssertEqual(
            info["SUFeedURL"] as? String,
            "https://github.com/PrerakGada/myna/releases/download/appcast/appcast.xml"
        )
        XCTAssertEqual(info["SUEnableAutomaticChecks"] as? Bool, true)
        XCTAssertEqual(info["SUEnableInstallerLauncherService"] as? Bool, true)
        XCTAssertEqual(info["SUAutomaticallyUpdate"] as? Bool, true)
        XCTAssertEqual(info["SUAllowsAutomaticUpdates"] as? Bool, true)
        XCTAssertEqual(info["SUScheduledCheckInterval"] as? Int, 3600)
        XCTAssertEqual(info["SUVerifyUpdateBeforeExtraction"] as? Bool, true)
        XCTAssertEqual(info["SUEnableSystemProfiling"] as? Bool, false)
    }

    // MARK: - UpdateController lifecycle & transitions

    func test_start_is_idempotent_and_syncs_backend_state() {
        let backend = FakeUpdateBackend()
        let checkedAt = Date(timeIntervalSince1970: 1_750_000_000)
        backend.canCheckForUpdates = true
        backend.automaticallyChecksForUpdates = true
        backend.automaticallyDownloadsUpdates = false
        backend.lastUpdateCheckDate = checkedAt

        let controller = UpdateController(
            backend: backend,
            launchCheckDelay: .seconds(60),
            activateApp: {}
        )
        XCTAssertEqual(backend.startCount, 0)
        XCTAssertEqual(controller.state, .idle)

        controller.start()
        controller.start()
        defer { controller.stop() }

        XCTAssertEqual(backend.startCount, 1)
        XCTAssertTrue(controller.canCheckForUpdates)
        XCTAssertTrue(controller.automaticallyChecksForUpdates)
        XCTAssertFalse(controller.automaticallyDownloadsUpdates)
        XCTAssertEqual(controller.lastUpdateCheckDate, checkedAt)
    }

    func test_live_start_is_gated_under_xctest() {
        let controller = UpdateController(activateApp: {})
        controller.start()
        defer { controller.stop() }
        XCTAssertNil(controller.updater, "Live Sparkle must never start under XCTest")
    }

    func test_check_for_updates_activates_app_before_opening_sparkle() {
        let backend = FakeUpdateBackend()
        var events: [String] = []
        backend.onCheck = { events.append("check") }

        let controller = UpdateController(
            backend: backend,
            launchCheckDelay: .seconds(60),
            activateApp: { events.append("activate") }
        )

        controller.checkForUpdates()
        XCTAssertEqual(events, ["activate", "check"])
        XCTAssertEqual(backend.checkCount, 1)
    }

    func test_gentle_reminder_and_session_finish_transitions() {
        let backend = FakeUpdateBackend()
        let controller = UpdateController(
            backend: backend,
            launchCheckDelay: .seconds(60),
            activateApp: {}
        )

        // When Sparkle itself handles showing the update, state remains idle.
        controller.handleWillShowUpdate(handleShowingUpdate: true, version: "0.7.0")
        XCTAssertEqual(controller.state, .idle)

        // When delegated to our gentle UI, state transitions to .available.
        controller.handleWillShowUpdate(handleShowingUpdate: false, version: "0.7.0")
        XCTAssertEqual(controller.state, .available(version: "0.7.0"))

        // Ending the session clears .available back to .idle.
        controller.handleWillFinishUpdateSession()
        XCTAssertEqual(controller.state, .idle)
    }

    func test_ready_to_install_retains_block_and_survives_session_finish() {
        let backend = FakeUpdateBackend()
        let controller = UpdateController(
            backend: backend,
            launchCheckDelay: .seconds(60),
            activateApp: {}
        )

        var installInvocations = 0
        controller.handleWillInstallUpdateOnQuit(version: "0.7.0") {
            installInvocations += 1
        }
        XCTAssertEqual(controller.state, .readyToInstall(version: "0.7.0"))

        // Gentle reminder must not downgrade .readyToInstall to .available.
        controller.handleWillShowUpdate(handleShowingUpdate: false, version: "0.7.0")
        XCTAssertEqual(controller.state, .readyToInstall(version: "0.7.0"))

        // Session finish must keep .readyToInstall intact.
        controller.handleWillFinishUpdateSession()
        XCTAssertEqual(controller.state, .readyToInstall(version: "0.7.0"))

        // Invoking installNow() retains the block in case quit is cancelled.
        controller.installNow()
        controller.installNow()
        XCTAssertEqual(installInvocations, 2)
        XCTAssertEqual(backend.checkCount, 0)
    }

    func test_install_now_falls_back_to_check_for_updates_when_available() {
        let backend = FakeUpdateBackend()
        var activated = false
        let controller = UpdateController(
            backend: backend,
            launchCheckDelay: .seconds(60),
            activateApp: { activated = true }
        )

        controller.handleWillShowUpdate(handleShowingUpdate: false, version: "0.7.0")
        controller.installNow()

        XCTAssertTrue(activated)
        XCTAssertEqual(backend.checkCount, 1)
    }

    func test_preference_toggles_propagate_to_backend() {
        let backend = FakeUpdateBackend()
        let controller = UpdateController(
            backend: backend,
            launchCheckDelay: .seconds(60),
            activateApp: {}
        )

        controller.automaticallyChecksForUpdates = false
        XCTAssertFalse(backend.automaticallyChecksForUpdates)

        controller.automaticallyDownloadsUpdates = false
        XCTAssertFalse(backend.automaticallyDownloadsUpdates)

        controller.automaticallyChecksForUpdates = true
        controller.automaticallyDownloadsUpdates = true
        XCTAssertTrue(backend.automaticallyChecksForUpdates)
        XCTAssertTrue(backend.automaticallyDownloadsUpdates)
    }

    func test_launch_background_check_runs_when_enabled_and_idle() async throws {
        let backend = FakeUpdateBackend()
        backend.automaticallyChecksForUpdates = true
        backend.sessionInProgress = false

        let controller = UpdateController(
            backend: backend,
            launchCheckDelay: .milliseconds(25),
            activateApp: {}
        )
        controller.start()
        defer { controller.stop() }

        try await Task.sleep(for: .milliseconds(80))
        XCTAssertEqual(backend.backgroundCheckCount, 1)
    }

    func test_launch_background_check_skips_when_disabled_or_busy() async throws {
        let disabledBackend = FakeUpdateBackend()
        disabledBackend.automaticallyChecksForUpdates = false
        let disabledController = UpdateController(
            backend: disabledBackend,
            launchCheckDelay: .milliseconds(20),
            activateApp: {}
        )
        disabledController.start()
        defer { disabledController.stop() }

        let busyBackend = FakeUpdateBackend()
        busyBackend.automaticallyChecksForUpdates = true
        busyBackend.sessionInProgress = true
        let busyController = UpdateController(
            backend: busyBackend,
            launchCheckDelay: .milliseconds(20),
            activateApp: {}
        )
        busyController.start()
        defer { busyController.stop() }

        try await Task.sleep(for: .milliseconds(80))
        XCTAssertEqual(disabledBackend.backgroundCheckCount, 0)
        XCTAssertEqual(busyBackend.backgroundCheckCount, 0)
    }

    // MARK: - Menu-bar badged icon

    func test_badged_menu_bar_image_renders_for_every_icon_state() {
        for state in [IconState.idle, .speaking, .thinking, .paused, .error] {
            let image = BirdIcon.badgedMenuBarImage(for: state)
            XCTAssertFalse(image.isTemplate, "Badged icon must preserve accent dot color")
            XCTAssertEqual(image.size, NSSize(width: 20, height: 18))
            XCTAssertNotNil(image.cgImage(forProposedRect: nil, context: nil, hints: nil))
        }
    }
}
