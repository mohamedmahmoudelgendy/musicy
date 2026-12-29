const minutes = [15, 30, 45, 60, 90];

export function sleepTimerSetting(option, uid, now = Date.now()) {
  if (option === 'track' && uid) return { option, uid };
  if (minutes.includes(Number(option))) return { option: String(option), deadline: now + Number(option) * 60_000 };
  return null;
}

export function sleepTimerOutcome(setting, { uid, ended = false, now = Date.now() }) {
  if (setting?.option === 'track') {
    if (uid !== setting.uid) return 'cancel';
    if (ended) return 'pause';
  } else if (setting && now >= setting.deadline) return 'pause';
  return null;
}

export function createSleepTimer({ selected, pause, now = Date.now }) {
  let setting = null;
  const listeners = new Set();
  const notify = outcome => listeners.forEach(listener => listener(setting, outcome));
  function poll(ended = false) {
    const outcome = sleepTimerOutcome(setting, { uid: selected(), ended, now: now() });
    if (outcome) {
      setting = null;
      if (outcome === 'pause') pause();
    }
    if (setting || outcome) notify(outcome);
    return outcome === 'pause';
  }
  return {
    set(option) {
      setting = sleepTimerSetting(option, selected(), now());
      notify(null);
      return Boolean(setting);
    },
    clear() { setting = null; notify(null); },
    subscribe(listener) { listeners.add(listener); },
    getSetting() { return setting; },
    poll
  };
}
