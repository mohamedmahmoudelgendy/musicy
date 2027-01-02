import { toggleCollectionPlayback } from './playback-queue.js';
import { formatTime } from './ui-elements.js';
import { translate as t } from './interface-preferences.js';
import { matchesChartOccurrence } from './chart-actions.js';
import { updateTrackPlayButton } from './player-view.js';
import { icon } from './vendor-ui.js';
export { matchesChartOccurrence };

let activeRows = new Set();

export function paintCollectionPlayButton(button, playing, playLabel, pauseLabel) {
  const message = playing ? pauseLabel : playLabel;
  const glyph = playing ? 'pause' : 'play';
  const label = t(message);
  if (button.dataset.label !== message) button.dataset.label = button.dataset.tooltip = message;
  if (button.title !== label) {
    button.title = label;
    button.setAttribute('aria-label', label);
  }
  if (button.dataset.icon !== glyph) {
    button.dataset.icon = glyph;
    button.replaceChildren(icon(glyph, { filled: true }));
  }
}

function paintListButton(button, snapshot) {
  const active = snapshot.playlistOrigin?.id === button.dataset.collectionId;
  paintCollectionPlayButton(button, active && snapshot.playing, button.dataset.playLabel, 'Pause playlist');
  button.setAttribute('aria-busy', String(active && snapshot.loading));
}

export function bindListButton(button, player, id, getEntries, label = 'Play all') {
  button.dataset.collectionId = id;
  button.dataset.playLabel = label;
  button.onclick = event => {
    event.stopPropagation();
    toggleCollectionPlayback(player, 'playlistOrigin', id, () => {
      const entries = getEntries();
      if (entries.length) player.queueTrackList(entries);
    });
  };
  paintListButton(button, player.snapshot);
  return button;
}

function rowsFor(snapshot) {
  const selectors = [];
  if (snapshot.uid) selectors.push('[data-queue-uid="' + CSS.escape(snapshot.uid) + '"]');
  if (snapshot.chartOrigin) {
    const { id, index } = snapshot.chartOrigin;
    selectors.push('[data-chart-id="' + CSS.escape(id) + '"][data-chart-index="' + index + '"]');
  } else if (snapshot.playlistOrigin) {
    const { id, occurrenceId } = snapshot.playlistOrigin;
    selectors.push('[data-playlist-origin="' + CSS.escape(id) + '"][data-playlist-occurrence="' + CSS.escape(occurrenceId) + '"]');
  } else if (snapshot.id) selectors.push('[data-chart-index][data-track-id="' + CSS.escape(snapshot.id) + '"]');
  return selectors.length ? document.querySelectorAll(selectors.join(',')) : [];
}

function paintRow(row, active, snapshot) {
  row.classList.toggle('playback-current', active);
  if (active) row.setAttribute('aria-current', 'true');
  else row.removeAttribute('aria-current');
  const { duration, position, loading } = snapshot;
  const progress = active && duration ? Math.min(position / duration, 1) : 0;
  row.style.setProperty('--playback-progress', (progress * 100) + '%');
  const label = row.querySelector('.playback-row-status');
  if (label) {
    const status = { loading: 'Loading…', playing: 'Playing', paused: 'Paused', failed: 'Unavailable', ended: 'Ended' };
    const time = duration && !loading ? formatTime(position) + ' / ' + formatTime(duration) : '';
    const text = active ? [t(status[snapshot.status] || 'Paused'), time].filter(Boolean).join(' · ') : '';
    if (label.textContent !== text) label.textContent = text;
  }
  const chartButton = row.querySelector('[data-chart-play]');
  const playing = active && snapshot.playing;
  if (chartButton) {
    const label = t(playing ? 'Pause' : 'Play now');
    chartButton.title = label;
    chartButton.setAttribute('aria-label', label + ': ' + (row.dataset.trackTitle || ''));
    if (chartButton.dataset.playing !== String(playing)) {
      chartButton.dataset.playing = String(playing);
      chartButton.replaceChildren(icon(playing ? 'pause' : 'play', { filled: true }));
    }
    const unavailable = playing && row.querySelector('.chart-row-status');
    if (unavailable?.textContent) {
      unavailable.textContent = '';
      delete unavailable.dataset.message;
    }
  }
  const playlistButton = row.querySelector('[data-playlist-play]');
  if (playlistButton) {
    playlistButton.disabled = playlistButton.dataset.unplayable === 'true' || (active && loading);
    updateTrackPlayButton(playlistButton, playing);
  }
  const queueButton = row.querySelector('[data-queue-play]');
  if (queueButton) updateTrackPlayButton(queueButton, playing);
}

// Query only the current occurrence. Keep previous visible rows for clearing;
// a queue or chart redraw re-applies the same snapshot to its new elements.
export function paintPlaybackIndicators(snapshot) {
  for (const button of document.querySelectorAll('button[data-collection-id]')) paintListButton(button, snapshot);
  const matched = rowsFor(snapshot);
  const nextRows = new Set(snapshot.chartOrigin || !snapshot.id
    ? matched : [...matched].filter((row, index, rows) => !row.hasAttribute('data-chart-index')
      || rows.findIndex(entry => entry.dataset.chartId === row.dataset.chartId) === index));
  for (const row of activeRows) {
    if (row.isConnected && !nextRows.has(row)) paintRow(row, false, snapshot);
  }
  for (const row of nextRows) paintRow(row, true, snapshot);
  activeRows = nextRows;
}
