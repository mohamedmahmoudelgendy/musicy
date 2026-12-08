import { isLiked } from './app-state.js';
import { isAlbumatyTrack, isCatalogTrack } from './catalog.js';
import { chooseOfflineAudio } from './offline-audio.js';
import { el } from './ui-elements.js';
import { icon } from './vendor-ui.js';

const EDGE_GAP = 8;
const TRIGGER = '[data-track-menu]';

export function createTrackContextMenu({ player, toggleLike, openPlaylistPicker }) {
  const triggers = new WeakMap();
  const menu = el('div', 'track-context-menu');
  menu.setAttribute('role', 'menu');
  menu.hidden = true;
  document.body.append(menu);
  let returnFocus;

  function attach(element, getTrack, options = {}) {
    element.dataset.trackMenu = '';
    triggers.set(element, { getTrack, ...options });
  }

  function close(restoreFocus = false) {
    if (menu.hidden) return;
    menu.hidden = true;
    menu.replaceChildren();
    if (restoreFocus && returnFocus?.isConnected) returnFocus.focus({ preventScroll: true });
    returnFocus = undefined;
  }

  function addAction(glyph, label, action) {
    const button = el('button', 'track-context-action', icon(glyph));
    button.append(label);
    button.type = 'button';
    button.tabIndex = -1;
    button.setAttribute('role', 'menuitem');
    button.addEventListener('click', () => {
      close(true);
      action();
    });
    menu.append(button);
  }

  function positionAt(x, y) {
    const { offsetWidth: width, offsetHeight: height } = menu;
    const clamp = (coordinate, size, available) => Math.max(EDGE_GAP, Math.min(coordinate, available - size - EDGE_GAP));
    menu.style.left = `${clamp(x, width, document.documentElement.clientWidth)}px`;
    menu.style.top = `${clamp(y, height, document.documentElement.clientHeight)}px`;
  }

  function open(event, keyboard = false) {
    const clicked = event.target instanceof Element ? event.target : null;
    const target = clicked?.closest(TRIGGER);
    const entry = triggers.get(target);
    const track = entry?.getTrack();
    if (!isCatalogTrack(track)) {
      close();
      return;
    }

    event.preventDefault();
    close();
    const surface = clicked.closest('dialog[open]') || document.body;
    if (menu.parentElement !== surface) surface.append(menu);
    returnFocus = clicked.closest('button:not(:disabled)') || target.querySelector('button:not(:disabled)');
    menu.setAttribute('aria-label', `Actions for ${track.title}`);
    addAction('play', 'Play now', entry.play || (() => player.playTrackImmediately(track)));
    addAction('queue-add', 'Add to queue', () => player.enqueueTrack(track, true));
    if (isCatalogTrack(track)) {
      addAction('playlist-add', 'Add to playlist', () => openPlaylistPicker(track));
      const liked = isLiked(track.id);
      addAction(liked ? 'check-circle' : 'heart', liked ? 'Remove from Liked Songs' : 'Save to Liked Songs', () => toggleLike(track));
    }
    if (isAlbumatyTrack(track) || track.sourceType === 'ytmusic') addAction('download','Save full audio offline',async()=>{
      const status=document.createElement('p'); status.className='account-sync-notice';
      status.setAttribute('role','status'); status.textContent='Saving '+track.title+'…'; document.body.append(status);
      try { const {downloadRecording}=await import('./device.js'); await downloadRecording(track); status.textContent='Saved offline · '+track.title; }
      catch(error){ status.textContent=error.message || 'Could not save this recording'; }
      setTimeout(()=>status.remove(),5000);
    });
    addAction('file-audio', 'Attach offline audio', () => chooseOfflineAudio(track));
    if (entry.remove) addAction('close', 'Remove from queue', entry.remove);

    menu.hidden = false;
    const anchor = (returnFocus || target).getBoundingClientRect();
    positionAt(keyboard ? anchor.left : event.clientX, keyboard ? anchor.bottom : event.clientY);
    menu.firstElementChild.focus({ preventScroll: true });
  }

  document.addEventListener('contextmenu', (event) => {
    if (menu.contains(event.target)) {
      event.preventDefault();
      return;
    }
    open(event, event.button !== 2 && event.clientX === 0 && event.clientY === 0);
  });
  document.addEventListener('keydown', (event) => {
    if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
      if (!menu.hidden && menu.contains(event.target)) {
        event.preventDefault();
        return;
      }
      open(event, true);
    }
  });
  menu.addEventListener('keydown', (event) => {
    if (event.key === 'Tab') {
      close(true);
      return;
    }
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      close(true);
      return;
    }
    if (event.code === 'Space') event.stopPropagation();

    const items = Array.from(menu.children);
    const index = items.indexOf(document.activeElement);
    const movement = {
      ArrowDown: (index + 1) % items.length,
      ArrowUp: (index + items.length - 1) % items.length,
      Home: 0,
      End: items.length - 1
    };
    if (!Object.hasOwn(movement, event.key)) return;
    event.preventDefault();
    items[movement[event.key]]?.focus();
  });

  document.addEventListener('pointerdown', (event) => {
    if (!menu.contains(event.target)) close();
  }, true);
  document.addEventListener('focusin', (event) => {
    if (!menu.contains(event.target)) close();
  });
  document.addEventListener('scroll', (event) => {
    if (!menu.contains(event.target)) close();
  }, true);
  window.addEventListener('resize', () => close());
  window.addEventListener('blur', () => close());

  return { attach };
}
