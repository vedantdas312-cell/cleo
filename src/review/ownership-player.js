import { animate } from 'animejs';
import { arc } from 'd3-shape';

const root = document.querySelector('[data-ownership-player]');
const find = selector => root.querySelector(selector);
const hear = find('[data-hear]'), pause = find('[data-pause]'), replay = find('[data-replay]');
const status = find('[data-status]');
const radios = [...root.querySelectorAll('.choice')];
const reduced = matchMedia('(prefers-reduced-motion: reduce)');
const deadline = Number(root.dataset.expires);
const segments = [...root.querySelectorAll('[data-count]')];
const counts = segments.map(segment => Number(segment.dataset.count));
const sector = arc().innerRadius(42.5).outerRadius(69.5);
const progress = { issue: 0 };
const motion = animate(progress, { issue: [0, 1], duration: 750, ease: 'outCubic', autoplay: false });

function draw(step, elapsed) {
  if (!segments.length) return;
  motion.seek(step === 0 ? 0 : step === 2 || reduced.matches ? 750 : Math.min(750, elapsed));
  const values = [counts[0], counts[1], counts[2] * progress.issue];
  const total = values.reduce((a, b) => a + b);
  let angle = 0;
  segments.forEach((segment, i) => {
    const startAngle = angle;
    angle += 2 * Math.PI * values[i] / total;
    segment.setAttribute('d', sector({ startAngle, endAngle: angle }) || '');
    segment.setAttribute('opacity', step === 0 && i === 1 ? '.7' : '1');
  });
  find('[data-still]').setAttribute('display', 'none');
}

let frame, observer, context, source, controller;
let playing = false, paused = false, expired = false;
const clips = [];
let upcoming;
function show(step, clock) {
  cancelAnimationFrame(frame);
  radios[step ? 1 : 0].checked = true;
  root.dataset.step = String(step);
  const tick = () => {
    const elapsed = clock();
    draw(step, elapsed);
    if (step === 1 && elapsed < 750 && !reduced.matches && segments.length)
      frame = requestAnimationFrame(tick);
  };
  tick();
}

function stop() {
  observer?.disconnect();
  observer = undefined;
  controller?.abort();
  upcoming = undefined;
  cancelAnimationFrame(frame);
  if (source) {
    source.onended = null;
    source.stop();
    source.disconnect();
    source = null;
  }
  playing = paused = false;
  hear.disabled = false;
  pause.disabled = true;
  pause.textContent = 'Pause';
  replay.disabled = !clips.length;
}

function expire() {
  if (expired) return;
  expired = true;
  stop();
  clips.length = 0;
  context?.close().catch(() => {});
  root.textContent = 'This example expired. Ask Teya for a fresh one.';
}

async function clip(cue, signal) {
  if (clips[cue]) return clips[cue];
  const response = await fetch(location.pathname + '/narration', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({cue}), credentials: 'omit', referrerPolicy: 'strict-origin', signal
  });
  if (response.status === 410) { expire(); return; }
  if (!response.ok) throw Error('Unavailable');
  const buffer = await context.decodeAudioData(await response.arrayBuffer());
  if (!signal.aborted) clips[cue] = buffer;
  return buffer;
}

async function play(cue, signal) {
  if (signal.aborted) return;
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
    if (cue < 2 && !paused && !document.hidden)
      upcoming = clip(cue + 1, signal).catch(() => null);
    show(cue, () => (context.currentTime - start) * 1000);
    pause.disabled = false;
    if (!paused) status.textContent = 'Step ' + (cue + 1) + ' of 3';
  } catch {
    if (!signal.aborted) unavailable();
  }
}

function unavailable() {
  stop();
  show(2, () => 750);
  status.textContent = 'Voice unavailable. You can still compare both steps and check the calculation.';
}

let resumeCue;
async function start() {
  if (expired || document.hidden) return;
  if (Date.now() >= deadline) return expire();
  stop();
  controller = new AbortController();
  const { signal } = controller;
  playing = true;
  resumeCue = undefined;
  hear.disabled = replay.disabled = true;
  show(0, () => 0);
  try {
    context ??= new AudioContext();
    await context.resume();
    if (!signal.aborted) play(0, signal);
  } catch {
    if (!signal.aborted) unavailable();
  }
}

async function togglePause() {
  if (!playing) return;
  const { signal } = controller;
  paused = !paused;
  pause.textContent = paused ? 'Resume' : 'Pause';
  status.textContent = paused ? 'Paused.' : 'Resuming…';
  try {
    if (paused) return await context.suspend();
    await context.resume();
    if (signal.aborted || paused) return;
    if (resumeCue !== undefined) {
      const next = resumeCue;
      resumeCue = undefined;
      play(next, signal);
    } else if (source) status.textContent = 'Step ' + (Number(root.dataset.step) + 1) + ' of 3';
  } catch {
    if (!signal.aborted) unavailable();
  }
}

// Silent teaching starts only while the reader can see the diagram.
let visible = false, elapsed = 0, last;
function silent(now) {
  if (!visible || document.hidden || expired || playing) return;
  elapsed += last === undefined ? 0 : now - last;
  last = now;
  const step = elapsed < 2600 ? 0 : elapsed < 4900 ? 1 : 2;
  if (Number(root.dataset.step) !== step) show(step, () => 750);
  if (step === 1) draw(1, elapsed - 2600);
  if (step < 2) frame = requestAnimationFrame(silent);
  else { observer?.disconnect(); observer = undefined; }
}
function visibility() {
  last = undefined;
  if (Date.now() >= deadline) return expire();
  if (document.hidden && playing) {
    if (!source) {
      stop();
      status.textContent = 'Playback stopped. Tap Hear Teya to start again.';
    } else if (!paused) togglePause();
  } else if (!document.hidden && visible && !playing && observer) {
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(silent);
  }
}

function manual() {
  stop();
  const start = performance.now();
  show(radios[0].checked ? 0 : 1, () => performance.now() - start);
  status.textContent = '';
}

show(0, () => 0);
if ('IntersectionObserver' in window && !reduced.matches) {
  observer = new IntersectionObserver(([entry]) => {
    visible = entry.isIntersecting;
    visibility();
  }, { threshold: .5 });
  observer.observe(find('.chalk') || find('.experiment'));
}
hear.addEventListener('click', start);
replay.addEventListener('click', start);
pause.addEventListener('click', togglePause);
radios.forEach(radio => radio.addEventListener('change', manual));
document.addEventListener('visibilitychange', visibility);
window.addEventListener('pageshow', () => { if (Date.now() >= deadline) expire(); });
find('.controls').hidden = false;
setTimeout(expire, Math.max(0, deadline - Date.now()));
