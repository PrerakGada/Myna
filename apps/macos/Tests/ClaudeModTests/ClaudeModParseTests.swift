// ClaudeModParseTests.swift — reading what the `claude` CLI reports about
// the Myna Play mod. Fixtures are trimmed copies of Claude Code 2.1.299's
// own output.
import XCTest

@testable import Myna

final class ClaudeModParseTests: XCTestCase {

    func testVersionTakesTheNumberOnly() {
        XCTAssertEqual(ClaudeModParse.version("2.1.299 (Claude Code)\n"), "2.1.299")
        XCTAssertNil(ClaudeModParse.version("command not found"))
    }

    func testModSupportNeedsBothTestAndConfigure() {
        let current = """
            Commands:
              configure [options] <plugin>         Show a plugin's options
              install|i [options] <plugin>         Install a plugin
              test [dir]                           Run a mod's tests
            """
        XCTAssertTrue(ClaudeModParse.supportsMods(pluginHelp: current))
        let old = """
            Commands:
              install|i [options] <plugin>         Install a plugin
              uninstall|remove [options] <plugin>  Uninstall an installed plugin
            """
        XCTAssertFalse(ClaudeModParse.supportsMods(pluginHelp: old))
    }

    func testInstallPrefersMynasOwnCopy() throws {
        let list = """
            [
              {"id": "heron@prerak-mods", "version": "0.1.0", "enabled": true},
              {"id": "myna-play@prerak-mods", "version": "0.2.0", "enabled": false,
               "readFromFolder": "/Users/a/.claude/mods/myna-play", "folderVersion": "0.2.0"},
              {"id": "myna-play@myna", "version": "0.3.0", "enabled": true,
               "readFromFolder": "/Users/a/Library/Application Support/Myna/claude-mod/myna-play",
               "folderVersion": "0.3.0"}
            ]
            """
        let install = try XCTUnwrap(ClaudeModParse.install(fromPluginList: list))
        XCTAssertEqual(install.id, "myna-play@myna")
        XCTAssertEqual(install.version, "0.3.0")
        XCTAssertTrue(install.enabled)
        let stable = URL(fileURLWithPath: "/Users/a/Library/Application Support/Myna/claude-mod")
        XCTAssertTrue(install.isManaged(stableFolder: stable))
    }

    func testAHandMadeInstallIsReportedButNotManaged() throws {
        let list = """
            [{"id": "myna-play@prerak-mods", "version": "0.2.0", "enabled": true,
              "readFromFolder": "/Users/a/.claude/mods/myna-play", "folderVersion": "0.3.0",
              "errors": ["Path escapes plugin directory"]}]
            """
        let install = try XCTUnwrap(ClaudeModParse.install(fromPluginList: list))
        XCTAssertEqual(install.id, "myna-play@prerak-mods")
        XCTAssertEqual(install.version, "0.3.0", "the folder's version is the one that runs")
        XCTAssertEqual(install.errors, ["Path escapes plugin directory"])
        XCTAssertFalse(install.isManaged(stableFolder: URL(fileURLWithPath: "/Users/a/Library/Application Support/Myna/claude-mod")))
    }

    func testNothingInstalled() {
        XCTAssertNil(ClaudeModParse.install(fromPluginList: #"[{"id": "heron@prerak-mods"}]"#))
        XCTAssertNil(ClaudeModParse.install(fromPluginList: "not json"))
    }

    func testOptionsComeBackAsStrings() {
        let configure = """
            {"pluginId": "myna-play@myna",
             "inputs": {"model": "claude-sonnet-5-5", "nameSessions": "true", "costLine": "usd+inr"}}
            """
        XCTAssertEqual(
            ClaudeModParse.options(fromConfigure: configure),
            ClaudeModOptions(model: ClaudeMod.sonnet, nameSessions: true, costLine: "usd+inr"))
    }

    func testUnknownOrMissingOptionsFallBackToTheDefaults() {
        let configure = #"{"inputs": {"model": "claude-opus-9", "costLine": "eur"}}"#
        XCTAssertEqual(ClaudeModParse.options(fromConfigure: configure), ClaudeModOptions())
        XCTAssertEqual(ClaudeModOptions(), ClaudeModOptions(model: ClaudeMod.haiku, nameSessions: false, costLine: "off"))
    }

    func testOptionValuesAreWhatConfigureTakes() {
        let values = ClaudeModOptions(model: ClaudeMod.sonnet, nameSessions: true, costLine: "usd").values
        XCTAssertEqual(values, ["model": "claude-sonnet-5-5", "nameSessions": "true", "costLine": "usd"])
    }

    func testMarketplacePath() {
        let listed = """
            [{"name": "prerak-mods", "source": "directory", "path": "/Users/a/.claude/mods"},
             {"name": "myna", "source": "directory", "path": "/Users/a/Library/Application Support/Myna/claude-mod"}]
            """
        XCTAssertEqual(
            ClaudeModParse.marketplacePath(named: "myna", in: listed),
            "/Users/a/Library/Application Support/Myna/claude-mod")
        XCTAssertNil(ClaudeModParse.marketplacePath(named: "other", in: listed))
    }
}
