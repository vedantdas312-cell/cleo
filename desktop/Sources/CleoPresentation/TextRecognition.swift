import Foundation
import Vision

public enum TextRecognition {
    public static func lines(in image: CGImage, region: CGRect) throws -> [PassageLine] {
        let request = VNRecognizeTextRequest()
        request.recognitionLevel = .accurate
        request.usesLanguageCorrection = false
        try VNImageRequestHandler(cgImage: image).perform([request])
        return (request.results ?? []).prefix(80).compactMap { observation in
            guard let text = observation.topCandidates(1).first, text.confidence >= 0.65,
                  let rect = PassageGeometry.screenRect(observation.boundingBox, in: region) else { return nil }
            return PassageLine(text: text.string, bounds: rect)
        }.sorted { a, b in
            a.bounds.midY != b.bounds.midY ? a.bounds.midY > b.bounds.midY : a.bounds.minX < b.bounds.minX
        }
    }
}
