// AppDelegate.swift — owns the long-lived singletons and ferries
// open-URL events into the URLSchemeHandler.
//
// Construction order:
//   1. SettingsStore + SettingsViewModel (defaults loaded)
//   2. DaemonClient (talking to the URL the user configured)
//   3. AudioPlayer (the on-process playback graph)
//   4. SelectionService + ChromeService (input)
//   5. AppDispatcher (the URLScheme + hotkey target)
//   6. URLSchemeHandler (wraps dispatcher)
//   7. HotkeyManager (wires the five global shortcuts to dispatcher)
//   8. UpdateController (Sparkle)
//   9. MenuBarController (begins /v2/status polling)
//  10. MynaServicesProvider ("Read with Myna" in the Services menu), last,
//      because a service request can arrive the moment it is registered
import AppKit
import ApplicationServices
import Combine
import Foundation

@MainActor
final class AppDelegate: NSObject, NSApplicationDelegate, ObservableObject {
    // Lazy-initialised singletons. We can't construct an AudioPlayer or
    // start a daemon poll loop in `init()` because the test host loads
    // the app first and that would (a) grab the global audio session
    // before any test creates its own AudioPlayer and (b) start an
    // endless poll task that adds noise and slows tests. They're
    // wired up in `applicationDidFinishLaunching` instead, skipping
    // the wire-up entirely under XCTest.
    private(set) var settings: SettingsViewModel!
    private(set) var client: DaemonClient!
    private(set) var player: AudioPlayer!
    private(set) var selection: SelectionService!
    private(set) var chrome: ChromeService!
    private(set) var dispatcher: AppDispatcher!
    private(set) var urlHandler: URLSchemeHandler!
    private(set) var hotkeys: HotkeyManager!
    private(set) var updates: UpdateController!
    private(set) var menuController: MenuBarController!
    private(set) var gestures: GestureMonitor!
    /// Durable log of every read — the Dashboard's whole data layer.
    private(set) var history: HistoryStore!
    /// Bridges dispatcher + player lifecycle into history records.
    private(set) var historyRecorder: HistoryRecorder!
    /// Claude Code hands-free: reads replies / says "needs you" while away.
    private var handsFree: AutoReadController?
    private var gestureRouter: GestureRouter!
    private var gestureSettingsObserver: AnyCancellable?
    private var updateStateObserver: AnyCancellable?
    /// Answers the Services menu. NSApp holds it too; kept here so its
    /// lifetime doesn't depend on that.
    private var servicesProvider: MynaServicesProvider?
    /// @Published so the MenuBarExtra view re-renders when bootstrap
    /// completes. Plain stored IUOs don't fire objectWillChange, so the
    /// menu was permanently stuck on the "Myna initialising…" fallback.
    @Published private(set) var didBootstrap = false
    private let log = Log(.app)

    func applicationDidFinishLaunching(_ notification: Notification) {
        NSApp.setActivationPolicy(.accessory)  // belt-and-braces with LSUIElement.

        // Diagnostic stderr lines complement the OSLog so the launch path
        // is visible even when Console.app hasn't ingested the subsystem.
        FileHandle.standardError.write(Data("[Myna] applicationDidFinishLaunching fired\n".utf8))

        // Don't initialise live audio/hotkey/poll machinery when the
        // binary is hosting an XCTest bundle — those side effects would
        // fight with the user's running v1 hammerspoon hotkeys, slow
        // the test launch with daemon-down retries, and contend with
        // the test cases' own AudioPlayer instances on the system
        // audio session.
        if isRunningTests {
            FileHandle.standardError.write(Data("[Myna] isRunningTests=true → skipping bootstrap\n".utf8))
            return
        }

        FileHandle.standardError.write(Data("[Myna] bootstrapping…\n".utf8))
        bootstrap()
        FileHandle.standardError.write(Data("[Myna] bootstrap returned; registering hotkeys\n".utf8))

        // The Accessibility prompt waits for the launch task in bootstrap():
        // a fresh install gets it from the installer's last step or the
        // onboarding slide, not as a system alert stacked on the installer.
        hotkeys.register(handlers: [
            .speakSelectionFull: { [weak self] in self?.dispatcher.speakSelection(mode: .full) },
            .speakSelectionSummary: { [weak self] in self?.dispatcher.speakSelection(mode: .summary) },
            .readChromeArticle: { [weak self] in self?.dispatcher.readChrome() },
            .pauseResume: { [weak self] in self?.dispatcher.togglePause() },
            .stop: { [weak self] in self?.dispatcher.stop() },
            .skipToNext: { [weak self] in self?.dispatcher.skip() },
            .previousSentence: { TranscriptStore.shared.previousSentence() },
            .nextSentence: { TranscriptStore.shared.nextSentence() },
        ])
        menuController.start()
        updates.start()
        registerServices()
        FileHandle.standardError.write(Data("[Myna] launch complete\n".utf8))
        log.info("Myna launched (bundle \(Bundle.main.bundleIdentifier ?? "?"))")
    }

    /// v0.2: trackpad gestures, opt-in. The router is held strong
    /// by the monitor (which holds it strong); we keep our own
    /// reference so the AppDelegate test surface can introspect it.
    private func bootstrapGestures() {
        self.gestureRouter = GestureRouter(
            target: dispatcher,
            soundEnabled: { [weak settings] in settings?.gestureEarconEnabled ?? true }
        )
        self.gestures = GestureMonitor(router: gestureRouter)
        // Observe the settings toggle so the monitor starts/stops in
        // real time when the user flips the switch in Settings.
        gestureSettingsObserver = settings.$trackpadGesturesEnabled
            .sink { [weak self] enabled in
                Task { @MainActor [weak self] in
                    self?.applyGestureToggle(enabled)
                }
            }
        applyGestureToggle(settings.trackpadGesturesEnabled)
    }

    /// Construct all the long-lived singletons. Called only outside
    /// of XCTest contexts.
    private func bootstrap() {
        self.settings = SettingsViewModel()
        let baseURL = settings.fullDaemonBaseURL ?? DaemonClient.defaultBaseURL
        self.client = DaemonClient(baseURL: baseURL)
        RenderClient.shared = RenderClient(baseURL: baseURL)
        self.player = AudioPlayer()
        self.selection = SelectionService()
        self.chrome = ChromeService()
        bootstrapHistory()
        self.dispatcher = AppDispatcher(
            client: client,
            player: player,
            selection: selection,
            chrome: chrome,
            settings: settings,
            history: historyRecorder
        )
        self.urlHandler = URLSchemeHandler(dispatcher: dispatcher) { msg in
            Log(.urlscheme).warn(msg)
        }
        self.hotkeys = HotkeyManager()
        self.updates = UpdateController()
        self.updateStateObserver = updates.$state
            .removeDuplicates()
            .sink { [weak self] state in
                guard let suffix = UpdateCopy.tooltipSuffix(for: state) else { return }
                self?.log.info("updates: \(suffix)")
            }
        // The real feedback sender exists only in an interactive launch; it
        // touches the network only when the user presses Send.
        FeedbackLauncher.shared.sender = FeedbackClient()
        self.menuController = MenuBarController(
            client: client,
            player: player,
            updates: updates,
            settings: settings
        )
        // Late-attach the menu controller into the dispatcher so the
        // recents/now-reading state populates when speakSelection runs.
        self.dispatcher.attach(menuController: self.menuController)
        // …and the reverse edge, so the popover's own actions (read the
        // clipboard, read the front Chrome tab) reach the same pipeline the
        // hotkeys use. Weak on the controller side — the dispatcher outlives
        // it and already holds a weak reference back.
        self.menuController.actions = self.dispatcher
        self.handsFree = AutoReadController(
            player: player, client: client,
            sink: ReadQueueSink(),
            settings: settings)
        self.handsFree?.start(observing: menuController)
        bootstrapDashboard()
        bootstrapGestures()
        // A Myna update may carry a newer Claude Code mod; one Myna installed
        // gets it here (no command runs when nothing changed).
        Task.detached(priority: .utility) { await ClaudeMod.refreshIfStale() }
        self.didBootstrap = true
        // First-run gate (S11):
        //   • Truly fresh install (state.json missing OR last_seen_version
        //     == "0.0.0") → show the cinematic. The cinematic sets
        //     first_run_complete=true + seeds last_seen_version when it
        //     finishes / is skipped.
        //   • Upgrader from v0.1.x (state.json has a real version) → mark
        //     first_run_complete immediately and let the What's New
        //     dialog show as before. No cinematic for upgraders.
        let priorState = WhatsNewStateStore.shared.load()
        let isTrulyFresh = !priorState.firstRunComplete && priorState.lastSeenVersion == "0.0.0"
        // Upgraders are first-run-complete already; mark idempotently up front.
        if !isTrulyFresh {
            WhatsNewLauncher.shared.markFirstRunComplete()
        }
        // Engine-aware launch UX: if the voice isn't installed or running, the
        // cinematic would have no audio and nothing could be read — so the
        // installer comes first (engine, model, Claude hook, then Accessibility).
        // On a fresh install the spoken intro follows the moment setup succeeds;
        // What's New waits for a later launch.
        Task { @MainActor in
            try? await Task.sleep(nanoseconds: 1_200_000_000)
            if await SetupController.engineIsDown(client: self.client) {
                SetupLauncher.shared.present { [weak self] succeeded in
                    guard let self, succeeded, isTrulyFresh else { return }
                    _ = OnboardingLauncher.shared.present(
                        client: self.client,
                        player: self.player,
                        settings: self.settings
                    )
                }
                return
            }
            // A DMG install keeps the daemon it was set up with; bring it up to
            // the version bundled with this (possibly just-updated) app.
            if let health = try? await self.client.health() {
                DaemonService.updateIfStale(runningVersion: health.version)
            }
            if isTrulyFresh {
                // Its Accessibility slide asks for the permission.
                _ = OnboardingLauncher.shared.present(
                    client: self.client,
                    player: self.player,
                    settings: self.settings
                )
            } else {
                // Without Accessibility, CGEvent.post silently no-ops when
                // SelectionService simulates Cmd+C — the hotkey fires, the
                // pasteboard never fills, and nothing plays. macOS doesn't
                // show this prompt on its own, so ask on every launch until
                // it's granted.
                self.promptForAccessibilityIfNeeded()
                _ = WhatsNewLauncher.shared.showIfDue()
            }
        }
    }

    /// Park the Dashboard's dependencies. The window itself is built
    /// lazily, the first time something asks for it (the popover's footer,
    /// its OPTIONS row, or `myna://dashboard`).
    private func bootstrapDashboard() {
        DashboardLauncher.shared.context = DashboardContext(
            client: client,
            player: player,
            settings: settings,
            history: history,
            menuController: menuController,
            updates: updates
        )
        // The transcript follows the player from launch, so a read's text
        // is there whenever the panel is opened (and it can open itself).
        TranscriptPanelController.shared.install(player: player)
    }

    /// Load the reading history and stand up its recorder.
    ///
    /// Retention is applied at launch rather than on a timer: the only
    /// moment the user can change the window is in the Dashboard, and a
    /// once-per-launch sweep is enough to honour "keep 90 days".
    private func bootstrapHistory() {
        self.history = HistoryStore.shared
        let retentionDays = UserDefaults.standard.integer(
            forKey: "dev.myna.app.historyRetentionDays")
        if retentionDays > 0 { history.prune(olderThanDays: retentionDays) }
        self.historyRecorder = HistoryRecorder(store: history, player: player)
    }

    /// Register the Services menu handler and ask macOS to rescan, so
    /// "Read with Myna" shows up without a logout after the first launch.
    /// See ServicesProvider.swift for how the entry reaches the menu.
    private func registerServices() {
        let provider = MynaServicesProvider { [weak self] text, mode in
            self?.dispatcher.speakServiceText(text, mode: mode)
        }
        servicesProvider = provider
        NSApp.servicesProvider = provider
        NSUpdateDynamicServices()
    }

    private func applyGestureToggle(_ enabled: Bool) {
        guard let gestures else { return }
        if enabled {
            gestures.start()
        } else {
            gestures.stop()
        }
    }

    /// True when the host binary is running an XCTest bundle. We use
    /// this to skip side-effectful registration (hotkeys, polling
    /// timers, audio engine creation) that the tests don't want.
    ///
    /// IMPORTANT: only the env-var check is reliable. macOS 15+ auto-loads
    /// `XCTestSupport.framework` into every app's address space for the
    /// in-process testing infrastructure, which makes `NSClassFromString("XCTestCase")`
    /// return non-nil even in normal Finder launches. Including that check
    /// in the OR made the bootstrap permanently skip in shipped builds —
    /// users saw "Myna initialising…" forever.
    private var isRunningTests: Bool {
        ProcessInfo.processInfo.environment["XCTestConfigurationFilePath"] != nil
    }

    /// Show the Accessibility-required system prompt if Myna isn't trusted
    /// yet. `AXIsProcessTrustedWithOptions` with the prompt option set
    /// either:
    ///   - returns true silently (already trusted), or
    ///   - returns false and shows the macOS "Myna would like to control
    ///     your computer" alert that deep-links to System Settings.
    /// After the user grants it, they need to relaunch Myna for the
    /// TCC change to take effect in this process.
    private func promptForAccessibilityIfNeeded() {
        let key = "AXTrustedCheckOptionPrompt" as CFString
        let opts = [key: true] as CFDictionary
        let trusted = AXIsProcessTrustedWithOptions(opts)
        FileHandle.standardError.write(Data("[Myna] AXIsProcessTrusted=\(trusted)\n".utf8))
    }

    func applicationWillTerminate(_ notification: Notification) {
        // bootstrap() is skipped under XCTest, so the IUO singletons are still
        // nil at terminate time and force-unwrapping would crash the test
        // host on bundle unload. Per AUDIT_REPORT.md Lane A 🟡 #4.
        guard didBootstrap else { return }
        menuController.stop()
        updates.stop()
        updateStateObserver?.cancel()
        hotkeys.disableAll()
        gestures?.stop()
        gestureSettingsObserver?.cancel()
        player.stop()
        // Closes any still-open record and writes through the debounce.
        historyRecorder?.flush()
    }

    func application(_ application: NSApplication, open urls: [URL]) {
        // Under XCTest bootstrap is skipped so urlHandler is nil; AppKit may
        // still fire open-URLs at the test host during launch.
        guard didBootstrap else { return }
        urlHandler.handle(urls)
    }
}
