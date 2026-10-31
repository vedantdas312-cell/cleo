import AppKit
import SwiftUI

@MainActor
final class BotState: ObservableObject {
    @Published var status = "Ready · mic off"
    @Published var gaze: CGFloat = 0
    @Published var isBusy = false
}

// Original Cleo artwork. The eyes and ring are native shapes, not generated frames.
struct BotView: View {
    @ObservedObject var state: BotState
    let notepad: () -> Void
    let stop: () -> Void
    let close: () -> Void

    var body: some View {
        HStack(spacing: 8) {
            ZStack {
                Ellipse().stroke(Color.mint.opacity(state.isBusy ? 0.85 : 0.35), lineWidth: 2)
                Ellipse()
                    .fill(LinearGradient(colors: [Color(white: 0.23), Color(white: 0.08)],
                                         startPoint: .topLeading, endPoint: .bottomTrailing))
                    .overlay(Ellipse().stroke(.white.opacity(0.45), lineWidth: 1))
                    .padding(4)
                HStack(spacing: 5) {
                    Circle().fill(.white).frame(width: 7, height: 8)
                    Circle().fill(.white).frame(width: 7, height: 8)
                }.offset(x: state.gaze)
            }
            .frame(width: 43, height: 39)
            .accessibilityLabel("Cleo")

            HStack(spacing: 7) {
                Text(state.status).font(.system(size: 12, weight: .medium))
                    .lineLimit(1).frame(maxWidth: .infinity, alignment: .leading)
                    .help(state.status)
                control("note.text", "Open Cleo notepad", action: notepad)
                Divider().frame(height: 13).overlay(.white.opacity(0.2))
                control("stop.fill", "Stop and clear screen marks", action: stop)
                control("xmark", "Dismiss Cleo", action: close)
            }
            .padding(.horizontal, 11).frame(height: 37)
            .foregroundStyle(.white)
            .background(Color(white: 0.13), in: Capsule())
        }
        .padding(8)
        .frame(width: 390, height: 60)
        .shadow(color: .black.opacity(0.16), radius: 4, y: 2)
    }

    private func control(_ symbol: String, _ label: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Image(systemName: symbol).font(.system(size: 11, weight: .medium))
                .frame(width: 22, height: 24).contentShape(Rectangle())
        }
        .buttonStyle(.plain).help(label).accessibilityLabel(label)
    }
}
