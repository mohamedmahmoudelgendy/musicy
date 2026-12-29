import { isLiked } from './app-state.js';
import { isCatalogTrack } from './catalog.js';
import { createDeviceEditor } from './device-editor.js';
import { chooseOfflineAudio } from './offline-audio.js';
import { el } from './ui-elements.js';
import { catalogStore } from './catalog-store.js';
import { setInterfaceMessage, translate } from './interface-preferences.js';
import { icon } from './vendor-ui.js';

const EDGE_GAP = 8;
const TRIGGER = '[data-track-menu]';

export function createTrackContextMenu({ player, toggleLike, openPlaylistPicker }) {
  const triggers = new WeakMap();
  const deviceEditor = createDeviceEditor();
  const menu = el('div', 'track-context-menu');
  menu.setAttribute('role', 'menu');
  menu.hidden = true;
  document.body.append(menu);
  let returnFocus;
  let preparingLocal = false;
  const localStatus = el('p', 'account-sync-notice');
  localStatus.setAttribute('role', 'status');
  localStatus.hidden = true;
  document.body.append(localStatus);
  let statusTimer;

  function announceLocal(message) {
    clearTimeout(statusTimer);
    setInterfaceMessage(localStatus, message);
    localStatus.hidden = false;
    statusTimer = setTimeout(() => { localStatus.hidden = true; }, 6500);
  }

  window.addEventListener('musicy-local-playback-error', () => {
    announceLocal('Could not start Android playback. Try playing the track in Musicy.');
  });

  async function playLocalInBackground(track) {
    const native = window.MusicyLocalPlayback;
    if (!native || preparingLocal) return;
    preparingLocal = true;
    announceLocal('Preparing local audio for Android playback…');
    try {
      const { makeLocalPlaybackQueue, prepareLocalPlayback } = await import('./local-playback.js');
      const queue = await makeLocalPlaybackQueue(player.localPlaybackQueue(track), id => catalogStore.file(id));
      const prepared = await prepareLocalPlayback(queue, native);
      try {
        player.pausePlayback();
        prepared.start();
        player.handoffSleepTimer();
        announceLocal('Use Android’s media notification to control local playback.');
      } finally {
        prepared.cancel();
      }
    } catch (error) {
      announceLocal(error?.message || 'Could not start Android playback. Try playing the track in Musicy.');
    } finally {
      preparingLocal = false;
    }
  }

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
    const text = el('span');
    setInterfaceMessage(text, label);
    button.append(text);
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
    addAction('queue-add', 'Add to queue', () => player.enqueueTrack(track, false));
    addAction('queue-add', 'Play next', () => player.enqueueNext(track));
    if (isCatalogTrack(track)) {
      addAction('playlist-add', 'Add to playlist', () => openPlaylistPicker(track));
      const liked = isLiked(track.id);
      addAction(liked ? 'check-circle' : 'heart', liked ? 'Remove from Liked Songs' : 'Save to Liked Songs', () => toggleLike(track));
    }
    if (track.sourceType === 'device') {
      if (window.MusicyLocalPlayback) {
        addAction('play', 'Play in Android background', () => playLocalInBackground(track));
      }
      addAction('file-audio', 'Edit local track details', () => deviceEditor.open(track));
      addAction('trash', 'Delete imported copy', () => deviceEditor.open(track, true));
    } else {
      addAction('file-audio', 'Attach offline audio', () => chooseOfflineAudio(track));
    }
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

  function moreButton(track) {
    const button = el('button', 'icon-btn track-more-btn', icon('more'));
    button.type = 'button';
    button.dataset.tooltip = 'More actions';
    button.title = translate('More actions');
    button.setAttribute('aria-label', `More actions for ${track.title}`);
    button.setAttribute('aria-haspopup', 'menu');
    attach(button, () => track);
    button.addEventListener('click', event => { event.stopPropagation(); open(event, true); });
    return button;
  }

  return { attach, moreButton };
}
