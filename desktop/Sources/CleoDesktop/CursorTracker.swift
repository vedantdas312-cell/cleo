import AppKit

// Adapted from BlueCursorView.startTrackingCursor in farzaa/clicky,
// e71105ce091d71dff4d89cf5d8d37ea1df460961, OverlayWindow.swift:411-441.
// Copyright (c) 2026 Farza. MIT notice: desktop/ThirdParty/Clicky-LICENSE.
// Cleo changes: lifecycle-owned callback, weak capture, common run-loop modes;
// sampling only while summoned. No voice, assets or onboarding code imported.
@MainActor
final class CursorTracker {
    private var timer: Timer?

    func start(sample: @escaping @MainActor (CGPoint) -> Void) {
        stop()
        let timer = Timer(timeInterval: 0.016, repeats: true) { _ in
            MainActor.assumeIsolated { sample(NSEvent.mouseLocation) }
        }
        self.timer = timer
        RunLoop.main.add(timer, forMode: .common)
        sample(NSEvent.mouseLocation)
    }

    func stop() { timer?.invalidate(); timer = nil }
}
