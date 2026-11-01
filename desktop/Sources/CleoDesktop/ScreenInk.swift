import AppKit
import QuartzCore

@MainActor
final class ScreenInk {
    private var window: NSWindow?
    private let stroke = CAShapeLayer()

    func circle(_ target: CGRect, on screen: NSScreen) {
        mark([target], style: "circle", on: screen)
    }

    func mark(_ targets: [CGRect], style: String, on screen: NSScreen) {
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
        let path = CGMutablePath()
        for target in targets {
            let local = target.offsetBy(dx: -screen.frame.minX, dy: -screen.frame.minY)
            if style == "underline" {
                path.move(to: CGPoint(x: local.minX, y: local.minY - 3))
                path.addLine(to: CGPoint(x: local.maxX, y: local.minY - 3))
            } else {
                let outline = local.insetBy(dx: -5, dy: -3)
                path.addRoundedRect(in: outline, cornerWidth: min(14, outline.height / 2),
                                    cornerHeight: min(14, outline.height / 2))
            }
        }
        stroke.path = path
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
