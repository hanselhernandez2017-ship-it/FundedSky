/* Short synthesized tones (WebAudio, no audio files). A browser only lets a page make sound after the trader has touched it,
   so the context is made (and woken again, iOS puts it to sleep) on a pointer press or a key; before that play() is silent. */

/* [frequency Hz, start s, length s] */
const TONES = {
  fill: { type: 'sine', notes: [[660, 0, 0.07], [880, 0.07, 0.11]] },
  tp: { type: 'sine', notes: [[660, 0, 0.08], [880, 0.08, 0.08], [1320, 0.16, 0.16]] },
  sl: { type: 'sine', notes: [[523, 0, 0.1], [392, 0.11, 0.18]] },
  alert: { type: 'sine', notes: [[988, 0, 0.09], [988, 0.16, 0.14]] },
  warning: { type: 'triangle', notes: [[330, 0, 0.14], [330, 0.2, 0.14], [277, 0.4, 0.2]] }
};
const LOUD = 0.07;

let ac = null;

export function initSound() {
  const Ctx = window.AudioContext || window.webkitAudioContext;
  if (!Ctx) return () => {};
  const unlock = () => {
    try {
      if (!ac) ac = new Ctx();
      if (ac.state !== 'running') ac.resume().catch(() => {});
    } catch (e) { ac = null; }
  };
  const ev = ['pointerdown', 'pointerup', 'touchend', 'keydown'];
  ev.forEach((t) => addEventListener(t, unlock, { capture: true, passive: true }));
  return () => ev.forEach((t) => removeEventListener(t, unlock, { capture: true }));
}

export function playSound(name) {
  const t = TONES[name];
  if (!t || !ac || ac.state !== 'running') return;
  try {
    for (const [freq, at, len] of t.notes) {
      const osc = ac.createOscillator();
      const gain = ac.createGain();
      const from = ac.currentTime + 0.01 + at;
      osc.type = t.type;
      osc.frequency.value = freq;
      gain.gain.setValueAtTime(0.0001, from);
      gain.gain.exponentialRampToValueAtTime(LOUD, from + 0.012);
      gain.gain.exponentialRampToValueAtTime(0.0001, from + len);
      osc.connect(gain).connect(ac.destination);
      osc.start(from);
      osc.stop(from + len + 0.02);
    }
  } catch (e) { /* no sound is never an error */ }
}
