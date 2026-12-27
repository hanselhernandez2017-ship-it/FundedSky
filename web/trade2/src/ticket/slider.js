/* A slider driven by pointer events. The native range input is unreliable to drag on iPhone, so this one takes the whole
   44px row as its hit area (touch-action:none), jumps to where it is touched and follows the finger.
   slider(el, { min, max, step, label, ticks:[values], snap, text(v), onInput(v) }) -> { set(v), disable(bool) } */

export function slider(el, { min = 0, max = 100, step = 1, label = '', ticks = [], snap = 0, text = (v) => String(v), onInput }) {
  el.classList.add('tk-sl');
  el.innerHTML = '<div class="tk-slr" role="slider" tabindex="0" aria-label="' + label + '" aria-valuemin="' + min + '" aria-valuemax="' + max + '">'
    + '<div class="tk-slt"><i class="tk-slfill"></i>' + ticks.map((t) => '<i class="tk-sldot" data-at="' + t + '" style="left:' + pos(t) + '%"></i>').join('') + '<i class="tk-slth"><b class="tk-sltip" aria-hidden="true"></b></i></div></div>';
  const area = el.firstElementChild;
  const track = area.firstElementChild;
  const fill = track.querySelector('.tk-slfill');
  const thumb = track.querySelector('.tk-slth');
  const tip = thumb.firstElementChild;
  let value = min;
  let off = false;
  let drag = false;

  function pos(v) { return max > min ? (v - min) / (max - min) * 100 : 0; }

  function set(v) {
    value = Math.max(min, Math.min(max, v || 0));
    const p = pos(value) + '%';
    fill.style.width = p;
    thumb.style.left = p;
    area.setAttribute('aria-valuenow', String(value));
    area.setAttribute('aria-valuetext', text(value));
    tip.textContent = text(Math.round(value));
    const reach = thumb.offsetWidth / 2 + 6;
    const wide = track.clientWidth;
    track.querySelectorAll('.tk-sldot').forEach((d) => {
      const at = Number(d.dataset.at);
      const gap = Math.abs(pos(at) - pos(value)) / 100 * wide;
      d.classList.toggle('on', at <= value);
      d.classList.toggle('under', wide > 0 && gap < reach);
    });
  }

  function give(v) {
    const before = value;
    set(Math.round(v / step) * step);
    if (value !== before && onInput) onInput(value);
  }

  function at(x) {
    const r = track.getBoundingClientRect();
    let v = min + Math.max(0, Math.min(1, (x - r.left) / r.width)) * (max - min);
    const near = ticks.find((t) => Math.abs(t - v) <= snap);
    if (near != null) v = near;
    give(v);
  }

  area.addEventListener('pointerdown', (e) => {
    if (off || e.button) return;
    e.preventDefault();
    drag = true;
    area.classList.add('drag');
    area.focus({ preventScroll: true });
    try { area.setPointerCapture(e.pointerId); } catch (err) { /* synthetic pointer */ }
    at(e.clientX);
  });
  area.addEventListener('pointermove', (e) => { if (drag) at(e.clientX); });
  const end = () => { drag = false; area.classList.remove('drag'); };
  area.addEventListener('pointerup', end);
  area.addEventListener('pointercancel', end);
  area.addEventListener('keydown', (e) => {
    if (off) return;
    const big = (max - min) / 10;
    const d = { ArrowLeft: -step, ArrowDown: -step, ArrowRight: step, ArrowUp: step, PageDown: -big, PageUp: big, Home: min - max, End: max - min }[e.key];
    if (d == null) return;
    e.preventDefault();
    give(value + d);
  });
  set(min);
  return { set, disable(v) { off = !!v; area.setAttribute('aria-disabled', String(off)); area.tabIndex = off ? -1 : 0; } };
}
