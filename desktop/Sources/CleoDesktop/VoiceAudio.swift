import AVFoundation
import OSLog

@MainActor
final class VoiceAudio {
    private let engine = AVAudioEngine()
    private let player = AVAudioPlayerNode()
    private var tapped = false
    private var generation = 0
    private var playbackGeneration = 0
    private var pending: [String: Int] = [:]
    private var done = Set<String>()
    private var begun = Set<String>()
    private let logger = Logger(subsystem: "dev.vdfrz.cleo.source-preview", category: "voice-audio")
    var onInput: (Data) -> Void = { _ in }
    var onPlayback: (String, Bool) -> Void = { _, _ in }

    func start() throws {
        let input = engine.inputNode
        try input.setVoiceProcessingEnabled(true)
        let hardware = input.outputFormat(forBus: 0)
        guard hardware.sampleRate > 0, hardware.channelCount > 0,
              let pcm = AVAudioFormat(commonFormat: .pcmFormatInt16, sampleRate: 24000, channels: 1, interleaved: false),
              let converter = AVAudioConverter(from: hardware, to: pcm),
              let playback = AVAudioFormat(standardFormatWithSampleRate: 24000, channels: 1) else {
            throw NSError(domain: "CleoAudio", code: 1)
        }
        engine.attach(player)
        // VoiceProcessingIO requires matching client input/output rates. Connecting
        // only the 24 kHz player lets the mixer propagate that rate to the output,
        // while the input tap remains at the device's voice-processing rate.
        // Keep both I/O sides at that rate; the mixer resamples model playback.
        engine.connect(engine.mainMixerNode, to: engine.outputNode, format: hardware)
        engine.connect(player, to: engine.mainMixerNode, format: playback)
        let token = generation
        input.installTap(onBus: 0, bufferSize: 2048, format: hardware) { [weak self] buffer, _ in
            let capacity = AVAudioFrameCount(ceil(Double(buffer.frameLength) * 24000 / hardware.sampleRate)) + 32
            guard let output = AVAudioPCMBuffer(pcmFormat: pcm, frameCapacity: capacity) else { return }
            var supplied = false
            var error: NSError?
            converter.convert(to: output, error: &error) { _, status in
                if supplied { status.pointee = .noDataNow; return nil }
                supplied = true; status.pointee = .haveData; return buffer
            }
            guard error == nil, output.frameLength > 0, let samples = output.int16ChannelData?[0] else { return }
            let data = Data(bytes: samples, count: Int(output.frameLength) * 2)
            Task { @MainActor in
                guard let self, self.generation == token else { return }
                self.onInput(data)
            }
        }
        tapped = true
        engine.prepare()
        try engine.start()
        player.play()
        logger.notice("Audio started; input rate \(hardware.sampleRate), output rate \(self.engine.outputNode.inputFormat(forBus: 0).sampleRate), voice processing \(input.isVoiceProcessingEnabled)")
    }

    func enqueue(_ data: Data, id: String) {
        guard engine.isRunning, data.count > 0, data.count % 2 == 0, data.count <= 256000,
              let format = AVAudioFormat(standardFormatWithSampleRate: 24000, channels: 1),
              let buffer = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: AVAudioFrameCount(data.count / 2)),
              let samples = buffer.floatChannelData?[0] else { return }
        buffer.frameLength = buffer.frameCapacity
        data.withUnsafeBytes { bytes in
            for i in 0..<Int(buffer.frameLength) {
                samples[i] = Float(Int16(littleEndian: bytes.loadUnaligned(fromByteOffset: i * 2, as: Int16.self))) / 32768
            }
        }
        let token = playbackGeneration
        pending[id, default: 0] += 1
        if begun.insert(id).inserted { onPlayback(id, true) }
        player.scheduleBuffer(buffer, completionCallbackType: .dataPlayedBack) { [weak self] _ in
            Task { @MainActor in
                guard let self, self.playbackGeneration == token else { return }
                self.pending[id, default: 1] -= 1
                self.finishIfReady(id)
            }
        }
        if !player.isPlaying { player.play() }
    }

    func generationDone(_ id: String) { done.insert(id); finishIfReady(id) }
    private func finishIfReady(_ id: String) {
        guard done.contains(id), pending[id, default: 0] == 0 else { return }
        pending.removeValue(forKey: id); done.remove(id); begun.remove(id)
        onPlayback(id, false)
    }
    func interrupt() {
        // Audio input remains live when output is interrupted.
        playbackGeneration += 1
        player.stop()
        pending.removeAll(); done.removeAll(); begun.removeAll()
    }
    func stop() {
        generation += 1
        interrupt()
        if tapped { engine.inputNode.removeTap(onBus: 0); tapped = false }
        engine.stop()
    }
}
