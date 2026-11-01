import AppKit
import OSLog
import CleoPresentation

@MainActor
final class ScreenCompanion {
    let bot = BotPanel()
    private let ink = ScreenInk()
    private let notepad = NotepadPanel()
    private let voice = VoiceBridge()
    private lazy var voiceScreen = VoiceScreen(bot: bot, ink: ink, notepad: notepad)
    private let session = PassageSession()
    private var work: Task<Void, Never>?
    private var watch: Task<Void, Never>?
    private let cursor = CursorTracker()
    private var screen: NSScreen?
    private var settledPoint: CGPoint?
    private var settledAt = ContinuousClock.now
    private var processed = false
    private var active = false
    private var captureReady = false
    private var accessCheck: Task<Void, Never>?
    private var activation = UUID()
    private var lastSurfaceCheck = ContinuousClock.now
    private let logger = Logger(subsystem: "dev.vdfrz.cleo.source-preview", category: "hover")
    private var surface: HoverSurface?
    private var monitor: Any?
    private var activationObserver: NSObjectProtocol?
    private var displayObserver: NSObjectProtocol?

    init() {
        voice.onState = { [weak self] status in self?.bot.state.status = status }
        voice.onSpeech = { [weak self] in self?.voiceScreen.interrupt() }
        voice.onPlaybackStart = { [weak self] epoch in self?.voiceScreen.playbackStarted(epoch: epoch) }
        voice.onSpeechDuration = { [weak self] seconds in
            Task { await self?.notepad.sketch.call("pace", payload: ["seconds": seconds]) }
        }
        voice.onEnded = { [weak self] in
            self?.notepad.state.voiceActive = false
            self?.voiceScreen.clear()
        }
        voice.onAction = { [weak self] action, args, epoch in
            guard let self else { return ["error": "Cleo closed"] }
            return await self.voiceScreen.perform(action, args: args, epoch: epoch)
        }
        bot.onNotepad = { [weak self] in
            guard let self else { return }
            self.notepad.show(on: self.screen ?? NSScreen.main)
        }
        bot.onStop = { [weak self] in self?.stop() }
        bot.onDismiss = { [weak self] in self?.dismiss() }
        monitor = NSEvent.addGlobalMonitorForEvents(matching: [.scrollWheel, .leftMouseDown, .rightMouseDown, .leftMouseDragged]) { [weak self] _ in
            Task { @MainActor in self?.viewChanged() }
        }
        activationObserver = NSWorkspace.shared.notificationCenter.addObserver(
            forName: NSWorkspace.didActivateApplicationNotification, object: nil, queue: .main) { [weak self] event in
                guard let app = event.userInfo?[NSWorkspace.applicationUserInfoKey] as? NSRunningApplication,
                      app.processIdentifier != ProcessInfo.processInfo.processIdentifier else { return }
                Task { @MainActor in self?.viewChanged() }
            }
        displayObserver = NotificationCenter.default.addObserver(
            forName: NSApplication.didChangeScreenParametersNotification, object: nil, queue: .main) { [weak self] _ in
                Task { @MainActor in self?.stop() }
            }
    }

    // Only an explicit hotkey/menu action starts microphone access.
    func converse() {
        stop()
        active = true
        bot.show()
        voiceScreen.isCurrent = { [weak self] epoch in self?.voice.isCurrent(epoch) == true }
        voice.start()
        notepad.state.voiceActive = voice.isActive
    }

    func checkNotepad() {
        stop(); bot.show()
        voiceScreen.isCurrent = { [weak self] epoch in self?.voice.isCurrent(epoch) == true }
        voice.onAction = { [weak self] action, args, epoch in
            guard let self, ["native_capabilities", "read_notepad", "sketch_notepad"].contains(action) else {
                return ["error": "This fixture-only acceptance run does not read the screen or mark documents."]
            }
            return await self.voiceScreen.perform(action, args: args, epoch: epoch)
        }
        voice.start(acceptanceCheck: true)
    }

    func checkPointing(sentence: Bool = false) {
        stop(); bot.show()
        let token = activation
        voiceScreen.isCurrent = { [weak self] in $0 == 0 && self?.activation == token }
        work = Task {
            var result: [String: Any] = ["error": "Example agreement did not become visible"]
            for _ in 0..<90 {
                guard !Task.isCancelled else { return }
                do {
                    let point = try await ScreenPassageCapture.fixturePoint()
                    result = await voiceScreen.checkPointing(at: point, sentence: sentence)
                    break
                } catch {
                    let failure = error as NSError
                    if failure.domain == "CleoFixture" && failure.code == 2 {
                        bot.state.status = "Bring example agreement forward · mic off"
                        try? await Task.sleep(for: .milliseconds(400))
                    } else {
                        result = ["error": error.localizedDescription, "domain": failure.domain, "code": failure.code]; break
                    }
                }
            }
            bot.state.status = result["ok"] as? Bool == true ? "Exact words · mic off" : "Pointing check needs screen access"
            if let workspace = Bundle.main.object(forInfoDictionaryKey: "CleoWorkspace") as? String,
               let data = try? JSONSerialization.data(withJSONObject: result, options: [.prettyPrinted]) {
                try? data.write(to: URL(fileURLWithPath: workspace).appendingPathComponent(".local/pointing-live-check.json"))
            }
        }
    }

    func show() {
        stop()
        active = true
        bot.show()
        captureReady = false
        let activation = self.activation
        bot.state.status = "Checking screen access…"
        cursor.start { [weak self] point in self?.tick(at: point) }
        accessCheck = Task { [weak self] in
            guard let self else { return }
            do {
                try await ScreenPassageCapture.checkAccess()
                guard !Task.isCancelled, self.activation == activation else { return }
                self.captureReady = true
                self.bot.state.status = "Hover over text · mic off"
                self.logger.notice("ScreenCaptureKit access verified")
            } catch {
                guard !Task.isCancelled, self.activation == activation else { return }
                self.bot.state.status = "Screen access unavailable · mic off"
                self.notepad.state.notice = (error as? ScreenPassageError)?.localizedDescription
                    ?? "Screen capture is unavailable. Press Control-C to retry."
                self.logger.error("Screen access check failed; code: \((error as NSError).code)")
            }
            self.accessCheck = nil
        }
    }

    private func clearTarget() {
        work?.cancel(); work = nil
        watch?.cancel(); watch = nil
        session.invalidate()
        ink.clear()
        bot.cancelMotion()
        bot.state.isBusy = false
        notepad.state.isCurrent = false
        if !notepad.state.lines.isEmpty { notepad.state.notice = "Earlier screen reading · hover over text to refresh. OCR can contain errors." }
        surface = nil
    }

    func stop() {
        voice.stop()
        voiceScreen.clear()
        active = false
        activation = UUID()
        accessCheck?.cancel(); accessCheck = nil
        cursor.stop()
        clearTarget()
        settledPoint = nil
        processed = false
        bot.state.status = "Paused · ⌃C resumes"
    }

    func dismiss() { stop(); bot.hide(); notepad.hide() }

    func shutdown() {
        dismiss()
        if let monitor { NSEvent.removeMonitor(monitor) }
        if let activationObserver { NSWorkspace.shared.notificationCenter.removeObserver(activationObserver) }
        if let displayObserver { NotificationCenter.default.removeObserver(displayObserver) }
    }

    private func viewChanged() {
        guard active else { return }
        if voice.isActive { voiceScreen.invalidate(); return }
        clearTarget()
        processed = false
        settledAt = .now
        if captureReady { bot.state.status = "Hover over text · mic off" }
    }

    private func tick(at mouse: CGPoint) {
        guard active else { return }
        // Controls and retained notepads must not become their own screen targets.
        if bot.frame.contains(mouse) || notepad.frame?.contains(mouse) == true { return }
        if session.lines.isEmpty, let screen = NSScreen.screens.first(where: { $0.frame.contains(mouse) }) {
            bot.follow(mouse, on: screen)
        }
        guard captureReady else { return }
        if let old = settledPoint, hypot(mouse.x - old.x, mouse.y - old.y) <= 4 {
            if let surface, lastSurfaceCheck.duration(to: .now) >= .milliseconds(200) {
                lastSurfaceCheck = .now
                let current = HoverSurface.under(mouse)
                if current?.id != surface.id || current?.bounds != surface.bounds { viewChanged(); return }
            }
            guard !processed, settledAt.duration(to: .now) >= .milliseconds(600) else { return }
            processed = true
            guard let surface = HoverSurface.under(mouse) else {
                bot.state.status = "Hover inside a document · mic off"
                return
            }
            self.surface = surface
            screen = surface.screen
            read(surface: surface, mouse: mouse)
        } else {
            clearTarget()
            settledPoint = mouse
            settledAt = .now
            processed = false
            bot.state.status = "Hover over text · mic off"
        }
    }

    private func read(surface: HoverSurface, mouse: CGPoint) {
        let generation = session.invalidate()
        bot.state.isBusy = true
        bot.state.status = "Reading locally…"
        work = Task { [weak self] in
            guard let self else { return }
            do {
                let image = try await ScreenPassageCapture.image(region: surface.region, screen: surface.screen)
                let lines = try await Task.detached(priority: .userInitiated) {
                    try TextRecognition.lines(in: image, region: surface.region)
                }.value
                guard !Task.isCancelled, self.session.generation == generation else { return }
                self.work = nil
                self.bot.state.isBusy = false
                guard let index = PassageGeometry.line(near: mouse, in: lines),
                      self.session.accept(lines, generation: generation) else {
                    self.logger.notice("Hover OCR completed; lines: \(lines.count), no nearby line")
                    self.bot.state.status = "Hover closer to text · mic off"
                    return
                }
                self.logger.notice("Hover OCR matched a line; lines: \(lines.count)")
                self.notepad.state.lines = lines
                self.notepad.state.isCurrent = true
                self.notepad.state.notice = "Text around your cursor · read locally. OCR can contain errors."
                self.point(to: index)
                if let signature = FrameSignature(image: image) {
                    self.watch(region: surface.region, screen: surface.screen, signature: signature, generation: generation)
                } else { self.viewChanged() }
            } catch {
                guard !Task.isCancelled, self.session.generation == generation else { return }
                self.stop()
                self.bot.state.status = "Screen access needed"
                self.notepad.state.notice = (error as? ScreenPassageError)?.localizedDescription
                    ?? "Could not read this area. Check Screen Recording access, then press Control-C to retry."
                self.notepad.show(on: surface.screen)
            }
        }
    }

    private func point(to index: Int) {
        guard let screen, let surface, session.lines.indices.contains(index), notepad.state.isCurrent else { return }
        guard let target = PassageGeometry.markRects([session.lines[index]], in: surface.region)?.first else {
            bot.state.status = "Hover closer to a short line · mic off"
            return
        }
        let generation = session.generation
        bot.state.status = "Here · mic off"
        ink.clear()
        let above = CGPoint(x: target.minX - 8, y: target.maxY + 10)
        let position = above.y + 60 <= screen.visibleFrame.maxY ? above : CGPoint(x: target.minX - 8, y: target.minY - 70)
        bot.place(near: position, on: screen, animated: true) { [weak self] in
            guard let self, self.session.generation == generation else { return }
            self.ink.circle(target, on: screen)
        }
    }

    private func watch(region: CGRect, screen: NSScreen, signature: FrameSignature, generation: UUID) {
        watch?.cancel()
        watch = Task { [weak self] in
            while !Task.isCancelled {
                do {
                    try await Task.sleep(for: .milliseconds(750))
                    guard let self, self.session.generation == generation else { return }
                    let frame = try await ScreenPassageCapture.image(region: region, screen: screen)
                    guard !Task.isCancelled, self.session.generation == generation else { return }
                    guard let current = FrameSignature(image: frame), !current.differs(from: signature) else {
                        self.viewChanged(); return
                    }
                } catch {
                    guard !Task.isCancelled, let self, self.session.generation == generation else { return }
                    self.viewChanged(); return
                }
            }
        }
    }
}
