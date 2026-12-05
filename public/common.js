/* Shared client helpers. Everything user-supplied is inserted via textContent (no innerHTML). */
const SHAPE_PATHS = [
  'M16 4 L30 28 H2 Z', // triangle
  'M16 2 L30 16 L16 30 L2 16 Z', // diamond
  'M16 3 a13 13 0 1 0 0.01 0 Z', // circle
  'M4 4 H28 V28 H4 Z', // square
];

function shapeIcon(i) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 32 32');
  svg.setAttribute('aria-hidden', 'true');
  const p = document.createElementNS(ns, 'path');
  p.setAttribute('d', SHAPE_PATHS[i]);
  svg.appendChild(p);
  return svg;
}

function el(tag, attrs, ...kids) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (k === 'class') node.className = v;
    else if (k === 'text') node.textContent = v;
    else if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
    else if (v !== false && v != null) node.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat()) if (kid != null) node.append(kid);
  return node;
}

function header(meta) {
  return el(
    'div',
    { class: 'header' },
    el('div', { class: 'logo' }, 'IBM ', el('span', { text: 'Quiz' })),
    el('div', { class: 'spacer' }),
    el('div', { class: 'meta', id: 'hdr-meta', text: meta || '' }),
  );
}

function setMeta(text) {
  const m = document.getElementById('hdr-meta');
  if (m) m.textContent = text;
}

/** Drives a countdown bar/clock from a server-supplied remaining time. */
function runTimer({ remainingMs, limitMs, bar, clock, onTick }) {
  const t0 = performance.now();
  let raf = 0;
  let stopped = false;
  const tick = () => {
    if (stopped) return;
    const left = Math.max(0, remainingMs - (performance.now() - t0));
    if (bar) {
      bar.firstElementChild.style.transform = `scaleX(${left / limitMs})`;
      bar.classList.toggle('low', left < 5000);
    }
    if (clock) clock.textContent = String(Math.ceil(left / 1000));
    if (onTick) onTick(left);
    if (left > 0) raf = requestAnimationFrame(tick);
  };
  tick();
  return () => {
    stopped = true;
    cancelAnimationFrame(raf);
  };
}

function timerBar() {
  return el('div', { class: 'timerbar', role: 'presentation' }, el('i'));
}
