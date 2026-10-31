import AppKit
import SwiftUI
import CleoPresentation

@MainActor
final class NotepadState: ObservableObject {
    @Published var lines: [PassageLine] = []
    @Published var isCurrent = false
    @Published var notice = "Summon Cleo and hover over text."
    @Published var explanationTitle = ""
    @Published var explanation = ""
    @Published var steps: [String] = []
    @Published var voiceActive = false
}

@MainActor
final class NotepadPanel {
    let state = NotepadState()
    private let window: NSPanel
    var onPoint: (Int) -> Void = { _ in }

    init() {
        window = NSPanel(contentRect: CGRect(x: 0, y: 0, width: 390, height: 430),
                         styleMask: [.titled, .closable, .resizable, .utilityWindow], backing: .buffered, defer: false)
        window.title = "Cleo · Notepad"
        window.minSize = CGSize(width: 350, height: 330)
        window.isFloatingPanel = true
        window.level = .floating
        window.hidesOnDeactivate = false
        window.isReleasedWhenClosed = false
        window.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary]
        window.contentView = NSHostingView(rootView: NotepadView(state: state, point: { [weak self] in self?.onPoint($0) })
            .preferredColorScheme(.light))
    }

    func show(on screen: NSScreen?, activate: Bool = true) {
        if !window.isVisible, let screen {
            let area = screen.visibleFrame
            window.setFrameOrigin(CGPoint(x: max(area.minX, area.maxX - window.frame.width - 24),
                                          y: max(area.minY, area.midY - window.frame.height / 2)))
        }
        if activate { NSApp.activate(ignoringOtherApps: true); window.makeKeyAndOrderFront(nil) }
        else { window.orderFrontRegardless() }
    }

    func hide() { window.orderOut(nil) }
    var frame: CGRect? { window.isVisible ? window.frame : nil }
}

private struct NotepadView: View {
    @ObservedObject var state: NotepadState
    let point: (Int) -> Void
    @State private var tab = 0

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            Picker("Notepad content", selection: $tab) {
                Text("Passage").tag(0)
                Text("Drawing demo").tag(1)
                if !state.explanation.isEmpty { Text("Explanation").tag(2) }
            }.pickerStyle(.segmented)
            if tab == 0 {
                Text(state.notice).font(.callout).foregroundStyle(.secondary)
                if state.lines.isEmpty {
                    Spacer()
                    Image(systemName: "cursorarrow").font(.largeTitle).foregroundStyle(.secondary)
                    Text("Words under your cursor appear here.").font(.headline)
                    Text(state.voiceActive ? "Visible text is shared with OpenAI while you talk." : "Read locally from the screen. Nothing is uploaded or edited.")
                        .font(.callout).foregroundStyle(.secondary)
                    Spacer()
                } else {
                    ScrollView {
                        VStack(alignment: .leading, spacing: 12) {
                            ForEach(Array(state.lines.enumerated()), id: \.offset) { index, line in
                                HStack(alignment: .top, spacing: 10) {
                                    Text(line.text).font(.system(size: 14)).textSelection(.enabled)
                                        .frame(maxWidth: .infinity, alignment: .leading)
                                    Button { point(index) } label: { Image(systemName: "scope") }
                                        .help("Point to line \(index + 1)")
                                        .accessibilityLabel("Point to line \(index + 1)")
                                        .disabled(!state.isCurrent)
                                }
                                Divider()
                            }
                        }
                    }
                }
            } else if tab == 1 {
                Text("A small space for visual explanations").font(.headline)
                SketchDemo()
                Text("Local drawing demo · sample geometry, not an AI review. Drag the diagram to rotate it.")
                    .font(.caption).foregroundStyle(.secondary)
            } else {
                ScrollView {
                    VStack(alignment: .leading, spacing: 18) {
                        Text(state.explanationTitle).font(.title2.bold())
                        Text(state.explanation).font(.system(size: 15)).textSelection(.enabled)
                        ForEach(Array(state.steps.enumerated()), id: \.offset) { index, step in
                            if index > 0 { Image(systemName: "arrow.down").foregroundStyle(.secondary).padding(.leading, 18) }
                            Text(step).font(.system(size: 14, weight: .medium))
                                .padding(14).frame(maxWidth: .infinity, alignment: .leading)
                                .background(Color.mint.opacity(0.14), in: RoundedRectangle(cornerRadius: 12))
                        }
                    }.frame(maxWidth: .infinity, alignment: .leading)
                }
            }
            Divider()
            Text(state.voiceActive ? "AI voice · OpenAI · No document changes" : "Mic off · No document changes")
                .font(.caption).foregroundStyle(.secondary)
        }
        .padding(18)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(Color(red: 0.98, green: 0.97, blue: 0.94))
        .onChange(of: state.explanation) { _ in tab = 2 }
    }
}
