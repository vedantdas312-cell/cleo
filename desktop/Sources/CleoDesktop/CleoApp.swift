import AppKit
import CleoSource

@main
enum CleoApp {
    static func main() {
        let application = NSApplication.shared
        let delegate = AppDelegate()
        application.delegate = delegate
        application.setActivationPolicy(.accessory)
        withExtendedLifetime(delegate) { application.run() }
    }
}

@MainActor
final class AppDelegate: NSObject, NSApplicationDelegate {
    private var panel: CompanionPanel?
    private var hotkey: SummonHotkey?

    func applicationDidFinishLaunching(_ notification: Notification) {
        guard let node = Bundle.main.object(forInfoDictionaryKey: "CleoNodeExecutable") as? String,
              let resources = Bundle.main.resourceURL else {
            let alert = NSAlert()
            alert.messageText = "Build Cleo's development app first"
            alert.informativeText = "Run npm run desktop:build with Node.js 24 or later, then open output/Cleo.app."
            alert.runModal()
            NSApp.terminate(nil)
            return
        }
        let inspector = SourceInspector(nodeURL: URL(fileURLWithPath: node),
                                        scriptURL: resources.appendingPathComponent("reader/scripts/desktop-source.ts"))
        let menu = NSMenu(), applicationItem = NSMenuItem(), applicationMenu = NSMenu()
        applicationMenu.addItem(withTitle: "Quit Cleo", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
        applicationItem.submenu = applicationMenu
        menu.addItem(applicationItem)
        NSApp.mainMenu = menu
        let selection = SourceSelection(read: inspector.inspect)
        let panel = CompanionPanel(selection: selection)
        self.panel = panel
        hotkey = SummonHotkey { [weak panel] in panel?.showPanel() }
        if hotkey?.start() != true {
            let alert = NSAlert()
            alert.messageText = "Control-C is unavailable"
            alert.informativeText = "Use Show Cleo in the menu bar. Another app may already use this shortcut."
            alert.runModal()
        }
        panel.showPanel()
    }

    func applicationWillTerminate(_ notification: Notification) { hotkey?.stop() }

    // Closing the panel must leave the menu-bar app and its hotkey available.
    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { false }

    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
        panel?.showPanel()
        return true
    }
}
