import { translate as t } from './interface-preferences.js';
import { els } from './app-dom.js';
import { state } from './app-state.js';
import { isCatalogTrack } from './catalog.js';
import { updateTrackPlayButton, updateTransportAvailability } from './player-view.js';
import { metadataSources } from './search-metadata.js';
import { appendSourceBadge, el } from './ui-elements.js';
import { icon } from './vendor-ui.js';
import { paintPlaybackIndicators } from './playback-indicator.js';
import { bindQueueReorder, cancelQueueReorder } from './queue-reorder.js';
import { addTrackArtwork } from './track-views.js';

const lists = [els.desktopQueueList, els.mobileQueueList];
const reorderNotices = new WeakMap();

function moveOccurrence(player, list, from, to, uid, focusSelector) {
  player.moveQueueItem(from, to);
  const card = list.querySelector('[data-queue-uid="' + CSS.escape(uid) + '"]');
  card?.querySelector(focusSelector)?.focus({ preventScroll: true });
  if (focusSelector === '[data-queue-more]') card?.scrollIntoView({ block: 'nearest' });
  const notice = reorderNotices.get(list);
  if (notice) notice.textContent = t('Moved {track} to position {position} of {count}.', {
    track: state.queue[to].title, position: to + 1, count: state.queue.length
  });
}

export function renderQueues(player, trackContextMenu, { libraryButtons, queueButton }) {
  updateTransportAvailability(player);
  for (const button of [els.shuffleQueueBtn, els.mobileShuffleBtn, els.playerShuffleBtn]) {
    if (!button) continue;
    button.setAttribute('aria-pressed', String(player.shuffleActive));
    const label = t(player.shuffleActive ? 'Restore upcoming order' : 'Shuffle upcoming queue');
    button.setAttribute('aria-label', label);
    button.title = label;
  }
  const count = state.queue.length;
  for (const button of [els.clearQueueBtn, els.mobileClearBtn]) button.disabled = count === 0;
  els.queueCountLabel.textContent = '(' + count + ')';

  for (const container of lists) {
    cancelQueueReorder(container);
    container.replaceChildren();
    const hint = container.previousElementSibling;
    hint.hidden = count < 2;
    hint.textContent = t('Press and hold a song, then drag to reorder.');
    if (count === 0) {
      container.append(el('div', 'empty-box', t('Your queue is empty. Search for a song or open a playlist.')));
      continue;
    }

    state.queue.forEach((item, idx) => {
      const isCurrent = idx === state.currentIndex;
      const card = el('div', 'queue-item' + (isCurrent ? ' active' : ''));
      card.dataset.queueUid = item.uid;
      card.classList.toggle('queue-item-mobile', container === els.mobileQueueList);
      const currentIndex = () => state.queue.findIndex(entry => entry.uid === item.uid);
      const withIndex = action => () => {
        const index = currentIndex();
        if (index >= 0) return action(index);
      };
      const getTrack = () => state.queue[currentIndex()];
      const getTitle = () => item.title;
      const remove = withIndex(index => player.removeQueueItem(index));
      const moveActions = focusSelector => [-1, 1].map(direction => {
        const canMove = index => index + direction >= 0 && index + direction < state.queue.length;
        return {
          glyph: direction < 0 ? 'arrow-up' : 'arrow-down',
          label: direction < 0 ? 'Move up in queue' : 'Move down in queue',
          action: withIndex(index => {
            if (canMove(index)) moveOccurrence(player, container, index, index + direction, item.uid, focusSelector);
          }),
          disabled: !canMove(currentIndex())
        };
      });
      const moreActions = () => [
        ...moveActions('[data-queue-more]'),
        { glyph: 'close', label: 'Remove from queue', action: remove }
      ];
      const supported = isCatalogTrack(item);
      const menuOptions = supported ? {
        play: withIndex(index => player.loadAndPlayIndex(index, true)),
        additionalActions: moreActions
      } : { getTitle, getActions: moreActions };
      trackContextMenu.attach(card, getTrack, menuOptions);

      const top = el('div', 'queue-item-top');
      const play = el('button', 'queue-idx-btn icon-action');
      play.type = 'button';
      play.dataset.queuePlay = item.uid;
      play.dataset.trackTitle = item.title;
      play.disabled = item.playable === false;
      updateTrackPlayButton(play, isCurrent && player.snapshot.playing);
      play.addEventListener('click', withIndex(index => {
        if (index === state.currentIndex) player.togglePlayPause();
        else player.loadAndPlayIndex(index, true);
      }));

      const artwork = el('span', 'queue-artwork', icon('music'));
      artwork.setAttribute('aria-hidden', 'true');
      artwork.style.background = item.accent || 'var(--bg-elevated)';
      addTrackArtwork(artwork, item);
      const artImage = artwork.querySelector('img');
      if (artImage) artImage.draggable = false;
      const cover = count > 1 ? el('button', 'queue-handle icon-action', artwork) : el('span', 'queue-handle', artwork);
      if (count > 1) {
        cover.type = 'button';
        cover.dataset.queueHandle = '';
        cover.title = t('Reorder {track}', { track: item.title });
        cover.setAttribute('aria-label', cover.title);
        trackContextMenu.attach(cover, getTrack, {
          getTitle, getActions: () => moveActions('[data-queue-handle]'), openOnClick: true
        });
      }

      const meta = el('div', 'queue-meta');
      const title = el('div', 'queue-title', item.title);
      title.dir = 'auto';
      const sub = el('div', 'queue-sub');
      const artist = el('span', 'queue-artist', item.artist);
      artist.dir = 'auto';
      sub.append(artist);
      const sources = item.sourceType === 'device' ? [t('On Device')] : metadataSources(item);
      sources.forEach(label => appendSourceBadge(sub, label));
      meta.append(title, sub, el('small', 'playback-row-status'));

      top.append(play, cover, meta);
      const actions = el('div', 'queue-item-actions');
      const library = supported ? libraryButtons(item) : [];
      const addCopy = queueButton(item);
      addCopy.dataset.queueAdd = '';
      addCopy.disabled = !supported || item.playable === false;
      const more = trackContextMenu.moreButton(getTrack, menuOptions);
      more.dataset.queueMore = '';
      actions.append(...library, addCopy, more);
      card.append(top, actions);
      container.append(card);
    });
  }
  paintPlaybackIndicators(player.snapshot);
}

export function bindQueueControls(player) {
  els.shuffleQueueBtn.addEventListener('click', () => player.shuffleQueue());
  els.mobileShuffleBtn.addEventListener('click', () => player.shuffleQueue());
  const notice = el('p', 'account-sync-notice visually-hidden');
  notice.setAttribute('role', 'status');
  document.body.append(notice);
  let dismiss;
  const clear = () => {
    if (!state.queue.length) return;
    player.clearQueue();
    notice.classList.remove('visually-hidden');
    notice.textContent = t('Queue cleared.');
    clearTimeout(dismiss);
    dismiss = setTimeout(() => {
      notice.classList.add('visually-hidden');
      notice.textContent = '';
    }, 4000);
  };
  for (const button of [els.clearQueueBtn, els.mobileClearBtn]) button.addEventListener('click', clear);
  els.toggleQueueBtn.addEventListener('click', () => {
    const collapsed = els.appShell.classList.toggle('queue-collapsed');
    els.toggleQueueBtn.setAttribute('aria-expanded', String(!collapsed));
    if (collapsed) cancelQueueReorder(els.desktopQueueList);
  });

  for (const list of lists) {
    const moveNotice = el('p', 'visually-hidden');
    moveNotice.setAttribute('role', 'status');
    list.before(moveNotice);
    const hint = el('p', 'queue-reorder-hint');
    hint.hidden = true;
    list.before(hint);
    reorderNotices.set(list, moveNotice);
    bindQueueReorder(list, {
      readOrder: () => state.queue.map(item => item.uid),
      move: (from, to, uid) => moveOccurrence(player, list, from, to, uid, '[data-queue-handle]'),
      playerBar: document.querySelector('.player-bar')
    });
  }
  document.addEventListener('musicy-view-change', event => {
    if (event.detail !== 'queue') cancelQueueReorder(els.mobileQueueList);
  });
}
