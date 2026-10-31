import Combine
import Foundation

@MainActor
public final class SourceSelection: ObservableObject {
    public typealias Read = (URL, String?) async throws -> SourceDocument
    @Published public private(set) var source: SourceDocument?
    @Published public private(set) var url: URL?
    @Published public private(set) var isBusy = false
    @Published public private(set) var status = "Choose a clean Word document to inspect its source text."
    @Published public var selectedParagraphID: String?
    private var operation = UUID()
    private let read: Read

    public init(read: @escaping Read) { self.read = read }

    public func select(_ url: URL) async {
        clear()
        await load(url, expectedHash: nil)
    }

    public func recheck() async {
        guard !isBusy, let url, let source else { return }
        await load(url, expectedHash: source.sourceSha256)
    }

    private func load(_ url: URL, expectedHash: String?) async {
        let request = UUID()
        operation = request
        isBusy = true
        status = expectedHash == nil ? "Reading the selected file…" : "Checking the saved file version…"
        do {
            let result = try await read(url, expectedHash)
            guard operation == request else { return }
            // Fail closed even if a future transport accidentally ignores the precondition.
            if let expectedHash, result.sourceSha256 != expectedHash {
                throw SourceReadError("The source document changed. Select it again before continuing.")
            }
            source = result
            self.url = url
            status = "Saved file checked at \(Date().formatted(date: .omitted, time: .standard))."
        } catch {
            guard operation == request else { return }
            source = nil
            self.url = nil
            selectedParagraphID = nil
            status = error.localizedDescription
        }
        isBusy = false
    }

    public func clear() {
        operation = UUID() // Late local reads cannot restore a forgotten or superseded source.
        source = nil
        url = nil
        selectedParagraphID = nil
        isBusy = false
        status = "Choose a clean Word document to inspect its source text."
    }
}
