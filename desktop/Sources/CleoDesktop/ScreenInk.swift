import AppKit
import QuartzCore

@MainActor
final class ScreenInk {
    private var window: NSWindow?
    private let stroke = CAShapeLayer()

    func circle(_ target: CGRect, on screen: NSScreen) {
        clear()
        let panel = BotWindow(contentRect: screen.frame, styleMask: [.borderless, .nonactivatingPanel],
                              backing: .buffered, defer: false)
        panel.isOpaque = false
        panel.backgroundColor = .clear
        panel.hasShadow = false
        panel.ignoresMouseEvents = true
        panel.level = .floating
        panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary]
        panel.hidesOnDeactivate = false
        panel.isReleasedWhenClosed = false
        let view = NSView(frame: CGRect(origin: .zero, size: screen.frame.size))
        view.wantsLayer = true
        let local = target.offsetBy(dx: -screen.frame.minX, dy: -screen.frame.minY).insetBy(dx: -7, dy: -5)
        stroke.path = CGPath(roundedRect: local, cornerWidth: min(18, local.height / 2),
                             cornerHeight: min(18, local.height / 2), transform: nil)
        stroke.strokeColor = NSColor.systemMint.cgColor
        stroke.fillColor = NSColor.clear.cgColor
        stroke.lineWidth = 2.5
        stroke.lineCap = .round
        stroke.shadowColor = NSColor.white.cgColor
        stroke.shadowOpacity = 0.9
        stroke.shadowRadius = 1
        stroke.shadowOffset = .zero
        view.layer?.addSublayer(stroke)
        panel.contentView = view
        window = panel
        panel.orderFrontRegardless()
        if !NSWorkspace.shared.accessibilityDisplayShouldReduceMotion {
            let reveal = CABasicAnimation(keyPath: "strokeEnd")
            reveal.fromValue = 0
            reveal.toValue = 1
            reveal.duration = 0.45
            reveal.timingFunction = CAMediaTimingFunction(name: .easeInEaseOut)
            stroke.add(reveal, forKey: "reveal")
        }
    }

    func clear() {
        stroke.removeAllAnimations()
        stroke.removeFromSuperlayer()
        window?.orderOut(nil)
        window = nil
    }
}
