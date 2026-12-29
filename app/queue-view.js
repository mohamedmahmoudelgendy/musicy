import { translate as t } from './interface-preferences.js';
import { els } from './app-dom.js';
import { state } from './app-state.js';
import { updateTrackPlayButton, updateTransportAvailability } from './player-view.js';
import { metadataSources } from './search-metadata.js';
import { appendSourceBadge, el, iconButton } from './ui-elements.js';

export function renderQueues(player, trackContextMenu) {
  updateTransportAvailability(player);
  for (const button of [els.shuffleQueueBtn, els.mobileShuffleBtn, els.playerShuffleBtn]) {
    if (!button) continue;
    button.setAttribute('aria-pressed', String(player.shuffleActive));
    const label = t(player.shuffleActive ? 'Restore upcoming order' : 'Shuffle upcoming queue');
    button.setAttribute('aria-label', label);
    button.title = label;
  }
  const count = state.queue.length;
  els.queueCountLabel.textContent = `(${count})`;
  els.mobQueueCount.textContent = String(count);

  const buildInto = (container) => {
    container.innerHTML = '';
    if (count === 0) {
      container.appendChild(el('div', 'empty-box', t('Your queue is empty. Search for a song or open a playlist.')));
      return;
    }

    state.queue.forEach((item, idx) => {
      const isCur = idx === state.currentIndex;
      const card = el('div', `queue-item${isCur ? ' active' : ''}`);
      const currentIndex = () => state.queue.findIndex((entry) => entry.uid === item.uid);
      trackContextMenu.attach(card, () => state.queue[currentIndex()], {
        play: () => player.loadAndPlayIndex(currentIndex(), true),
        remove: () => player.removeQueueItem(currentIndex())
      });

      const top = el('div', 'queue-item-top');
      const idxBtn = el('button', 'queue-idx-btn');
      idxBtn.type = 'button';
      if (isCur) {
        idxBtn.dataset.queuePlay = item.uid;
        idxBtn.dataset.trackTitle = item.title;
        updateTrackPlayButton(idxBtn, !els.audioEl.paused && !els.audioEl.ended);
      } else {
        idxBtn.textContent = String(idx + 1);
        idxBtn.title = t('Play {track}', { track: item.title });
        idxBtn.setAttribute('aria-label', idxBtn.title);
      }
      idxBtn.addEventListener('click', () => {
        const index = currentIndex();
        if (index === state.currentIndex) player.togglePlayPause();
        else player.loadAndPlayIndex(index, true);
      });

      const meta = el('div', 'queue-meta');
      const title = el('div', 'queue-title', item.title);
      title.dir = 'auto';
      meta.appendChild(title);
      const sub = el('div', 'queue-sub');
      const artist = el('span', '', item.artist);
      artist.dir = 'auto';
      sub.append(artist);
      metadataSources(item).forEach(label => appendSourceBadge(sub, label));
      meta.appendChild(sub);

      top.append(idxBtn, meta);
      card.appendChild(top);

      const actions = el('div', 'queue-item-actions');
      const moveGrp = el('div', 'queue-head-btns');
      const options = { className: 'q-btn icon-action' };
      const upBtn = iconButton('arrow-up', t('Move up in queue'), () => player.moveQueueItem(idx, idx - 1), options);
      upBtn.disabled = idx === 0;
      const downBtn = iconButton('arrow-down', t('Move down in queue'), () => player.moveQueueItem(idx, idx + 1), options);
      downBtn.disabled = idx === state.queue.length - 1;
      moveGrp.append(upBtn, downBtn);

      const remBtn = iconButton('close', t('Remove {track} from queue', { track: item.title }), () => player.removeQueueItem(idx), options);

      actions.append(moveGrp, remBtn);
      card.appendChild(actions);
      container.appendChild(card);
    });
  };

  buildInto(els.desktopQueueList);
  buildInto(els.mobileQueueList);
}

export function bindQueueControls(player) {
  els.shuffleQueueBtn.addEventListener('click', () => player.shuffleQueue());
  els.mobileShuffleBtn.addEventListener('click', () => player.shuffleQueue());
  els.clearQueueBtn.addEventListener('click', () => { if (confirm(t('Clear the playback queue? Likes and playlists will not change.'))) player.clearQueue(); });
  els.mobileClearBtn.addEventListener('click', () => { if (confirm(t('Clear the playback queue? Likes and playlists will not change.'))) player.clearQueue(); });
  els.toggleQueueBtn.addEventListener('click', () => {
    const collapsed = els.appShell.classList.toggle('queue-collapsed');
    els.toggleQueueBtn.setAttribute('aria-expanded', String(!collapsed));
  });
}
