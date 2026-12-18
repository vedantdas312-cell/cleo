import { createBoard } from './board-draw.js';

const root = document.querySelector('[data-board-player]');
if (!root) throw new Error('Board player root is missing');

const find = selector => root.querySelector(selector);
const prompt = find('[data-start]');
const controls = find('.controls');
let waiting = false;
const voice = find('[data-voice]');
const pause = find('[data-pause]');
const replay = find('[data-replay]');
const status = find('[data-status]');
const caption = find('[data-caption]');
const svg = find('svg.chalk');
const scriptNode = find('[data-script]');
const preview = document.querySelector('meta[name="teya-preview"]');
const reduced = matchMedia('(prefers-reduced-motion: reduce)');
const deadline = Number(root.dataset.expires);

let board;
try { board = JSON.parse(scriptNode?.textContent || '{"beats":[]}'); } catch { board = { beats: [] }; }
const beats = Array.isArray(board.beats) ? board.beats : [];
const renderer = createBoard(svg, board);
const foreground = () => !preview && !document.prerendering && document.visibilityState === 'visible'
  && window.top === window && document.hasFocus();
const inView = () => { const r = svg.getBoundingClientRect();
  return r.top < innerHeight && r.bottom > 0 && r.left < innerWidth && r.right > 0; };
let frame, observer, context, source, controller;
let playing = false, paused = false, suspending = false, expired = false;
let opened = false, visible = false, autoplay = false, elapsed = 0, last;
const drawingTime = 2300;
const durations = beats.map(b => Math.max(3000, b.line.split(/\s+/).length * 375));
const starts = durations.map((_,i)=>durations.slice(0,i).reduce((a,b)=>a+b,0));
const end = starts.at(-1) + durations.at(-1);
const audible = () => foreground() && (!autoplay || (visible && inView()))
  && !paused && context.state === 'running' && Date.now() < deadline;
const clips = [];
let upcoming;
function draw(step, ms) {
  if (root.dataset.step !== String(step)) {
    root.dataset.step = String(step);
    caption.textContent = beats[step].line;
  }
  renderer.seek(step, reduced.matches ? Infinity : ms);
}

function show(step, clock) {
  cancelAnimationFrame(frame);
  const tick = () => {
    const ms = clock();
    draw(step, ms);
    if (ms < drawingTime && !paused && !reduced.matches)
      frame = requestAnimationFrame(tick);
  };
  tick();
}
function stop() {
  controller?.abort();
  controller = undefined;
  if (context) context.onstatechange = null;
  autoplay = false;
  upcoming = undefined;
  drawing = false;
  cancelAnimationFrame(frame);
  if (source) {
    source.onended = null;
    source.stop();
    source.disconnect();
    source = null;
  }
  playing = paused = false;
  voice.textContent = 'Unmute Teya (AI voice)';
  voice.disabled = suspending;
  pause.disabled = true;
  pause.textContent = 'Pause';
  replay.disabled = suspending || !clips.length;
}

function expire() {
  if (expired) return;
  expired = true;
  observer?.disconnect();
  stop();
  clips.length = 0;
  context?.close().catch(() => {});
  root.textContent = 'This example expired. Ask Teya for a fresh one.';
}

async function clip(cue, signal) {
  if (signal.aborted || !audible()) throw Error('Playback stopped');
  if (clips[cue]) return clips[cue];
  const response = await fetch(location.pathname + '/narration', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({cue}), credentials: location.pathname.startsWith('/walk/') ? 'same-origin' : 'omit', referrerPolicy: 'strict-origin', signal
  });
  if (signal.aborted) return;
  if (response.status === 410) { expire(); return; }
  if (!response.ok) throw Error('Unavailable');
  const buffer = await context.decodeAudioData(await response.arrayBuffer());
  if (!signal.aborted) clips[cue] = buffer;
  return buffer;
}

async function play(cue, signal) {
  if (signal.aborted) return;
  if (Date.now() >= deadline) return expire();
  if (paused) { resumeCue = cue; return; }
  if (!audible()) return mute();
  if (cue === beats.length) {
    stop();
    show(beats.length - 1, () => Infinity);
    status.textContent = 'Explanation complete.';
    return;
  }
  try {
    if (!clips[cue]) status.textContent = 'Loading step ' + (cue + 1) + '…';
    const buffer = await (upcoming ?? clip(cue, signal));
    if (signal.aborted) return;
    upcoming = undefined;
    if (!buffer) return unavailable();
    if (Date.now() >= deadline) return expire();
    if (paused) { resumeCue = cue; return; }
    if (!audible()) return mute();
    playing = true;
    drawing = false;
    source = context.createBufferSource();
    source.buffer = buffer;
    source.connect(context.destination);
    source.onended = () => {
      source.disconnect();
      source = null;
      cancelAnimationFrame(frame);
      draw(cue, Infinity);
      if (!paused) play(cue + 1, signal);
      else resumeCue = cue + 1;
    };
    const start = context.currentTime;
    source.start(start);
    // Overlap one request with playback, never with previews or silent drawing.
    // Keep a failed attempt terminal instead of retrying at the cue boundary.
    if (cue + 1 < beats.length && audible())
      upcoming = clip(cue + 1, signal).catch(() => null);
    // Keep an in-progress opening stroke intact when the first clip arrives.
    const offset = cue === 0 && root.dataset.step === '0' ? elapsed : 0;
    elapsed = 0;
    cueClock = () => offset + (context.currentTime - start) * Math.max(1000, drawingTime / buffer.duration);
    show(cue, cueClock);
    pause.disabled = false;
    if (!paused) status.textContent = 'Step ' + (cue + 1) + ' of ' + beats.length;
  } catch {
    if (!signal.aborted) unavailable();
  }
}

function unavailable() {
  mute();
  status.textContent = 'Voice unavailable. The drawing will continue silently.';
}

let resumeCue, cueClock;
async function unlock(automatic) {
  context ??= new AudioContext();
  if (context.state === 'running') return;
  // A policy-blocked resume can stay pending indefinitely. Don't queue it
  // on open: a later unrelated gesture must never turn narration on.
  const timeout = new Promise(resolve => setTimeout(resolve, automatic ? 350 : 500));
  if (!automatic) return Promise.race([context.resume(), timeout]);
  // Give a permitted but still starting device one bounded window. Once
  // Unmute appears, no later state change may start speech on its own.
  const startup = new AbortController();
  const ready = new Promise(resolve => {
    context.addEventListener('statechange', () => {
      if (context.state === 'running') resolve();
    }, { signal: startup.signal });
  });
  await Promise.race([ready, timeout]);
  startup.abort();
}

function requestTap() {
  stop();
  waiting = true;
  prompt.hidden = false;
  controls.hidden = true;
  status.textContent = '';
}

async function start(automatic = false) {
  if (expired || suspending || !foreground()) return;
  if (Date.now() >= deadline) return expire();
  opened = true;
  waiting = false;
  prompt.hidden = true;
  stop();
  autoplay = automatic;
  controller = new AbortController();
  const { signal } = controller;
  resumeCue = undefined;
  cueClock = undefined;
  voice.textContent = 'Mute Teya (AI voice)';
  replay.disabled = true;
  status.textContent = '';
  elapsed = 0;
  renderer.reset();
  delete root.dataset.step;
  caption.textContent = '';
  try {
    await unlock(automatic);
    if (signal.aborted) return;
    if (automatic && !audible()) return requestTap();
    controls.hidden = false;
    if (!audible()) return unavailable();
    // Draw with the first audio frame. Continue silently if audio focus is lost.
    context.onstatechange = () => {
      if (!signal.aborted && !paused && context.state !== 'running') mute();
    };
    play(0, signal);
  } catch {
    if (!signal.aborted) {
      if (automatic) return requestTap();
      controls.hidden = false;
      unavailable();
    }
  }
}

async function togglePause() {
  if (!playing || (paused && !foreground())) return;
  if (Date.now() >= deadline) return expire();
  const { signal } = controller;
  paused = !paused;
  if (!paused) autoplay = false; // Explicit Resume, possibly below the diagram.
  pause.textContent = paused ? 'Resume' : 'Pause';
  status.textContent = paused ? 'Paused.' : 'Resuming…';
  try {
    if (paused) {
      // Don't offer Resume until suspend settles. That keeps resume() in
      // the actual button gesture even after a rapid background/return.
      pause.disabled = true;
      suspending = true;
      try {
        await context.suspend();
      } finally {
        suspending = false;
        // Mute and the manual step controls can stop this session during
        // suspend. Only then do Unmute and Replay become start paths.
        if (signal.aborted && !expired) {
          voice.disabled = false;
          replay.disabled = !clips.length;
        }
      }
      if (!signal.aborted) pause.disabled = false;
      return;
    }
    await unlock(false);
    if (signal.aborted || paused) return;
    if (!audible()) return mute();
    if (resumeCue !== undefined) {
      const next = resumeCue;
      resumeCue = undefined;
      play(next, signal);
    } else if (source) {
      show(Number(root.dataset.step), cueClock);
      status.textContent = 'Step ' + (Number(root.dataset.step) + 1) + ' of ' + beats.length;
    }
  } catch {
    if (!signal.aborted) unavailable();
  }
}
let drawing = false;
function runSilent() {
  drawing = true;
  last = undefined;
  silent(performance.now());
}
function mute() {
  controls.hidden = false;
  if (playing && cueClock) elapsed = starts[Number(root.dataset.step)] + Math.min(drawingTime, cueClock());
  stop();
  status.textContent = '';
  runSilent();
}
function silent(now) {
  if (!drawing || !visible || !foreground() || expired) return;
  elapsed += last === undefined ? 0 : Math.max(0, now - last);
  last = now;
  // While audio is starting, draw the first sentence only. Never outrun or rewind speech.
  if (controller) elapsed = Math.min(elapsed, drawingTime);
  const step = starts.findLastIndex(t=>t<=elapsed);
  draw(step, elapsed - starts[step]);
  if (elapsed < end) frame = requestAnimationFrame(silent);
  else {
    drawing = false;
    replay.disabled = false;
    status.textContent = 'Explanation complete.';
  }
}
function visibility(event) {
  last = undefined;
  if (Date.now() >= deadline) return expire();
  if (event?.type === 'pagehide' || event?.type === 'blur' || !foreground() || (autoplay && !visible)) {
    if (playing && !paused) togglePause();
    else if (!playing && controller) {
      if (autoplay && controls.hidden) requestTap();
      else mute();
    }
  } else if (visible && !opened && inView()) {
    start(true);
  } else if (visible && drawing) {
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(silent);
  }
}
renderer.reset();
if ('IntersectionObserver' in window) {
  observer = new IntersectionObserver(([entry]) => {
    visible = entry.isIntersecting && entry.intersectionRatio > 0;
    visibility();
  });
  observer.observe(svg);
} else {
  const checkView = () => { visible = inView(); visibility(); };
  window.addEventListener('scroll', checkView, { passive: true });
  window.addEventListener('resize', checkView);
  requestAnimationFrame(checkView);
}
function trustedControl(event) {
  return event.isTrusted && !expired && !controls.hidden && !event.currentTarget.disabled;
}
voice.addEventListener('click', event => {
  if (trustedControl(event)) controller ? mute() : start();
});
replay.addEventListener('click', event => {
  if (!trustedControl(event)) return;
  if (clips.length === beats.length) return start();
  stop(); elapsed = 0; status.textContent = ''; runSilent();
});
pause.addEventListener('click', event => {
  if (trustedControl(event)) togglePause();
});

document.addEventListener('visibilitychange', visibility);
document.addEventListener('prerenderingchange', visibility);
for (const name of ['pageshow', 'pagehide', 'focus', 'blur']) window.addEventListener(name, visibility);
// A native button handles keyboard and assistive activation. Accept a tap
// elsewhere too, but never start speech from transcript navigation or scripts.
document.addEventListener('click', event => {
  const checking = autoplay && controls.hidden && controller;
  if (!event.isTrusted || expired || !(waiting || checking) || !foreground() || !visible || !inView()) return;
  if (!prompt.contains(event.target) && event.target.closest('details,button,a,input,select,textarea')) return;
  if (event.detail === 0 && prompt.contains(event.target)) root.focus({preventScroll:true});
  start();
});
setTimeout(expire, Math.max(0, deadline - Date.now()));
