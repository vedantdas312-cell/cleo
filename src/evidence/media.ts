import { readFile, rm, stat } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { check, command, MiB, reason, row, type Row, type Source } from './core.ts';
import { ocr } from './pages.ts';

const flags = ['-v', 'error', '-max_alloc', '67108864', '-protocol_whitelist', 'file',
  '-format_whitelist', 'mov,mp4,m4a,3gp,3g2,mj2,matroska,webm,ogg,wav,flac,mp3,aac,avi'];
const decode = ['-nostdin', '-xerror', '-threads', '1', '-filter_threads', '1', ...flags];
type Track = { index: number; codec_type: string; duration?: string; start_time?: string };

function timestamp(seconds: number) {
  return [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, Math.floor(seconds) % 60]
    .map(x => String(x).padStart(2, '0')).join(':') + '.' + String(Math.round(seconds * 1000) % 1000).padStart(3, '0');
}

async function* transcript(source: Source, track: Track, model?: string) {
  const { dir, file } = source;
  check(model && isAbsolute(model), 'Audio transcription requires a local Whisper model.');
  const raw = join(dir, 'audio.pcm'), wav = join(dir, 'clip.wav'), output = join(dir, 'clip');
  const bytesPerSecond = 32000;
  try {
    // Decode the entire track, with one extra second to detect over-limit audio,
    // instead of trusting an attacker-controlled container duration.
    const decoded = await command(dir, 'ffmpeg', [...decode, '-i', file, '-map', '0:' + track.index,
      '-t', '7201', '-ac', '1', '-ar', '16000', '-f', 's16le', raw], 150);
    const duration = (await stat(raw)).size / bytesPerSecond;
    check(duration > 0 && duration <= 7200 && !decoded.warnings, 'Empty, damaged or over two-hour audio track.');
    for (let start = 0; start < duration; start += 300) {
      const end = Math.min(duration, start + 300);
      const label = 'Track ' + track.index + ' (stream start ' + (track.start_time ?? 'unknown') + 's), '
        + timestamp(start) + ' – ' + timestamp(end) + ' relative to track start. Cue times are relative to this clip.\n';
      try {
        await command(dir, 'ffmpeg', ['-nostdin', '-v', 'error', '-xerror', '-f', 's16le',
          '-ar', '16000', '-ac', '1', '-ss', String(start), '-i', raw, '-t', '300', wav]);
        await command(dir, 'whisper-cli', ['-m', model, '-t', '2', '-l', 'auto', '-osrt', '-of', output, '-f', wav], 600);
        const info = await stat(output + '.srt');
        check(info.size <= MiB, 'Transcript exceeds the clip output limit.');
        const srt = await readFile(output + '.srt', 'utf8');
        check(/\d\d:\d\d:\d\d,\d{3} --> /.test(srt) && !/[\u0000\ufffd]/.test(srt),
          'Missing or unreadable time-coded transcript. Check the original audio.');
        yield { text: label + srt, blocked: undefined };
      } catch (error) { yield { text: label, blocked: reason(error) }; }
      finally {
        await rm(output + '.srt', { force: true });
        await rm(wav, { force: true });
      }
    }
    if (Number(track.duration) > duration + 1)
      yield { text: 'Track ' + track.index, blocked: 'Decoded audio is shorter than the declared track duration.' };
  } finally { await rm(raw, { force: true }); }
}

export async function* media(source: Source, env: NodeJS.ProcessEnv, video: boolean): AsyncGenerator<Row> {
  const { dir, file } = source;
  let page = 0;
  let tracks: Track[], duration: number;
  try {
    const probe = await command(dir, 'ffprobe', [...flags, '-show_entries',
      'stream=index,codec_type,duration,start_time:format=duration', '-of', 'json', file]);
    const data = JSON.parse(probe.stdout);
    tracks = data.streams;
    duration = Number(data.format?.duration);
    check(!probe.warnings && Array.isArray(tracks) && tracks.length > 0 && tracks.length <= 8,
      'Invalid media or too many tracks.');
  } catch (error) {
    yield row(source, ++page, 'audio-transcript', '', reason(error));
    if (video) yield row(source, ++page, 'video-visual', '', 'Video could not be decoded. Full visual review required.');
    return;
  }
  if (!tracks.some(t => t.codec_type === 'audio')) yield row(source, ++page, 'audio-transcript', '', 'No audio track detected.');
  if (video && !tracks.some(t => t.codec_type === 'video')) yield row(source, ++page, 'video-visual', '', 'No video track detected.');
  for (const track of tracks) {
    if (track.codec_type === 'audio') {
      try {
        for await (const clip of transcript(source, track, env.CLEO_EVIDENCE_WHISPER_MODEL))
          yield row(source, ++page, 'audio-transcript', clip.text, clip.blocked);
      } catch (error) { yield row(source, ++page, 'audio-transcript', 'Track ' + track.index, reason(error)); }
    } else if (track.codec_type === 'video') {
      const length = Number(track.duration) || duration;
      const count = Number.isFinite(length) && length > 0 ? Math.min(12, Math.ceil(length / 30)) : 1;
      const frame = join(dir, 'frame.png');
      for (let i = 0; i < count; i++) {
        const start = i === 0 ? 0 : Math.floor(i * length / count);
        const label = 'Track ' + track.index + ', requested frame at ' + timestamp(start) + '\n';
        try {
          await command(dir, 'ffmpeg', [...decode, '-ss', String(start), '-i', file, '-map', '0:' + track.index,
            '-frames:v', '1', '-vf', 'scale=1600:1600:force_original_aspect_ratio=decrease', '-threads', '1', frame]);
          const result = await ocr(dir, frame);
          yield row(source, ++page, 'video-frame-ocr', label + result.text, result.blocked);
        } catch (error) { yield row(source, ++page, 'video-frame-ocr', label, reason(error)); }
        finally { await rm(frame, { force: true }); }
      }
      yield row(source, ++page, 'video-visual', 'Track ' + track.index,
        'Only sampled frames were attempted. Inspect all video visuals, including the intervals between samples.');
    } else {
      yield row(source, ++page, 'media-track', 'Track ' + track.index, 'Additional media track requires manual review.');
    }
  }
}
