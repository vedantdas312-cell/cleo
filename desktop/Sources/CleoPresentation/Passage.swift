import Foundation

public struct PassageLine: Equatable, Sendable {
    public let text: String
    public let bounds: CGRect
    public init(text: String, bounds: CGRect) { self.text = text; self.bounds = bounds }
}

public enum PassageGeometry {
    /// Pick only nearby text, never a distant line across blank document space.
    public static func line(near point: CGPoint, in lines: [PassageLine]) -> Int? {
        let candidates = lines.indices.filter { lines[$0].bounds.insetBy(dx: -10, dy: -8).contains(point) }
        return candidates.min { abs(lines[$0].bounds.midY - point.y) < abs(lines[$1].bounds.midY - point.y) }
    }

    // Vision normalized coordinates and AppKit screen coordinates both start at bottom left.
    public static func screenRect(_ normalized: CGRect, in region: CGRect) -> CGRect? {
        guard valid(region), valid(normalized), normalized.minX >= 0, normalized.minY >= 0,
              normalized.maxX <= 1.001, normalized.maxY <= 1.001 else { return nil }
        return CGRect(x: region.minX + normalized.minX * region.width,
                      y: region.minY + normalized.minY * region.height,
                      width: normalized.width * region.width, height: normalized.height * region.height)
    }

    public static func captureRect(_ region: CGRect, display: CGRect) -> CGRect? {
        guard valid(region), display.contains(region), region.width >= 12, region.height >= 12 else { return nil }
        // ScreenCaptureKit uses top-left display-relative points, not Retina pixels.
        return CGRect(x: region.minX - display.minX, y: display.maxY - region.maxY,
                      width: region.width, height: region.height)
    }

    public static func valid(_ rect: CGRect) -> Bool {
        [rect.origin.x, rect.origin.y, rect.width, rect.height].allSatisfy(\.isFinite)
            && rect.width > 0 && rect.height > 0
    }
}

@MainActor
public final class PassageSession {
    public private(set) var generation = UUID()
    public private(set) var lines: [PassageLine] = []
    public init() {}

    @discardableResult public func invalidate() -> UUID {
        generation = UUID()
        lines = []
        return generation
    }

    @discardableResult public func accept(_ result: [PassageLine], generation: UUID) -> Bool {
        guard generation == self.generation, !result.isEmpty, result.count <= 80,
              result.allSatisfy({ !$0.text.isEmpty && $0.text.count <= 4000 && PassageGeometry.valid($0.bounds) }) else { return false }
        lines = result
        return true
    }
}
