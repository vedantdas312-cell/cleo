import { animate } from 'animejs';
import { arc } from 'd3-shape';

const root = document.querySelector('[data-ownership-player]');
const find = selector => root.querySelector(selector);
const voice = find('[data-voice]'), pause = find('[data-pause]'), replay = find('[data-replay]');
const status = find('[data-status]');
const radios = [...root.querySelectorAll('.choice')];
const reduced = matchMedia('(prefers-reduced-motion: reduce)');
const deadline = Number(root.dataset.expires);
const segments = [...root.querySelectorAll('[data-count]')];
const counts = segments.map(segment => Number(segment.dataset.count));
const sector = arc().innerRadius(42.5).outerRadius(69.5);
const progress = { fraction: 0 };
const motion = animate(progress, { fraction: [0, 1], duration: 750, ease: 'outCubic', autoplay: false });

function draw(step, elapsed) {
  if (!segments.length) return;
  motion.seek(step === 2 || reduced.matches ? 750 : Math.min(750, elapsed));
  // Reveal the original holdings clockwise without renormalising the visible
  // fraction. Only the second sentence changes the denominator.
  const sweep = step === 0 ? progress.fraction * 2 * Math.PI : 2 * Math.PI;
  const values = [counts[0], counts[1], step === 0 ? 0 : counts[2] * progress.fraction];
  const total = values.reduce((a, b) => a + b);
  let angle = 0;
  segments.forEach((segment, i) => {
    const startAngle = Math.min(sweep, angle);
    angle += 2 * Math.PI * values[i] / total;
    segment.setAttribute('d', sector({ startAngle, endAngle: Math.min(sweep, angle) }) || '');
    segment.setAttribute('opacity', step === 0 && i === 1 ? '.7' : '1');
  });
  find('[data-still]').setAttribute('display', 'none');
}

let frame, context, source, controller;
let playing = false, paused = false, suspending = false, expired = false;
let opened = false, visible = false, autoplay = false, elapsed = 0, last;
const diagram = find('.chalk') || find('.experiment');
function inView() {
  // IntersectionObserver can lag behind a scroll by a frame.
  const box = diagram.getBoundingClientRect();
  return box.top < innerHeight && box.bottom > 0 && box.left < innerWidth && box.right > 0;
}
const preview = document.querySelector('meta[name="teya-preview"]');
const foreground = () => !preview && !document.prerendering && document.visibilityState === 'visible'
  && window.top === window && document.hasFocus();
const audible = () => foreground() && (!autoplay || (visible && inView()))
  && !paused && context.state === 'running' && Date.now() < deadline;
const clips = [];
let upcoming;
function show(step, clock) {
  cancelAnimationFrame(frame);
  radios[step ? 1 : 0].checked = true;
  root.dataset.step = String(step);
  const tick = () => {
    const elapsed = clock();
    draw(step, elapsed);
    if (step < 2 && elapsed < 750 && !reduced.matches && segments.length && !paused)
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
    body: JSON.stringify({cue}), credentials: 'omit', referrerPolicy: 'strict-origin', signal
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
  if (cue === 3) {
    stop();
    show(2, () => 750);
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
      if (!paused) play(cue + 1, signal);
      else resumeCue = cue + 1;
    };
    const start = context.currentTime;
    source.start(start);
    // Overlap one request with playback, never with previews or silent drawing.
    // Keep a failed attempt terminal instead of retrying at the cue boundary.
    if (cue < 2 && audible())
      upcoming = clip(cue + 1, signal).catch(() => null);
    // Keep an in-progress opening stroke intact when the first clip arrives.
    const offset = cue === 0 && root.dataset.step === '0' ? elapsed : 0;
    elapsed = 0;
    cueClock = () => offset + (context.currentTime - start) * 1000;
    show(cue, cueClock);
    pause.disabled = false;
    if (!paused) status.textContent = 'Step ' + (cue + 1) + ' of 3';
  } catch {
    if (!signal.aborted) unavailable();
  }
}

function unavailable() {
  mute();
  status.textContent = 'Voice unavailable. You can still compare both steps and check the calculation.';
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

async function start(automatic = false) {
  if (expired || suspending || !foreground()) return;
  if (Date.now() >= deadline) return expire();
  opened = true;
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
  runSilent();
  try {
    await unlock(automatic);
    if (signal.aborted) return;
    if (!audible()) return mute();
    // Audio focus can disappear even before the first clip is ready.
    // Abort the pending request or source and continue drawing silently.
    context.onstatechange = () => {
      if (!signal.aborted && !paused && context.state !== 'running') mute();
    };
    play(0, signal);
  } catch {
    if (!signal.aborted) mute();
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
      status.textContent = 'Step ' + (Number(root.dataset.step) + 1) + ' of 3';
    }
  } catch {
    if (!signal.aborted) unavailable();
  }
}

// This clock runs independently of browser permission and the first request.
let drawing = false;
function runSilent() {
  drawing = !reduced.matches && elapsed < 4900;
  last = undefined;
  if (drawing) silent(performance.now());
  else show(Number(root.dataset.step), () => 750);
}

function mute() {
  if (playing && cueClock) {
    const step = Number(root.dataset.step);
    elapsed = [0, 2600, 4900][step] + Math.min(750, cueClock());
  }
  stop();
  status.textContent = '';
  runSilent();
}

function silent(now) {
  if (!drawing || !visible || !foreground() || expired) return;
  const previous = elapsed;
  elapsed += last === undefined ? 0 : Math.max(0, now - last);
  last = now;
  const step = elapsed < 2600 ? 0 : elapsed < 4900 ? 1 : 2;
  if (Number(root.dataset.step) !== step) {
    radios[step ? 1 : 0].checked = true;
    root.dataset.step = String(step);
  }
  const start = step === 1 ? 2600 : 0;
  if (previous < start + 750 || step === 2) draw(step, elapsed - start);
  if (step < 2) frame = requestAnimationFrame(silent);
  else drawing = false;
}

function visibility(event) {
  last = undefined;
  if (Date.now() >= deadline) return expire();
  if (event?.type === 'pagehide' || event?.type === 'blur' || !foreground() || (autoplay && !visible)) {
    if (playing && !paused) togglePause();
    else if (!playing && controller) mute();
  } else if (visible && !opened && inView()) {
    start(true);
  } else if (visible && drawing) {
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(silent);
  }
}

function manual() {
  opened = true;
  stop();
  const start = performance.now();
  show(radios[0].checked ? 0 : 1, () => performance.now() - start);
  status.textContent = '';
}

let observer;
root.dataset.step = '0';
if (foreground()) draw(0, 0);
if ('IntersectionObserver' in window) {
  observer = new IntersectionObserver(([entry]) => {
    visible = entry.isIntersecting && entry.intersectionRatio > 0;
    visibility();
  });
  observer.observe(diagram);
} else {
  const checkView = () => { visible = inView(); visibility(); };
  window.addEventListener('scroll', checkView, { passive: true });
  window.addEventListener('resize', checkView);
  requestAnimationFrame(checkView);
}
voice.addEventListener('click', () => controller ? mute() : start());
replay.addEventListener('click', () => start());
pause.addEventListener('click', togglePause);
radios.forEach(radio => radio.addEventListener('change', manual));
document.addEventListener('visibilitychange', visibility);
document.addEventListener('prerenderingchange', visibility);
for (const name of ['pageshow', 'pagehide', 'focus', 'blur']) window.addEventListener(name, visibility);
find('.controls').hidden = Boolean(preview);
setTimeout(expire, Math.max(0, deadline - Date.now()));
