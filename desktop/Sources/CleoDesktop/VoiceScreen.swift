import AppKit
import CleoPresentation

// Native code owns coordinates. The model receives text and opaque IDs only.
@MainActor
final class VoiceScreen {
    private let bot: BotPanel
    private let ink: ScreenInk
    private let notepad: NotepadPanel
    private var id = UUID()
    private var lines: [PassageLine] = []
    private var surface: HoverSurface?
    private var region: CGRect?
    private var anchor: CGPoint?
    private var signature: FrameSignature?
    var isCurrent: (Int) -> Bool = { _ in false }

    init(bot: BotPanel, ink: ScreenInk, notepad: NotepadPanel) {
        self.bot = bot; self.ink = ink; self.notepad = notepad
    }
    func invalidate() { id = UUID(); lines = []; signature = nil; ink.clear(); bot.cancelMotion() }
    func interrupt() { ink.clear(); bot.cancelMotion() }
    func clear() { invalidate(); surface = nil; region = nil; anchor = nil }

    func perform(_ action: String, args: [String: Any], epoch: Int) async -> [String: Any] {
        guard isCurrent(epoch) else { return ["error": "Turn interrupted"] }
        switch action {
        case "refresh_screen": return await read(epoch: epoch)
        case "mark_passage": return await mark(args, epoch: epoch)
        case "show_notepad":
            guard let title = args["title"] as? String, !title.isEmpty, title.count <= 120,
                  let body = args["body"] as? String, !body.isEmpty, body.count <= 4000,
                  let steps = args["steps"] as? [String], steps.count <= 4,
                  steps.allSatisfy({ !$0.isEmpty && $0.count <= 180 }) else { return ["error": "Invalid note"] }
            notepad.state.explanationTitle = title; notepad.state.explanation = body; notepad.state.steps = steps
            notepad.show(on: surface?.screen ?? NSScreen.main, activate: false)
            return ["ok": true, "displayed": true]
        default: return ["error": "Unknown action"]
        }
    }

    private func read(epoch: Int) async -> [String: Any] {
        let mouse = NSEvent.mouseLocation
        let overCleo = bot.frame.contains(mouse) || notepad.frame?.contains(mouse) == true
        // A follow-up over the bot/notepad continues to refer to the prior clause.
        let candidate = overCleo ? surface : HoverSurface.under(mouse)
        guard let candidate else { return ["error": "No visible document under the pointer. Ask the user to hover over the clause."] }
        let point = overCleo ? (anchor ?? mouse) : mouse
        let area = candidate.bounds.intersection(candidate.screen.frame)
        invalidate()
        let token = id
        do {
            let image = try await ScreenPassageCapture.image(region: area, screen: candidate.screen)
            let found = try await Task.detached(priority: .userInitiated) { try TextRecognition.lines(in: image, region: area) }.value
            guard id == token, isCurrent(epoch) else { return ["error": "Screen observation interrupted"] }
            guard !found.isEmpty, found.count <= 80 else { return ["error": "No readable text in this window"] }
            self.lines = found; surface = candidate; region = area; anchor = point
            signature = FrameSignature(image: image)
            notepad.state.lines = found; notepad.state.isCurrent = false
            notepad.state.notice = "Visible text shared with OpenAI for this conversation. OCR may contain errors."
            return ["snapshotID": id.uuidString,
                    "markStyles": ["circle", "underline"],
                    "hoveredLineID": PassageGeometry.line(near: point, in: found).map(String.init) ?? "",
                    "lines": found.enumerated().map { ["id": String($0.offset), "text": String($0.element.text.prefix(1000))] }]
        } catch { return ["error": "Screen access unavailable. Do not claim to see the clause."] }
    }

    private func mark(_ args: [String: Any], epoch: Int) async -> [String: Any] {
        guard let snapshotID = args["snapshotID"] as? String, snapshotID == id.uuidString,
              let ids = args["lineIDs"] as? [String], !ids.isEmpty, ids.count <= 6,
              let surface, let region, let anchor, let signature else { return ["error": "Stale target; refresh_screen first"] }
        let indices = ids.compactMap(Int.init)
        guard indices.count == ids.count, Set(indices).count == indices.count,
              indices.allSatisfy({ lines.indices.contains($0) }) else { return ["error": "Unknown or repeated line ID"] }
        guard let targets = PassageGeometry.markRects(indices.map { lines[$0] }, in: region) else {
            return ["error": "Choose 1-3 nearby lines from one clause. The selection is too large or crosses separate text blocks."]
        }
        let style = args["style"] as? String ?? "circle"
        guard ["circle", "underline"].contains(style) else { return ["error": "Unknown drawing style"] }
        let token = id
        guard let current = HoverSurface.under(anchor), current.id == surface.id, current.bounds == surface.bounds else {
            invalidate(); return ["error": "Window moved or was covered; refresh_screen first"]
        }
        do {
            let image = try await ScreenPassageCapture.image(region: region, screen: surface.screen)
            guard let check = FrameSignature(image: image), !check.differs(from: signature) else {
                invalidate(); return ["error": "Page changed; refresh_screen first"]
            }
            // Re-read target text as a second check; a coarse image signature alone
            // can miss a small scroll or an edit in a large document window.
            let fresh = try await Task.detached { try TextRecognition.lines(in: image, region: region) }.value
            guard id == token, isCurrent(epoch) else { return ["error": "Turn interrupted"] }
            guard indices.allSatisfy({ index in fresh.contains { line in
                line.text == lines[index].text && abs(line.bounds.midX - lines[index].bounds.midX) < 3
                    && abs(line.bounds.midY - lines[index].bounds.midY) < 3
            } }) else { invalidate(); return ["error": "Wording moved; refresh_screen first"] }
            let target = targets.reduce(CGRect.null) { $0.union($1) }
            let above = CGPoint(x: target.minX - 8, y: target.maxY + 10)
            let position = above.y + 60 <= surface.screen.visibleFrame.maxY ? above : CGPoint(x: target.minX - 8, y: target.minY - 70)
            bot.place(near: position, on: surface.screen, animated: true) { [weak self] in
                guard let self, self.id == token, self.isCurrent(epoch) else { return }
                self.ink.mark(targets, style: style, on: surface.screen)
            }
            try await Task.sleep(for: .milliseconds(400))
            guard id == token, isCurrent(epoch) else { return ["error": "Turn interrupted"] }
            return ["ok": true, "markedLineIDs": ids, "style": style]
        } catch { return ["error": "Could not verify screen target"] }
    }
}
