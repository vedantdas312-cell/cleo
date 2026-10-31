import AppKit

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
    private var statusItem: NSStatusItem?
    private var hotkey: SummonHotkey?
    private var companion: ScreenCompanion?

    func applicationDidFinishLaunching(_ notification: Notification) {
        let mainMenu = NSMenu(), applicationItem = NSMenuItem(), applicationMenu = NSMenu()
        let talk = applicationMenu.addItem(withTitle: "Talk to Cleo", action: #selector(showCleo), keyEquivalent: "")
        talk.target = self
        applicationMenu.addItem(withTitle: "Quit Cleo", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
        applicationItem.submenu = applicationMenu
        mainMenu.addItem(applicationItem)
        NSApp.mainMenu = mainMenu
        let statusItem = NSStatusBar.system.statusItem(withLength: NSStatusItem.squareLength)
        statusItem.button?.image = NSImage(systemSymbolName: "sparkle", accessibilityDescription: "Cleo")
        let menu = NSMenu()
        let show = menu.addItem(withTitle: "Show Cleo  ⌃C", action: #selector(showCleo), keyEquivalent: "")
        show.target = self
        menu.addItem(.separator())
        menu.addItem(withTitle: "Quit Cleo", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
        statusItem.menu = menu
        self.statusItem = statusItem
        let companion = ScreenCompanion()
        self.companion = companion
        hotkey = SummonHotkey { [weak companion] in companion?.converse() }
        if hotkey?.start() != true {
            let alert = NSAlert()
            alert.messageText = "Control-C is unavailable"
            alert.informativeText = "Use Show Cleo in the menu bar. Another app may already use this shortcut."
            alert.runModal()
        }
        companion.show()
    }

    @objc private func showCleo() { companion?.converse() }

    func applicationWillTerminate(_ notification: Notification) { hotkey?.stop(); companion?.shutdown() }

    // Closing the panel must leave the menu-bar app and its hotkey available.
    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { false }

    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
        companion?.show()
        return true
    }
}
