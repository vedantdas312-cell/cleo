import Foundation

public struct HoverWindow {
    public let id: UInt32
    public let bounds: CGRect
    public let layer: Int
    public init(id: UInt32, bounds: CGRect, layer: Int) {
        self.id = id; self.bounds = bounds; self.layer = layer
    }
}

public enum HoverWindowResolver {
    /// WindowServer includes screen-sized cursor overlays in its front-to-back list.
    /// Their high window level must not prevent reaching the document beneath them.
    /// Ordinary menus/popovers still block targeting the document behind them.
    public static func under(_ point: CGPoint, windows: [HoverWindow], overlayLevel: Int) -> HoverWindow? {
        for window in windows where window.bounds.contains(point) {
            if window.layer >= overlayLevel { continue }
            guard window.layer == 0 else { return nil }
            return window
        }
        return nil
    }
}
