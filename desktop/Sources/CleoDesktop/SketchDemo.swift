import SwiftUI

// A bounded original vector projection of two 3D blocks. No generated code runs here.
struct SketchDemo: View {
    @State private var angle = -0.4
    @State private var dragStart = -0.4
    @State private var reveal: CGFloat = 0
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        Canvas { context, size in
            func project(_ x: Double, _ y: Double, _ z: Double) -> CGPoint {
                let horizontal = x * cos(angle) - z * sin(angle)
                let depth = x * sin(angle) + z * cos(angle)
                return CGPoint(x: size.width / 2 + horizontal * 49,
                               y: size.height * 0.68 - y * 46 + depth * 17)
            }
            var faces: [(depth: Double, points: [CGPoint], tint: Color)] = []
            for (x, height, color) in [(-1.2, 2.5, Color(red: 0.72, green: 0.74, blue: 0.76)),
                                     (0.8, 1.3, Color(red: 0.57, green: 0.85, blue: 0.75))] {
                let vertices: [(Double, Double, Double)] = [
                    (x, 0, 0), (x + 1, 0, 0), (x + 1, height, 0), (x, height, 0),
                    (x, 0, 1), (x + 1, 0, 1), (x + 1, height, 1), (x, height, 1)
                ]
                for indices in [[0, 1, 2, 3], [4, 7, 6, 5], [0, 3, 7, 4], [1, 5, 6, 2], [3, 2, 6, 7]] {
                    let points = indices.map { vertices[$0] }
                    let depth = points.reduce(0.0) { $0 + $1.0 * sin(angle) + $1.2 * cos(angle) } / 4
                    faces.append((depth, points.map { project($0.0, $0.1, $0.2) }, color))
                }
            }
            for face in faces.sorted(by: { $0.depth < $1.depth }) {
                var path = Path()
                path.addLines(face.points)
                path.closeSubpath()
                context.fill(path, with: .color(face.tint))
                context.stroke(path.trimmedPath(from: 0, to: reveal), with: .color(.primary.opacity(0.7)), lineWidth: 1.5)
            }
            context.draw(Text("Exposure").font(.system(size: 12, design: .rounded)), at: project(-0.7, -0.65, 0.5))
            context.draw(Text("Example cap").font(.system(size: 12, design: .rounded)), at: project(1.3, -0.65, 0.5))
        }
        .frame(minHeight: 200)
        .contentShape(Rectangle())
        .gesture(DragGesture().onChanged { angle = dragStart + $0.translation.width / 130 }
            .onEnded { _ in dragStart = angle })
        .accessibilityLabel("Sample three-dimensional blocks showing exposure and an example cap")
        .accessibilityAdjustableAction { direction in
            angle += direction == .increment ? 0.2 : -0.2
            dragStart = angle
        }
        .onAppear {
            if reduceMotion { reveal = 1 }
            else { withAnimation(.easeOut(duration: 0.7)) { reveal = 1 } }
        }
    }
}
