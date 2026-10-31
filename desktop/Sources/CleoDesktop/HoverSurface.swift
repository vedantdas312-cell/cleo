import AppKit
import CleoPresentation

struct HoverSurface {
    let id: CGWindowID
    let bounds: CGRect
    let region: CGRect
    let screen: NSScreen

    @MainActor static func under(_ point: CGPoint) -> HoverSurface? {
        guard let screen = NSScreen.screens.first(where: { $0.frame.contains(point) }),
              let primary = NSScreen.screens.first,
              let windows = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] else { return nil }
        for window in windows {
            guard (window[kCGWindowOwnerPID as String] as? Int32) != ProcessInfo.processInfo.processIdentifier,
                  (window[kCGWindowAlpha as String] as? Double ?? 0) > 0,
                  let dictionary = window[kCGWindowBounds as String] as? [String: Any],
                  let quartz = CGRect(dictionaryRepresentation: dictionary as CFDictionary) else { continue }
            let bounds = CGRect(x: quartz.minX, y: primary.frame.maxY - quartz.maxY, width: quartz.width, height: quartz.height)
            guard bounds.contains(point) else { continue }
            // A menu or popover over the document is not a text surface.
            guard (window[kCGWindowLayer as String] as? Int) == 0,
                  let id = window[kCGWindowNumber as String] as? UInt32 else { return nil }
            let region = CGRect(x: point.x - 380, y: point.y - 150, width: 760, height: 300)
                .intersection(bounds).intersection(screen.frame)
            guard region.width >= 12, region.height >= 12 else { return nil }
            return HoverSurface(id: id, bounds: bounds, region: region, screen: screen)
        }
        return nil
    }
}
