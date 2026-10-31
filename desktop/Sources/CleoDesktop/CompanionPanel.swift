// Adapted from Glide's MenuBarPanelManager.swift and GlideDynamicIslandManager.swift.
// Copyright (c) 2026 Shujan Shaikh. MIT; see desktop/ThirdParty/Glide-LICENSE.
import AppKit
import SwiftUI
import CleoSource
import OSLog

private final class CompanionWindow: NSPanel {
    override var canBecomeKey: Bool { true }
    override var canBecomeMain: Bool { false }
}

@MainActor
final class CompanionPanel: NSObject {
    private var statusItem: NSStatusItem?
    private let window: NSPanel
    private let selection: SourceSelection

    init(selection: SourceSelection) {
        self.selection = selection
        window = CompanionWindow(contentRect: NSRect(x: 0, y: 0, width: 620, height: 670),
                                 styleMask: [.titled, .closable, .resizable], backing: .buffered, defer: false)
        super.init()
        window.title = "Cleo · Document source"
        window.isFloatingPanel = true
        window.level = .floating
        window.collectionBehavior = [.fullScreenAuxiliary, .canJoinAllSpaces]
        window.isReleasedWhenClosed = false
        window.hidesOnDeactivate = false
        window.minSize = NSSize(width: 520, height: 480)
        window.contentView = NSHostingView(rootView: SourcePanelView(selection: selection))
        window.center()
        statusItem = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
        statusItem?.button?.title = "Cleo"
        let menu = NSMenu()
        let show = menu.addItem(withTitle: "Show Cleo", action: #selector(showPanel), keyEquivalent: "")
        show.target = self
        menu.addItem(.separator())
        menu.addItem(withTitle: "Quit Cleo", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
        statusItem?.menu = menu
    }

    @objc func showPanel() {
        // Accessory apps can receive a hotkey while hidden or inactive. Order the
        // panel explicitly, including when its last window was closed/minimized.
        NSApp.unhide(nil)
        if window.isMiniaturized { window.deminiaturize(nil) }
        NSApp.activate(ignoringOtherApps: true)
        window.makeKeyAndOrderFront(nil)
        window.orderFrontRegardless()
        Logger(subsystem: "dev.vdfrz.cleo.source-preview", category: "panel")
            .info("Panel requested: visible=\(self.window.isVisible), key=\(self.window.isKeyWindow), active=\(NSApp.isActive)")
        Task { await selection.recheck() }
    }
}
