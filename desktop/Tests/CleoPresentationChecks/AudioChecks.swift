import AVFoundation
import CleoPresentation

func audioChecks() throws {
    // Regression: automatic 5.0-to-mono mapping picks channel 2 (centre),
    // which is silent in the observed VoiceProcessingIO microphone buffer.
    for interleaved in [false, true] {
        for rate in [44100.0, 48000.0] {
            let layout = AVAudioChannelLayout(layoutTag: kAudioChannelLayoutTag_MPEG_5_0_A)!
            let format = AVAudioFormat(commonFormat: .pcmFormatFloat32, sampleRate: rate, interleaved: interleaved, channelLayout: layout)
            let converter = try MicrophonePCM(format: format)
            var totalSamples = 0
            for block in 0..<20 {
                let input = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: 4800)!
                input.frameLength = 4800
                for channel in 0..<5 {
                    for frame in 0..<4800 {
                        let samples = input.floatChannelData![interleaved ? 0 : channel]
                        samples[frame * input.stride + (interleaved ? channel : 0)] = channel == 0
                            ? Float(sin(Double(frame + block * 4800) * 0.1)) * 0.2 : 0
                    }
                }
                let pcm = try converter.convert(input)
                precondition(pcm.count % 2 == 0)
                totalSamples += pcm.count / 2
                let peak = pcm.withUnsafeBytes { bytes in
                    stride(from: 0, to: pcm.count, by: 2).map {
                        abs(Int(Int16(littleEndian: bytes.loadUnaligned(fromByteOffset: $0, as: Int16.self))))
                    }.max() ?? 0
                }
                precondition(peak > 5000 && peak < 7500, "Microphone signal must survive multichannel conversion")
            }
            let expected = 20 * 4800 * 24000 / rate
            // A streaming resampler retains its filter tail until more input.
            // Over two seconds, allow <43 ms of buffered audio, not per-packet loss.
            precondition(abs(Double(totalSamples) - expected) < 1024, "Resampling must preserve duration")
        }
    }
    print("Passed audio checks: microphone channel survives 5-channel interleaved/noninterleaved conversion at 44.1/48 kHz.")
}
