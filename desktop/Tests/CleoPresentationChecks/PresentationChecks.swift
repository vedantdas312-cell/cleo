import AppKit
import CleoPresentation

@MainActor
func presentationChecks() async throws {
    // An external display above/left of the primary display exercises non-zero origins.
    let display = CGRect(x: -1440, y: 600, width: 1440, height: 900)
    let region = CGRect(x: -1200, y: 900, width: 600, height: 200)
    precondition(PassageGeometry.captureRect(region, display: display) == CGRect(x: 240, y: 400, width: 600, height: 200))
    precondition(PassageGeometry.screenRect(CGRect(x: 0.1, y: 0.25, width: 0.8, height: 0.5), in: region)
                 == CGRect(x: -1140, y: 950, width: 480, height: 100))
    precondition(PassageGeometry.captureRect(region.offsetBy(dx: -600, dy: 0), display: display) == nil)
    precondition(PassageGeometry.screenRect(CGRect(x: -0.1, y: 0, width: 0.5, height: 0.5), in: region) == nil)
    precondition(!PassageGeometry.valid(CGRect(x: Double.infinity, y: 0, width: 20, height: 20)))

    let session = PassageSession()
    let old = session.generation
    let newer = session.invalidate()
    let line = PassageLine(text: "Notice is sixty days.", bounds: region)
    precondition(!session.accept([line], generation: old), "An earlier capture must never restore stale marks")
    precondition(session.accept([line], generation: newer))
    session.invalidate()
    precondition(session.lines.isEmpty && !session.accept([line], generation: newer))
    precondition(!session.accept([], generation: session.generation))

    let hoverLines = [PassageLine(text: "First", bounds: CGRect(x: 100, y: 200, width: 300, height: 20)),
                      PassageLine(text: "Second", bounds: CGRect(x: 100, y: 170, width: 300, height: 20))]
    precondition(PassageGeometry.line(near: CGPoint(x: 180, y: 208), in: hoverLines) == 0)
    precondition(PassageGeometry.line(near: CGPoint(x: 180, y: 180), in: hoverLines) == 1)
    precondition(PassageGeometry.line(near: CGPoint(x: 600, y: 208), in: hoverLines) == nil)
    precondition(PassageGeometry.line(near: CGPoint(x: 180, y: 100), in: hoverLines) == nil)

    let image = makeTextImage("Notice is sixty days.")
    let lines = try await Task.detached { try TextRecognition.lines(in: image, region: region) }.value
    precondition(lines.contains(where: { $0.text.contains("Notice is sixty days.") }), "Real Vision recognition did not return the fixture")
    precondition(lines.allSatisfy { region.contains($0.bounds) }, "OCR bounds escaped selected region")
    let original = FrameSignature(image: image)!
    precondition(!original.differs(from: FrameSignature(image: image)!))
    precondition(original.differs(from: FrameSignature(image: makeTextImage("Payment is thirty days."))!), "Changed screen text must invalidate its anchor")
    print("Passed presentation checks: display transforms, stale-result rejection, real Vision OCR and changed-frame detection.")
}

private func makeTextImage(_ text: String) -> CGImage {
    let context = CGContext(data: nil, width: 1200, height: 240, bitsPerComponent: 8, bytesPerRow: 0,
        space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
    context.setFillColor(NSColor.white.cgColor)
    context.fill(CGRect(x: 0, y: 0, width: 1200, height: 240))
    NSGraphicsContext.saveGraphicsState()
    NSGraphicsContext.current = NSGraphicsContext(cgContext: context, flipped: false)
    (text as NSString).draw(at: CGPoint(x: 50, y: 90), withAttributes: [
        .font: NSFont.systemFont(ofSize: 48), .foregroundColor: NSColor.black
    ])
    NSGraphicsContext.restoreGraphicsState()
    return context.makeImage()!
}
