import { isLiked } from './app-state.js';
import { isCatalogTrack } from './catalog.js';
import { createDeviceEditor } from './device-editor.js';
import { chooseOfflineAudio, showOfflineSave } from './offline-audio.js';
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
  menu.id = 'musicy-track-context-menu';
  menu.setAttribute('role', 'menu');
  menu.hidden = true;
  document.body.append(menu);
  let returnFocus;
  let activeTrigger;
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
    if (options.openOnClick) bindMenuButton(element);
  }

  function close(restoreFocus = false) {
    if (menu.hidden) return;
    menu.hidden = true;
    menu.replaceChildren();
    activeTrigger?.setAttribute('aria-expanded', 'false');
    activeTrigger = undefined;
    if (restoreFocus && returnFocus?.isConnected) returnFocus.focus({ preventScroll: true });
    returnFocus = undefined;
  }

  function addAction(glyph, label, action, disabled = false) {
    const button = el('button', 'track-context-action', icon(glyph));
    const text = el('span');
    setInterfaceMessage(text, label);
    button.append(text);
    button.type = 'button';
    button.tabIndex = -1;
    button.setAttribute('role', 'menuitem');
    if (disabled) button.setAttribute('aria-disabled', 'true');
    button.addEventListener('click', event => {
      event.preventDefault();
      event.stopPropagation();
      if (disabled) return;
      close(true);
      try {
        const result = action();
        result?.catch?.(error => announceLocal(error?.message || 'Could not complete this action.'));
      } catch (error) {
        announceLocal(error?.message || 'Could not complete this action.');
      }
    });
    menu.append(button);
  }

  function positionAt(x, y, anchor = null) {
    const viewport = window.visualViewport;
    const left = viewport?.offsetLeft || 0;
    const top = viewport?.offsetTop || 0;
    const availableWidth = viewport?.width || document.documentElement.clientWidth;
    const availableHeight = viewport?.height || document.documentElement.clientHeight;
    menu.style.maxWidth = `${Math.max(1, availableWidth - EDGE_GAP * 2)}px`;
    menu.style.maxHeight = `${Math.max(1, availableHeight - EDGE_GAP * 2)}px`;
    const { offsetWidth: width, offsetHeight: height } = menu;
    if (anchor) {
      x = document.documentElement.dir === 'rtl' ? anchor.left : anchor.right - width;
      y = anchor.bottom + height + EDGE_GAP <= top + availableHeight ? anchor.bottom : anchor.top - height;
    }
    const clamp = (coordinate, size, origin, available) =>
      Math.max(origin + EDGE_GAP, Math.min(coordinate, origin + available - size - EDGE_GAP));
    menu.style.left = `${clamp(x, width, left, availableWidth)}px`;
    menu.style.top = `${clamp(y, height, top, availableHeight)}px`;
  }

  function open(event, keyboard = false) {
    const clicked = event.target instanceof Element ? event.target : null;
    const target = clicked?.closest(TRIGGER);
    const entry = triggers.get(target);
    const track = entry?.getTrack?.();
    const custom = Boolean(entry?.getActions);
    if (!custom && !isCatalogTrack(track)) {
      close();
      return;
    }

    event.preventDefault();
    close();
    const surface = clicked.closest('dialog[open]') || document.body;
    if (menu.parentElement !== surface) surface.append(menu);
    activeTrigger = target.matches('[aria-haspopup="menu"]') ? target : target.querySelector('.track-more-btn');
    returnFocus = activeTrigger || clicked.closest('button:not(:disabled)') || target.querySelector('button:not(:disabled)');
    menu.setAttribute('aria-label', `${translate('More actions')}: ${entry.getTitle?.() || track.title}`);
    function addActions(actions) {
      for (const {glyph, label, action, disabled} of actions) {
        if (typeof action === 'function') addAction(glyph || 'more', label, action, disabled);
      }
    }
    if (custom) addActions(entry.getActions() || []);
    else {
      const actOnTrack = action => () => {
        const current = entry.getTrack();
        if (isCatalogTrack(current)) return action(current);
      };
      const unavailable = track.playable === false;
      addAction('play', 'Play now', actOnTrack(entry.play || (item => player.playTrackImmediately(item))), unavailable);
      addAction('queue-add', 'Add to queue', actOnTrack(item => player.enqueueTrack(item, false)), unavailable);
      addAction('queue-add', 'Play next', actOnTrack(item => player.enqueueNext(item)), unavailable);
      addAction('playlist-add', 'Add to playlist', actOnTrack(openPlaylistPicker));
      const liked = isLiked(track.id);
      addAction(liked ? 'check-circle' : 'heart', liked ? 'Remove from Liked Songs' : 'Save to Liked Songs', actOnTrack(toggleLike));
      if (track.sourceType === 'device') {
        if (window.MusicyLocalPlayback) {
          addAction('play', 'Play in Android background', actOnTrack(playLocalInBackground), unavailable);
        }
        addAction('file-audio', 'Edit local track details', actOnTrack(item => deviceEditor.open(item)));
        addAction('trash', 'Delete imported copy', actOnTrack(item => deviceEditor.open(item, true)));
      } else {
        addAction('download', 'Save for offline', actOnTrack(item => showOfflineSave([item])));
        addAction('file-audio', 'Attach offline audio', actOnTrack(chooseOfflineAudio));
      }
      addActions(entry.additionalActions?.() || []);
      if (entry.remove) addAction('close', entry.removeLabel || 'Remove from queue', actOnTrack(entry.remove));
    }

    if (!menu.firstElementChild) { activeTrigger = undefined; returnFocus = undefined; return; }
    menu.hidden = false;
    menu.scrollTop = 0;
    activeTrigger?.setAttribute('aria-expanded', 'true');
    positionAt(event.clientX, event.clientY, keyboard ? (returnFocus || target).getBoundingClientRect() : null);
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
    if (!menu.contains(event.target) && !activeTrigger?.contains(event.target)) close();
  }, true);
  document.addEventListener('focusin', (event) => {
    if (!menu.contains(event.target) && !activeTrigger?.contains(event.target)) close();
  });
  document.addEventListener('scroll', (event) => {
    if (!menu.contains(event.target)) close(menu.contains(document.activeElement));
  }, true);
  window.addEventListener('resize', () => close(true));
  window.visualViewport?.addEventListener('resize', () => close(true));
  window.visualViewport?.addEventListener('scroll', () => close(true));
  window.addEventListener('blur', () => close());

  function labelMoreButton(button, entry) {
    const title = entry.getTitle?.() || entry.getTrack?.()?.title || '';
    const label = translate('More actions');
    button.title = label;
    button.setAttribute('aria-label', title ? `${label}: ${title}` : label);
  }

  function bindMenuButton(button) {
    button.setAttribute('aria-haspopup', 'menu');
    button.setAttribute('aria-controls', menu.id);
    button.setAttribute('aria-expanded', 'false');
    button.addEventListener('click', event => {
      event.preventDefault();
      event.stopPropagation();
      if (!menu.hidden && activeTrigger === button) close(true);
      else open(event, true);
    });
  }

  function makeMoreButton(entry) {
    const button = el('button', 'icon-btn icon-action track-more-btn', icon('more'));
    button.type = 'button';
    button.dataset.trackMenu = '';
    button.dataset.tooltip = 'More actions';
    triggers.set(button, entry);
    labelMoreButton(button, entry);
    bindMenuButton(button);
    return button;
  }

  function moreButton(trackOrGetter, options = {}) {
    const getTrack = typeof trackOrGetter === 'function' ? trackOrGetter : () => trackOrGetter;
    return makeMoreButton({ getTrack, ...options });
  }

  function customMoreButton(titleOrGetter, actionsOrGetter) {
    const getTitle = typeof titleOrGetter === 'function' ? titleOrGetter : () => titleOrGetter;
    const getActions = typeof actionsOrGetter === 'function' ? actionsOrGetter : () => actionsOrGetter;
    return makeMoreButton({getTitle, getActions});
  }

  document.addEventListener('musicy-language', () => {
    close(true);
    for (const button of document.querySelectorAll('.track-more-btn')) {
      const entry = triggers.get(button);
      if (entry) labelMoreButton(button, entry);
    }
  });
  return { attach, moreButton, customMoreButton };
}
