/* Focus Generator — Web Audio engine
 * Three independent layers mixed into one master gain:
 *   1. Noise   — white / pink / brown, generated into a looping buffer
 *   2. Pulse   — carrier tone amplitude-modulated by an LFO (40 Hz "gamma" by default)
 *   3. Binaural — two detuned oscillators panned hard L/R (needs headphones)
 * No backend, no dependencies. */

const AC = window.AudioContext || window.webkitAudioContext;

const state = {
  ctx: null,
  master: null,
  playing: false,
  noiseType: 'pink',
  nodes: { noise: null, pulse: null, binaural: null },
  timerId: null,
  timerEnd: 0,
};

const $ = (id) => document.getElementById(id);
const clamp01 = (v) => Math.max(0, Math.min(1, v));
const vol = (pct) => clamp01(pct / 100);

/* ---------- Noise buffer generation ---------- */
function makeNoiseBuffer(ctx, type) {
  const seconds = 4;
  const len = ctx.sampleRate * seconds;
  const buf = ctx.createBuffer(1, len, ctx.sampleRate);
  const d = buf.getChannelData(0);

  if (type === 'white') {
    for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
  } else if (type === 'pink') {
    // Paul Kellet's refined pink-noise filter
    let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;
    for (let i = 0; i < len; i++) {
      const w = Math.random() * 2 - 1;
      b0 = 0.99886 * b0 + w * 0.0555179;
      b1 = 0.99332 * b1 + w * 0.0750759;
      b2 = 0.96900 * b2 + w * 0.1538520;
      b3 = 0.86650 * b3 + w * 0.3104856;
      b4 = 0.55000 * b4 + w * 0.5329522;
      b5 = -0.7616 * b5 - w * 0.0168980;
      d[i] = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + w * 0.5362) * 0.11;
      b6 = w * 0.115926;
    }
  } else { // brown
    let last = 0;
    for (let i = 0; i < len; i++) {
      const w = Math.random() * 2 - 1;
      last = (last + 0.02 * w) / 1.02;
      d[i] = last * 3.5;
    }
  }
  return buf;
}

/* ---------- Layer builders ---------- */
function buildNoise(ctx, dest) {
  const src = ctx.createBufferSource();
  src.buffer = makeNoiseBuffer(ctx, state.noiseType);
  src.loop = true;
  const gain = ctx.createGain();
  gain.gain.value = vol(+$('noiseVol').value);
  src.connect(gain).connect(dest);
  src.start();
  return { src, gain };
}

function buildPulse(ctx, dest) {
  const carrier = ctx.createOscillator();
  carrier.type = 'sine';
  carrier.frequency.value = +$('carrierFreq').value;

  // amplitude modulation: modGain.gain oscillates 0..1 at the pulse frequency
  const modGain = ctx.createGain();
  modGain.gain.value = 0.5;
  const lfo = ctx.createOscillator();
  lfo.type = 'sine';
  lfo.frequency.value = +$('pulseFreq').value;
  const lfoDepth = ctx.createGain();
  lfoDepth.gain.value = 0.5;
  lfo.connect(lfoDepth).connect(modGain.gain);

  const gain = ctx.createGain();
  gain.gain.value = vol(+$('pulseVol').value);

  carrier.connect(modGain).connect(gain).connect(dest);
  carrier.start();
  lfo.start();
  return { carrier, lfo, gain };
}

function buildBinaural(ctx, dest) {
  const beat = +$('beatFreq').value;
  const c = +$('binCarrier').value;
  const gain = ctx.createGain();
  gain.gain.value = vol(+$('binVol').value);

  const left = ctx.createOscillator();
  const right = ctx.createOscillator();
  left.type = right.type = 'sine';
  left.frequency.value = c - beat / 2;
  right.frequency.value = c + beat / 2;

  const panL = ctx.createStereoPanner ? ctx.createStereoPanner() : null;
  const panR = ctx.createStereoPanner ? ctx.createStereoPanner() : null;
  if (panL && panR) {
    panL.pan.value = -1; panR.pan.value = 1;
    left.connect(panL).connect(gain);
    right.connect(panR).connect(gain);
  } else {
    const merger = ctx.createChannelMerger(2);
    left.connect(merger, 0, 0);
    right.connect(merger, 0, 1);
    merger.connect(gain);
  }
  gain.connect(dest);
  left.start(); right.start();
  return { left, right, gain };
}

/* ---------- Engine control ---------- */
function ensureCtx() {
  if (!state.ctx) {
    state.ctx = new AC();
    state.master = state.ctx.createGain();
    state.master.gain.value = vol(+$('masterVol').value);
    state.master.connect(state.ctx.destination);
  }
  if (state.ctx.state === 'suspended') state.ctx.resume();
}

function syncLayer(name, isOn, builder) {
  const cur = state.nodes[name];
  if (isOn && !cur && state.playing) {
    state.nodes[name] = builder(state.ctx, state.master);
  } else if (!isOn && cur) {
    stopLayer(name);
  }
}

function stopLayer(name) {
  const n = state.nodes[name];
  if (!n) return;
  // ramp down then stop sources
  const t = state.ctx.currentTime;
  try { n.gain.gain.setTargetAtTime(0, t, 0.05); } catch (e) {}
  setTimeout(() => {
    ['src', 'carrier', 'lfo', 'left', 'right'].forEach((k) => {
      if (n[k]) { try { n[k].stop(); } catch (e) {} }
    });
  }, 120);
  state.nodes[name] = null;
}

function startAll() {
  ensureCtx();
  state.playing = true;
  syncLayer('noise', $('noiseOn').checked, buildNoise);
  syncLayer('pulse', $('pulseOn').checked, buildPulse);
  syncLayer('binaural', $('binOn').checked, buildBinaural);
}

function stopAll() {
  state.playing = false;
  ['noise', 'pulse', 'binaural'].forEach(stopLayer);
}

function togglePlay() {
  if (state.playing) {
    stopAll();
    setPlayUI(false);
    clearTimer();
  } else {
    startAll();
    setPlayUI(true);
    startTimer();
  }
}

function setPlayUI(on) {
  const btn = $('playBtn');
  btn.classList.toggle('on', on);
  btn.setAttribute('aria-pressed', String(on));
  btn.querySelector('.ico').textContent = on ? '⏸' : '▶';
  btn.querySelector('.label').textContent = on ? 'Стоп' : 'Запустить';
}

/* ---------- Timer ---------- */
function clearTimer() {
  if (state.timerId) { clearInterval(state.timerId); state.timerId = null; }
  $('timerLeft').textContent = '';
}
function startTimer() {
  clearTimer();
  const secs = +$('timerSel').value;
  if (!secs) return;
  state.timerEnd = Date.now() + secs * 1000;
  tickTimer();
  state.timerId = setInterval(tickTimer, 1000);
}
function tickTimer() {
  const left = Math.round((state.timerEnd - Date.now()) / 1000);
  if (left <= 0) { togglePlay(); return; }
  const m = Math.floor(left / 60), s = left % 60;
  $('timerLeft').textContent = `${m}:${String(s).padStart(2, '0')}`;
}

/* ---------- Live parameter updates ---------- */
function liveGain(name, pct) {
  const n = state.nodes[name];
  if (n) n.gain.gain.setTargetAtTime(vol(pct), state.ctx.currentTime, 0.03);
}
function liveFreq(node, param, value) {
  if (node) node[param].setTargetAtTime(value, state.ctx.currentTime, 0.03);
}

/* ---------- Wiring ---------- */
function bindRange(id, outId, fmt, onChange) {
  const el = $(id), out = $(outId);
  const update = () => { out.textContent = fmt(+el.value); onChange && onChange(+el.value); };
  el.addEventListener('input', update);
  update();
}

function setLayerVisual(name, on) {
  document.querySelector(`.layer[data-layer="${name}"]`).classList.toggle('on', on);
}

const PRESETS = {
  deep:  { noise: ['brown', 45], pulse: [40, 200, 35], bin: null, master: 45 },
  alpha: { noise: null,          pulse: null,           bin: [10, 220, 35], master: 45 },
  noise: { noise: ['pink', 55],  pulse: null,           bin: null, master: 45 },
  flow:  { noise: ['pink', 40],  pulse: [40, 180, 30],  bin: null, master: 50 },
};

function applyPreset(name) {
  const p = PRESETS[name];
  if (!p) return;

  // noise
  $('noiseOn').checked = !!p.noise;
  if (p.noise) { setNoiseType(p.noise[0]); $('noiseVol').value = p.noise[1]; }
  // pulse
  $('pulseOn').checked = !!p.pulse;
  if (p.pulse) { $('pulseFreq').value = p.pulse[0]; $('carrierFreq').value = p.pulse[1]; $('pulseVol').value = p.pulse[2]; }
  // binaural
  $('binOn').checked = !!p.bin;
  if (p.bin) { $('beatFreq').value = p.bin[0]; $('binCarrier').value = p.bin[1]; $('binVol').value = p.bin[2]; }

  $('masterVol').value = p.master;

  // refresh all outputs + visuals
  document.querySelectorAll('input[type=range]').forEach((el) => el.dispatchEvent(new Event('input')));
  ['noise', 'pulse', 'binaural'].forEach((n) => {
    const on = $({ noise: 'noiseOn', pulse: 'pulseOn', binaural: 'binOn' }[n]).checked;
    setLayerVisual(n, on);
  });
  document.querySelectorAll('.preset').forEach((b) => b.classList.toggle('active', b.dataset.preset === name));

  if (state.playing) {
    startAll(); // sync layers on/off
    // also push current slider values into running nodes
    refreshRunningParams();
  }
}

function setNoiseType(type) {
  state.noiseType = type;
  document.querySelectorAll('.segbtn').forEach((b) => b.classList.toggle('active', b.dataset.noise === type));
  // rebuild noise buffer live if running
  if (state.playing && state.nodes.noise) {
    stopLayer('noise');
    if ($('noiseOn').checked) state.nodes.noise = buildNoise(state.ctx, state.master);
  }
}

function refreshRunningParams() {
  liveGain('noise', +$('noiseVol').value);
  liveGain('pulse', +$('pulseVol').value);
  liveGain('binaural', +$('binVol').value);
  if (state.nodes.pulse) {
    liveFreq(state.nodes.pulse.carrier, 'frequency', +$('carrierFreq').value);
    liveFreq(state.nodes.pulse.lfo, 'frequency', +$('pulseFreq').value);
  }
  if (state.nodes.binaural) {
    const beat = +$('beatFreq').value, c = +$('binCarrier').value;
    liveFreq(state.nodes.binaural.left, 'frequency', c - beat / 2);
    liveFreq(state.nodes.binaural.right, 'frequency', c + beat / 2);
  }
}

function init() {
  $('playBtn').addEventListener('click', togglePlay);

  // master + sliders
  bindRange('masterVol', 'masterVal', (v) => `${v}%`, (v) => {
    if (state.master) state.master.gain.setTargetAtTime(vol(v), state.ctx.currentTime, 0.03);
  });
  bindRange('noiseVol', 'noiseVal', (v) => `${v}%`, (v) => liveGain('noise', v));
  bindRange('pulseFreq', 'pulseFreqVal', (v) => `${v} Гц`, () => state.nodes.pulse && liveFreq(state.nodes.pulse.lfo, 'frequency', +$('pulseFreq').value));
  bindRange('carrierFreq', 'carrierVal', (v) => `${v} Гц`, () => state.nodes.pulse && liveFreq(state.nodes.pulse.carrier, 'frequency', +$('carrierFreq').value));
  bindRange('pulseVol', 'pulseVal', (v) => `${v}%`, (v) => liveGain('pulse', v));
  bindRange('beatFreq', 'beatVal', (v) => `${v} Гц`, refreshBinaural);
  bindRange('binCarrier', 'binCarrierVal', (v) => `${v} Гц`, refreshBinaural);
  bindRange('binVol', 'binVal', (v) => `${v}%`, (v) => liveGain('binaural', v));

  // noise type segmented
  document.querySelectorAll('.segbtn').forEach((b) =>
    b.addEventListener('click', () => setNoiseType(b.dataset.noise)));

  // layer switches
  const switches = { noise: 'noiseOn', pulse: 'pulseOn', binaural: 'binOn' };
  Object.entries(switches).forEach(([layer, id]) => {
    $(id).addEventListener('change', (e) => {
      setLayerVisual(layer, e.target.checked);
      const builder = { noise: buildNoise, pulse: buildPulse, binaural: buildBinaural }[layer];
      if (state.playing) syncLayer(layer, e.target.checked, builder);
    });
  });

  // presets
  document.querySelectorAll('.preset').forEach((b) =>
    b.addEventListener('click', () => applyPreset(b.dataset.preset)));

  // start with a sensible default selected
  applyPreset('deep');
  setPlayUI(false);
}

function refreshBinaural() {
  if (!state.nodes.binaural) return;
  const beat = +$('beatFreq').value, c = +$('binCarrier').value;
  liveFreq(state.nodes.binaural.left, 'frequency', c - beat / 2);
  liveFreq(state.nodes.binaural.right, 'frequency', c + beat / 2);
}

document.addEventListener('DOMContentLoaded', init);
