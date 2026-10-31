import Foundation
import OSLog

public struct SourceDocument: Decodable, Equatable, Sendable {
    public struct Paragraph: Decodable, Equatable, Identifiable, Sendable {
        public let id: String
        public let text: String
        public let editable: Bool
    }
    public struct Coverage: Decodable, Equatable, Sendable {
        public let scope: String
        public let unreviewedParts: [String]
    }
    public let filename: String
    public let byteLength: Int
    public let sourceSha256: String
    public let coverage: Coverage
    public let paragraphs: [Paragraph]
}

public struct SourceReadError: LocalizedError {
    public let message: String
    public var errorDescription: String? { message }
    public init(_ message: String) { self.message = message }
}

// Development-only, read-only bridge to Cleo's existing DOCX inspector.
// A future authenticated server transport must not reuse this as an identity.
public struct SourceInspector: Sendable {
    public let nodeURL: URL
    public let scriptURL: URL
    public init(nodeURL: URL, scriptURL: URL) {
        self.nodeURL = nodeURL
        self.scriptURL = scriptURL
    }

    public func inspect(_ url: URL, expectedHash: String?) async throws -> SourceDocument {
        try await withCheckedThrowingContinuation { continuation in
            DispatchQueue.global(qos: .userInitiated).async {
                continuation.resume(with: Result { try self.read(url, expectedHash: expectedHash) })
            }
        }
    }

    private func read(_ url: URL, expectedHash: String?) throws -> SourceDocument {
        struct Response: Decodable {
            let ok: Bool
            let source: SourceDocument?
            let error: String?
        }
        let process = Process(), output = Pipe()
        process.executableURL = nodeURL
        process.currentDirectoryURL = scriptURL.deletingLastPathComponent().deletingLastPathComponent()
        process.arguments = [scriptURL.path, url.path] + (expectedHash.map { [$0] } ?? [])
        // Never inherit NODE_OPTIONS, provider credentials or application secrets.
        process.environment = ["PATH": "/usr/bin:/bin", "LANG": "en_US.UTF-8"]
        process.standardInput = FileHandle.nullDevice
        process.standardOutput = output
        process.standardError = FileHandle.nullDevice
        do { try process.run() }
        catch { throw SourceReadError("The local reader could not start. Rebuild the development app with Node.js 24 or later.") }
        let timeout = DispatchSource.makeTimerSource(queue: .global())
        timeout.schedule(deadline: .now() + 15)
        timeout.setEventHandler { if process.isRunning { process.terminate() } }
        timeout.resume()
        defer { timeout.cancel() }
        // Drain while the child runs so a document larger than the pipe buffer cannot deadlock.
        let data = output.fileHandleForReading.readDataToEndOfFile()
        process.waitUntilExit()
        Logger(subsystem: "dev.vdfrz.cleo.source-preview", category: "reader")
            .info("Local reader finished: status=\(process.terminationStatus), responseBytes=\(data.count)")
        guard let result = try? JSONDecoder().decode(Response.self, from: data) else {
            throw SourceReadError("The local reader stopped before completing. Select the file again to retry.")
        }
        guard result.ok, process.terminationStatus == 0, let source = result.source else {
            throw SourceReadError(result.error ?? "The document could not be read.")
        }
        return source
    }
}
