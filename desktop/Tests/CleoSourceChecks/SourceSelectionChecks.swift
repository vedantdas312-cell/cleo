import Foundation
import CleoSource

// Executable assertions work with Command Line Tools, which omit XCTest.
@main
struct SourceSelectionChecks {
    @MainActor static func main() async throws {
        let checks = SourceSelectionChecks()
        await checks.testSameVersionRetainsExactParagraphAndChangedVersionClearsSelection()
        await checks.testFailedRecheckClearsPreviouslyReadableText()
        await checks.testForgetDiscardsLateReadAndRestartStartsEmpty()
        await checks.testNewSelectionWinsOverOlderPendingRead()
        print("Passed 4 desktop source-state scenarios.")
        if CommandLine.arguments.count == 4 {
            let inspector = SourceInspector(nodeURL: URL(fileURLWithPath: CommandLine.arguments[1]),
                                            scriptURL: URL(fileURLWithPath: CommandLine.arguments[2]))
            let source = try await inspector.inspect(URL(fileURLWithPath: CommandLine.arguments[3]), expectedHash: nil)
            let checked = try await inspector.inspect(URL(fileURLWithPath: CommandLine.arguments[3]), expectedHash: source.sourceSha256)
            precondition(source == checked && !source.paragraphs.isEmpty, "Swift → Node inspection failed")
            print("Passed real Swift → Node → DOCX inspection and recheck.")
        }
    }

    private func document(_ hash: String = String(repeating: "a", count: 64)) -> SourceDocument {
        let json = """
        {"filename":"Synthetic.docx","byteLength":100,"sourceSha256":"\(hash)",
         "coverage":{"scope":"Body only","unreviewedParts":[]},
         "paragraphs":[{"id":"p0","text":"Notice is sixty days.","editable":true}]}
        """
        return try! JSONDecoder().decode(SourceDocument.self, from: Data(json.utf8))
    }

    @MainActor
    func testSameVersionRetainsExactParagraphAndChangedVersionClearsSelection() async {
        let original = document(), changed = document(String(repeating: "b", count: 64))
        var result = original
        var expected: [String?] = []
        let state = SourceSelection { _, hash in expected.append(hash); return result }
        await state.select(URL(fileURLWithPath: "/synthetic.docx"))
        state.selectedParagraphID = "p0"
        await state.recheck()
        checkEqual(state.source, original)
        checkEqual(state.selectedParagraphID, "p0")
        checkEqual(expected, [nil, original.sourceSha256])
        result = changed
        await state.recheck()
        checkNil(state.source)
        checkNil(state.selectedParagraphID)
        checkNil(state.url)
        checkFalse(state.isBusy)
        checkTrue(state.status.contains("changed"))
    }

    @MainActor
    func testFailedRecheckClearsPreviouslyReadableText() async {
        let original = document()
        var failure = false
        let state = SourceSelection { _, _ in
            if failure { throw SourceReadError("Access denied") }
            return original
        }
        await state.select(URL(fileURLWithPath: "/synthetic.docx"))
        failure = true
        await state.recheck()
        checkNil(state.source)
        checkEqual(state.status, "Access denied")
    }

    @MainActor
    func testForgetDiscardsLateReadAndRestartStartsEmpty() async {
        let original = document()
        var pending: CheckedContinuation<SourceDocument, Error>?
        let state = SourceSelection { _, _ in
            try await withCheckedThrowingContinuation { pending = $0 }
        }
        let task = Task { await state.select(URL(fileURLWithPath: "/synthetic.docx")) }
        while pending == nil { await Task.yield() }
        state.clear()
        pending?.resume(returning: original)
        await task.value
        checkNil(state.source)
        checkFalse(state.isBusy)
        let restarted = SourceSelection { _, _ in original }
        checkNil(restarted.source)
        checkNil(restarted.url)
    }

    @MainActor
    func testNewSelectionWinsOverOlderPendingRead() async {
        let old = document(), newer = document(String(repeating: "b", count: 64))
        var pending: CheckedContinuation<SourceDocument, Error>?
        let state = SourceSelection { url, _ in
            if url.lastPathComponent == "old.docx" {
                return try await withCheckedThrowingContinuation { pending = $0 }
            }
            return newer
        }
        let task = Task { await state.select(URL(fileURLWithPath: "/old.docx")) }
        while pending == nil { await Task.yield() }
        await state.select(URL(fileURLWithPath: "/new.docx"))
        pending?.resume(returning: old)
        await task.value
        checkEqual(state.source, newer)
        checkEqual(state.url?.lastPathComponent, "new.docx")
    }
}

private func checkEqual<T: Equatable>(_ lhs: T, _ rhs: T, file: StaticString = #file, line: UInt = #line) {
    precondition(lhs == rhs, "Values differ", file: file, line: line)
}
private func checkNil<T>(_ value: T?, file: StaticString = #file, line: UInt = #line) {
    precondition(value == nil, "Expected nil", file: file, line: line)
}
private func checkFalse(_ value: Bool, file: StaticString = #file, line: UInt = #line) {
    precondition(!value, "Expected false", file: file, line: line)
}
private func checkTrue(_ value: Bool, file: StaticString = #file, line: UInt = #line) {
    precondition(value, "Expected true", file: file, line: line)
}
