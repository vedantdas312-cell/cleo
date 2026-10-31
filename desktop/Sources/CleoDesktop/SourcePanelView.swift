import AppKit
import SwiftUI
import UniformTypeIdentifiers
import CleoSource

struct SourcePanelView: View {
    @ObservedObject var selection: SourceSelection

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            HStack {
                VStack(alignment: .leading, spacing: 4) {
                    Text("Start with the exact document").font(.title2.weight(.semibold))
                    Text("Local preview · iMessage matter not linked").font(.subheadline).foregroundStyle(.secondary)
                }
                Spacer()
                Text("⌃⌥C").font(.title3.monospaced()).accessibilityLabel("Control Option C opens Cleo")
            }
            Text("Choose the saved Word file that belongs to your review. Cleo reads this copy; unsaved changes in Word are not included.")
                .foregroundStyle(.secondary)
            HStack {
                Button("Choose Word document…", action: chooseFile).keyboardShortcut("o")
                Button("Check saved version") { Task { await selection.recheck() } }
                    .disabled(selection.source == nil || selection.isBusy)
                Spacer()
                Button("Forget") { selection.clear() }
                    .disabled(selection.source == nil && !selection.isBusy)
            }
            HStack {
                if selection.isBusy { ProgressView().controlSize(.small) }
                Text(selection.status).font(.callout).textSelection(.enabled)
            }
            Divider()
            if let source = selection.source {
                VStack(alignment: .leading, spacing: 6) {
                    Text(source.filename).font(.headline).textSelection(.enabled)
                    Text("File fingerprint: \(source.sourceSha256)").font(.caption.monospaced()).textSelection(.enabled)
                    Text(source.coverage.scope).font(.caption).foregroundStyle(.secondary)
                    if !source.coverage.unreviewedParts.isEmpty {
                        Text("This file also contains \(source.coverage.unreviewedParts.count) parts outside that coverage.")
                            .font(.caption).foregroundStyle(.orange)
                    }
                }
                List(selection: $selection.selectedParagraphID) {
                    ForEach(source.paragraphs.filter { !$0.text.isEmpty }) { paragraph in
                        VStack(alignment: .leading, spacing: 6) {
                            Text("Paragraph \(paragraph.id.dropFirst())\(paragraph.editable ? "" : " · complex content, read only")")
                                .font(.caption).foregroundStyle(.secondary)
                            Text(paragraph.text).textSelection(.enabled)
                        }
                        .padding(.vertical, 6).tag(paragraph.id)
                    }
                }
                .listStyle(.bordered)
                .disabled(selection.isBusy)
            } else {
                VStack(alignment: .leading, spacing: 10) {
                    Image(systemName: "doc.text.magnifyingglass").font(.largeTitle).foregroundStyle(.secondary)
                    Text("Your source text will appear here.").font(.headline)
                    Text("Use a clean .docx file up to 10 MB. Files with existing tracked changes need a separate clean copy.")
                        .foregroundStyle(.secondary)
                }.frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .center)
            }
            Divider()
            Text("Microphone off · Screen capture off · Nothing uploaded")
                .font(.caption.weight(.medium))
            Text("This increment inspects source text. Conversation, proposals and export will follow after secure account and matter linking.")
                .font(.caption).foregroundStyle(.secondary)
        }
        .padding(20)
    }

    private func chooseFile() {
        let picker = NSOpenPanel()
        picker.title = "Choose the exact saved contract"
        picker.prompt = "Read source"
        picker.allowedContentTypes = [UTType(filenameExtension: "docx")!]
        picker.allowsMultipleSelection = false
        picker.canChooseDirectories = false
        picker.canChooseFiles = true
        picker.begin { response in
            guard response == .OK, let url = picker.url else { return }
            Task { @MainActor in await selection.select(url) }
        }
    }
}
