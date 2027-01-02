import { icon } from './vendor-ui.js';
import { allowArtwork } from './network-policy.js';

const artworkImages = new WeakMap();
let artworkObserver;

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
  setArtworkImage(artwork, src);
  container.append(artwork);
}

export function setArtworkImage(image, source, fallback = '') {
  const sources = [...new Set([...(Array.isArray(source) ? source : [source]), fallback]
    .filter(value => typeof value === 'string' && value))];
  let state = artworkImages.get(image);
  if (!state) {
    state = { sources: [], failed: new Set(), visible: false };
    artworkImages.set(image, state);
    image.dataset.artworkSource = '';
    image.loading = 'lazy';
    image.decoding = 'async';
    image.addEventListener('error', () => {
      // Some image hosts do not allow canvas access. Render normally in that case.
      if (image.crossOrigin === 'anonymous') {
        const src = image.getAttribute('src');
        image.removeAttribute('crossorigin');
        if (src) { image.removeAttribute('src'); image.src = src; }
        return;
      }
      const failed = image.getAttribute('src');
      if (failed) state.failed.add(failed);
      applyArtworkImage(image, state);
    });
    if (typeof IntersectionObserver === 'function') {
      artworkObserver ||= new IntersectionObserver(entries => {
        for (const entry of entries) {
          const observed = artworkImages.get(entry.target);
          observed.visible = entry.isIntersecting;
          applyArtworkImage(entry.target, observed);
          if (!entry.target.isConnected) artworkObserver.unobserve(entry.target);
        }
      });
      artworkObserver.observe(image);
    }
  }
  if (sources.join('\n') !== state.sources.join('\n')) {
    state.sources = sources;
    state.failed.clear();
  }
  applyArtworkImage(image, state);
}

function applyArtworkImage(image, state) {
  const src = state.sources.find(source => !state.failed.has(source)
    && allowArtwork(source, undefined, { visible: state.visible }));
  if (src && image.getAttribute('src') !== src) {
    if (globalThis.window?.MusicyPlayback?.cacheArtwork && /^https?:/.test(src)) image.crossOrigin = 'anonymous';
    image.src = src;
  }
  else if (!src) image.removeAttribute('src');
  image.classList.toggle('artwork-empty', !src);
}

export function refreshArtworkImages() {
  for (const image of document.querySelectorAll('img[data-artwork-source]')) {
    applyArtworkImage(image, artworkImages.get(image));
  }
}

export function formatTime(sec) {
  if (!Number.isFinite(sec) || sec < 0) return '0:00';
  const total = Math.floor(sec);
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${m}:${s.toString().padStart(2, '0')}`;
}

