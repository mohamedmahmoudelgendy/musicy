import { els } from './app-dom.js';
import { state } from './app-state.js';
import { updateTrackPlayButton, updateTransportAvailability } from './player-view.js';
import { appendSourceBadge, el, iconButton } from './ui-elements.js';

export function renderQueues(player, trackContextMenu) {
  updateTransportAvailability(player);
  const count = state.queue.length;
  els.queueCountLabel.textContent = `(${count})`;
  els.mobQueueCount.textContent = String(count);

  const buildInto = (container) => {
    container.innerHTML = '';
    if (count === 0) {
      container.appendChild(el('div', 'empty-box', 'Your queue is empty. Search for a song or open a playlist.'));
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
        idxBtn.title = `Play ${item.title}`;
        idxBtn.setAttribute('aria-label', idxBtn.title);
      }
      idxBtn.addEventListener('click', () => {
        const index = currentIndex();
        if (index === state.currentIndex) player.togglePlayPause();
        else player.loadAndPlayIndex(index, true);
      });

      const meta = el('div', 'queue-meta');
      meta.appendChild(el('div', 'queue-title', item.title));
      const sub = el('div', 'queue-sub');
      sub.append(el('span', '', item.artist));
      appendSourceBadge(sub, item.sourceLabel);
      meta.appendChild(sub);

      top.append(idxBtn, meta);
      card.appendChild(top);

      const actions = el('div', 'queue-item-actions');
      const moveGrp = el('div', 'queue-head-btns');
      const options = { className: 'q-btn icon-action' };
      const upBtn = iconButton('arrow-up', 'Move up in queue', () => player.moveQueueItem(idx, idx - 1), options);
      upBtn.disabled = idx === 0;
      const downBtn = iconButton('arrow-down', 'Move down in queue', () => player.moveQueueItem(idx, idx + 1), options);
      downBtn.disabled = idx === state.queue.length - 1;
      moveGrp.append(upBtn, downBtn);

      const remBtn = iconButton('close', `Remove ${item.title} from queue`, () => player.removeQueueItem(idx), options);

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
  els.clearQueueBtn.addEventListener('click', () => player.clearQueue());
  els.mobileClearBtn.addEventListener('click', () => player.clearQueue());
  els.toggleQueueBtn.addEventListener('click', () => {
    const collapsed = els.appShell.classList.toggle('queue-collapsed');
    els.toggleQueueBtn.setAttribute('aria-expanded', String(!collapsed));
  });
}
