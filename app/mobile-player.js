export const mobilePlayerQuery = '(max-width: 819px), (max-width: 950px) and (max-height: 540px) and (pointer: coarse)';

export function bindMobilePlayer({ audio, openQueue }) {
  const viewport = matchMedia(mobilePlayerQuery);
  const bar = document.querySelector('.player-bar');
  const dialog = document.getElementById('mobilePlayerDialog');
  const content = document.getElementById('mobilePlayerContent');
  const openButton = document.getElementById('mobilePlayerOpenBtn');
  const closeButton = document.getElementById('mobilePlayerCloseBtn');
  const queueButton = document.getElementById('mobilePlayerQueueBtn');
  const upNext = document.getElementById('mobileUpNext');
  upNext.onclick = () => dialog.close('queue');
  const progress = document.getElementById('mobilePlayerProgress');
  const sections = Array.from(bar.querySelectorAll(':scope > div'));

  openButton.addEventListener('click', () => {
    if (!viewport.matches || dialog.open) return;
    dialog.showModal();
    upNext.before(...sections);
  });

  closeButton.addEventListener('click', () => dialog.close());
  queueButton.addEventListener('click', () => dialog.close('queue'));
  dialog.addEventListener('close', () => {
    bar.prepend(...sections);
    if (dialog.returnValue === 'queue') openQueue();
    else if (viewport.matches) openButton.focus({ preventScroll: true });
    dialog.returnValue = '';
  });
  viewport.addEventListener('change', () => {
    if (!viewport.matches && dialog.open) dialog.close();
  });

  function updateProgress() {
    const { currentTime, duration } = audio;
    const fraction = Number.isFinite(duration) && duration > 0 ? currentTime / duration : 0;
    progress.value = Math.max(0, Math.min(fraction, 1));
  }

  for (const event of ['timeupdate', 'durationchange', 'emptied']) {
    audio.addEventListener(event, updateProgress);
  }
}
