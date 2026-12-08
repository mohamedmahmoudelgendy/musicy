import { icon } from './vendor-ui.js';

export function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text instanceof Node) node.append(text);
  else if (text !== undefined && text !== null) node.textContent = text;
  return node;
}

export function iconButton(name, label, action, { className = 'icon-btn icon-action', filled = false } = {}) {
  const button = el('button', className, icon(name, { filled }));
  button.type = 'button';
  button.title = label;
  button.setAttribute('aria-label', label);
  if (action) button.addEventListener('click', action);
  return button;
}

export function sourceBadge(label) {
  const badge = el('wa-badge', 'source-badge', label);
  badge.setAttribute('pill', '');
  return badge;
}

export function visibleSourceLabel(label) {
  return label || '';
}

export function appendSourceBadge(container, label) {
  const visible = visibleSourceLabel(label);
  if (visible) container.append(sourceBadge(visible));
}

export function updateRangeFill(range) {
  const start = Number(range.min);
  const span = Number(range.max) - start;
  const fraction = span > 0 ? (range.valueAsNumber - start) / span : 0;
  range.style.setProperty('--range-progress', `${fraction * 100}%`);
}

export function appendArtwork(container, src) {
  if (!src) return;
  const artwork = el('img', 'track-artwork');
  artwork.alt = '';
  artwork.loading = 'lazy';
  artwork.decoding = 'async';
  artwork.addEventListener('error', () => artwork.remove(), { once: true });
  artwork.src = src;
  container.append(artwork);
}

export function formatTime(sec) {
  if (!Number.isFinite(sec) || sec < 0) return '0:00';
  const total = Math.floor(sec);
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${m}:${s.toString().padStart(2, '0')}`;
}

