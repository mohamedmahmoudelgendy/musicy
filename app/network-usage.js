import { combineSignals } from './abort.js';
import { translate } from './interface-preferences.js';
import { privateHistoryEnabled } from './storage.js';
import { networkMode } from './network-policy.js';

const MB = 1_000_000;
const BUDGET_KEY = 'musicy-network-budget-mb-v1';
const NATIVE_SAMPLE_KEY = 'musicy-native-traffic-last';
const dateKey = date => [date.getFullYear(), date.getMonth() + 1, date.getDate()].join('-');
const daysAgo = (date, offset) => new Date(date.getFullYear(), date.getMonth(), date.getDate() - offset);
const validBytes = bytes => Number.isSafeInteger(bytes) && bytes >= 0;

export function summarizeNetworkDays(days, now) {
  const totals = { today: null, week: null, month: null, calendarMonth: null };
  for (let offset = 0; offset < Math.max(30, now.getDate()); offset++) {
    const date = daysAgo(now, offset);
    const entry = days[dateKey(date)];
    const bytes = validBytes(entry) ? entry : entry?.total;
    if (!validBytes(bytes)) continue;
    if (offset === 0) totals.today = bytes;
    if (offset < 7) totals.week = (totals.week ?? 0) + bytes;
    if (offset < 30) totals.month = (totals.month ?? 0) + bytes;
    if (date.getMonth() === now.getMonth()) totals.calendarMonth = (totals.calendarMonth ?? 0) + bytes;
  }
  return totals;
}

export function nativeTrafficDelta(previous, next) {
  if (typeof next?.session !== 'string' || !next.session || !validBytes(next.bytes)) return null;
  if (previous?.session !== next.session || !validBytes(previous.bytes)) return next.bytes;
  return Math.max(0, next.bytes - previous.bytes);
}

export function nativeDirectionDelta(previous, next) {
  const delta = nativeTrafficDelta(previous, next);
  if (delta === null || !validBytes(next.rx) || !validBytes(next.tx) || next.rx + next.tx !== next.bytes) return null;
  if (previous?.session !== next.session) return { rx: next.rx, tx: next.tx };
  if (!validBytes(previous.rx) || !validBytes(previous.tx)
    || next.rx < previous.rx || next.tx < previous.tx) return null;
  return { rx: next.rx - previous.rx, tx: next.tx - previous.tx };
}

export function osTransportReading(sample, kind, now = Date.now()) {
  const reading = sample?.[kind];
  const start = new Date(now);
  start.setDate(1);
  start.setHours(0, 0, 0, 0);
  if (sample?.from !== start.getTime() || !validBytes(sample.to) || sample.to > now
    || !validBytes(reading?.rx) || !validBytes(reading.tx) || !validBytes(reading.sampledThrough)
    || reading.sampledThrough < sample.from || reading.sampledThrough > sample.to) return null;
  if (reading.sampledFrom !== undefined && (!validBytes(reading.sampledFrom)
    || reading.sampledFrom < sample.from || reading.sampledFrom >= reading.sampledThrough
    || !validBytes(reading.bucketCount) || reading.bucketCount === 0)) return null;
  return reading;
}

export function osTransportMessage(sample, kind, now = Date.now()) {
  const reading = osTransportReading(sample, kind, now);
  if (!reading) {
    const status = sample?.availability?.[kind];
    if (status === 'unsupported') return translate('Android does not provide this network split here.');
    if (status === 'no-buckets') return translate('Android has no completed time intervals to report.');
    return translate('Not measured');
  }
  const values = {
    rx: formatMb(reading.rx),
    tx: formatMb(reading.tx),
    date: new Date(reading.sampledThrough).toLocaleString()
  };
  if (reading.sampledFrom === undefined) return translate('Received {rx}, sent {tx} through {date}.', values);
  return translate('Measured {rx} received, {tx} sent in Android samples from {start} through {date}.', {
    ...values, start: new Date(reading.sampledFrom).toLocaleString()
  });
}

export function browserTransferBytes(entry) {
  if (!validBytes(entry.transferSize) || entry.transferSize === 0) return 0;
  try {
    const url = new URL(entry.name);
    if (!['https:', 'http:'].includes(url.protocol)) return 0;
    const host = url.hostname.replace(/\.$/, '');
    if (host === 'localhost' || host.endsWith('.localhost') || host === '[::1]'
      || /^127\.(\d+\.){2}\d+$/.test(host)) return 0;
    return entry.transferSize;
  } catch {
    return 0;
  }
}

export const usageCategories = Object.freeze({
  metadata: 'Music metadata', artwork: 'Artwork', audio: 'Audio transfers',
  update: 'Update checks and APK downloads', other: 'Other observed traffic'
});

export function browserResponseCategory(entry) {
  if (!browserTransferBytes(entry) || !validBytes(entry.encodedBodySize)) return null;
  const url = new URL(entry.name);
  let kind = 'other';
  if (url.hostname === 'api.github.com' && url.pathname === '/repos/mohamedmahmoudelgendy/musicy-releases/releases/latest') {
    kind = 'update';
  } else if (entry.initiatorType === 'img' || entry.initiatorType === 'image') {
    kind = 'artwork';
  } else if (entry.initiatorType === 'audio') {
    kind = 'audio';
  }
  return { kind, bytes: entry.encodedBodySize };
}

export function categoryDelta(previous, next, kind) {
  const current = next?.bytes?.[kind];
  if (!previous?.session || previous.session !== next?.session || !validBytes(current)) return null;
  const old = previous.bytes?.[kind] ?? 0;
  return validBytes(old) && current >= old ? current - old : null;
}

export function parseBudgetMb(value) {
  const number = Number(value);
  return Number.isSafeInteger(number) && number > 0 && Number.isSafeInteger(number * MB) ? number : null;
}

export function budgetReached(measuredBytes, budgetMb) {
  return validBytes(measuredBytes) && budgetMb !== null && measuredBytes >= budgetMb * MB;
}

function read(storage, key, fallback) {
  try { return JSON.parse(globalThis[storage].getItem(key)) ?? fallback; }
  catch { return fallback; }
}

const formatMb = bytes => (bytes / MB).toFixed(2) + ' MB';

export function bindNetworkUsage() {
  const analysis = document.getElementById('analysisDialog');
  const openButton = document.getElementById('openAnalysis');
  const outputs = analysis.querySelectorAll('.usage-grid output');
  const note = analysis.querySelector('#networkUsageSource');
  const direction = analysis.querySelector('#networkUsageDirection');
  const osUsage = analysis.querySelector('#networkUsageAndroid');
  const budgetForm = analysis.querySelector('#networkBudgetForm');
  const budgetInput = analysis.querySelector('#networkBudgetMb');
  const budgetStatus = analysis.querySelector('#networkBudgetStatus');
  const notice = document.getElementById('networkBudgetNotice');
  const native = navigator.userAgent.includes('MusicyAndroid');
  const legacyKey = native ? 'musicy-uid-network-days-v1' : 'musicy-network-days-v1';
  // The Android UID series includes both ends of 127.0.0.1 transfers.
  // Never carry those values into external response totals or alerts.
  const key = native ? 'musicy-external-network-days-v1' : 'musicy-network-days-v2';
  const rawKey = 'musicy-uid-network-days-v2';
  const rawHistory = document.createElement('p');
  if (native) osUsage.append(direction, rawHistory);
  let days = readDays();
  let session = null;
  let unsaved = false;
  let budget = parseBudgetMb(read('localStorage', BUDGET_KEY, null));
  let budgetSaveFailed = false;
  let nativeUnavailable = false;
  let sessionDirection = null;
  let osSample;

  let categorized = {};
  let pendingBytes = 0;
  let backendSample;
  let updateSample;
  let privacyEpoch = 0;
  let observedAfter = 0;
  let pendingCategories;
  let categoryController;
  let categoryTimer;
  let playing = false;
  const categoryPanel = document.createElement('details');
  const categoryTitle = document.createElement('summary');
  const categoryRows = document.createElement('dl');
  const categoryNote = document.createElement('p');
  categoryNote.className = 'modal-sub';
  categoryPanel.append(categoryTitle, categoryRows, categoryNote);
  const previousCategoryNote = analysis.querySelector('[data-message^="Traffic-category totals"]');
  if (previousCategoryNote) previousCategoryNote.replaceWith(categoryPanel);
  else osUsage.after(categoryPanel);
  const categoryOutputs = Object.fromEntries(Object.keys(usageCategories).map(kind => {
    const label = document.createElement('dt');
    const value = document.createElement('dd');
    categoryRows.append(label, value);
    return [kind, { label, value }];
  }));

  function addCategory(kind, bytes) {
    if (!validBytes(bytes) || privateHistoryEnabled()) return;
    categorized[kind] = (categorized[kind] ?? 0) + bytes;
    if (native && bytes) {
      // A grid of covers can be delivered in a single observer callback.
      // Batch it into one storage write and one render.
      if (!pendingBytes) queueMicrotask(() => {
        const total = pendingBytes;
        pendingBytes = 0;
        if (total) recordBytes(total);
      });
      pendingBytes += bytes;
    }
  }

  function renderCategories() {
    categoryTitle.textContent = translate('Measured response bodies (this session)');
    categoryNote.textContent = translate(native
      ? 'These measured responses are included in the totals above.'
      : 'Counts only observed response bytes. Hidden traffic and transfer overhead may be missing. These figures are separate from usage totals.');
    const privateMode = privateHistoryEnabled();
    for (const [kind, nodes] of Object.entries(categoryOutputs)) {
      nodes.label.textContent = translate(usageCategories[kind]);
      const bytes = categorized[kind];
      nodes.value.textContent = !privateMode && validBytes(bytes) ? formatMb(bytes) : translate('Not measured');
    }
  }

  function sampleBackend() {
    if (document.hidden || networkMode() === 'offline' || privateHistoryEnabled()) return;
    if (pendingCategories) return pendingCategories;
    const epoch = privacyEpoch;
    const controller = new AbortController();
    categoryController = controller;
    const signal = combineSignals(controller.signal, AbortSignal.timeout(2500));
    pendingCategories = fetch('/api/local-network-usage', { cache: 'no-store', signal })
      .then(response => response.ok ? response.json() : null)
      .then(sample => {
        if (signal.aborted || epoch !== privacyEpoch || privateHistoryEnabled() || !sample?.session) return;
        for (const kind of ['metadata', 'audio']) addCategory(kind, categoryDelta(backendSample, sample, kind));
        backendSample = sample;
        if (analysis.open) renderCategories();
      }).catch(() => {}).finally(() => {
        if (categoryController !== controller) return;
        pendingCategories = undefined;
        categoryController = undefined;
      });
    return pendingCategories;
  }

  function cancelCategorySample() {
    categoryController?.abort();
    categoryController = undefined;
    pendingCategories = undefined;
  }

  function updateCategoryTimer() {
    clearInterval(categoryTimer);
    if ((analysis.open || native) && !document.hidden && playing && networkMode() !== 'offline' && !privateHistoryEnabled()) {
      categoryTimer = setInterval(sampleBackend, analysis.open ? 5000 : 15000);
    }
  }

  function resetCategoryObservation() {
    cancelCategorySample();
    privacyEpoch++;
    pendingBytes = 0;
    observedAfter = performance.now();
    backendSample = undefined;
    updateSample = undefined;
    renderCategories();
    if (native || analysis.open || playing) sampleBackend();
    updateCategoryTimer();
  }

  function readDays() {
    const value = read('localStorage', key, null) ?? (native ? {} : read('localStorage', legacyKey, {}));
    return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  }

  function render() {
    renderCategories();
    const { today, week, month, calendarMonth } = summarizeNetworkDays(days, new Date());
    [session, today, week, month, calendarMonth].forEach((bytes, index) => {
      outputs[index].textContent = bytes === null ? translate('Not measured') : formatMb(bytes);
    });
    note.textContent = translate(native
      ? 'Totals and alerts count observed external response bodies since this update. Local transfers are excluded. Some requests, uploads and network overhead are missing.'
      : 'The browser reports visible external resource transfers. Locally proxied and opaque traffic may be missing.');
    direction.hidden = !native;
    if (native) {
      direction.textContent = !nativeUnavailable && sessionDirection ? translate('Raw Android traffic this session includes local transfers. Received {rx}, sent {tx}.',
        { rx: formatMb(sessionDirection.rx), tx: formatMb(sessionDirection.tx) })
        : translate('Session receive and send totals are unavailable.');
      const previous = read('localStorage', rawKey, null) ?? read('localStorage', legacyKey, {});
      const prior = summarizeNetworkDays(previous, new Date()).month;
      rawHistory.textContent = prior === null ? '' : translate('Before this update, Android recorded {total} in the last 30 days including local transfers.', { total: formatMb(prior) });
      rawHistory.hidden = prior === null;
      osUsage.hidden = false;
      for (const kind of ['wifi', 'mobile', 'vpn']) {
        const output = osUsage.querySelector('[data-transport="' + kind + '"]');
        output.textContent = osTransportMessage(osSample, kind);
      }
    }
    const reached = budgetReached(month, budget);
    const message = reached ? translate('Network usage alert reached ({budget} MB in the last 30 days).', { budget }) : '';
    if (notice.textContent !== message) notice.textContent = message;
    openButton.classList.toggle('budget-reached', reached);
    openButton.title = message;
    const status = budgetSaveFailed
      ? 'Could not save the network usage alert on this device.'
      : budget === null
        ? 'Network usage alert is off.'
        : 'Network usage alert saved for {budget} MB.';
    const budgetMessage = reached && !budgetSaveFailed ? message : translate(status, { budget });
    if (budgetStatus.textContent !== budgetMessage) budgetStatus.textContent = budgetMessage;
  }

  function changeUsage(change) {
    const apply = () => {
      if (!unsaved) days = readDays();
      if (change() === false) return;
      try {
        localStorage.setItem(key, JSON.stringify(days));
        unsaved = false;
      } catch {
        unsaved = true;
      }
      render();
    };
    if (navigator.locks) navigator.locks.request(key, apply).catch(() => {});
    else apply();
  }

  function recordBytes(bytes) {
    if (privateHistoryEnabled()) return;
    const now = new Date();
    const date = dateKey(now);
    changeUsage(() => {
      const previous = days[date];
      if (bytes === 0 && session !== null && validBytes(previous?.total)) return false;
      session = (session ?? 0) + bytes;
      const total = validBytes(previous) ? previous : validBytes(previous?.total) ? previous.total : 0;
      days[date] = {
        day: date, zone: Intl.DateTimeFormat().resolvedOptions().timeZone, total: total + bytes
      };
      const cutoff = daysAgo(now, 30);
      for (const previous of Object.keys(days)) {
        const [year, month, number] = previous.split('-').map(Number);
        if (new Date(year, month - 1, number) < cutoff) delete days[previous];
      }
    });
  }

  if (native) {
    sampleBackend();
    let last = read('sessionStorage', NATIVE_SAMPLE_KEY, null);
    window.addEventListener('musicy-native-usage', event => { osSample = event.detail; render(); });
    window.addEventListener('musicy-native-traffic', event => {
      const sample = event.detail;
      const delta = nativeTrafficDelta(last, sample);
      if (delta === null) {
        nativeUnavailable = true;
        render();
        return;
      }
      const wasUnavailable = nativeUnavailable;
      nativeUnavailable = false;
      const split = nativeDirectionDelta(last, sample);
      if (last?.session !== sample.session || !validBytes(last.bytes) || sample.bytes >= last.bytes) {
        last = sample;
        try { sessionStorage.setItem(NATIVE_SAMPLE_KEY, JSON.stringify(last)); } catch {}
      }
      if (!privateHistoryEnabled()) {
        if (split) sessionDirection = { rx: (sessionDirection?.rx ?? 0) + split.rx, tx: (sessionDirection?.tx ?? 0) + split.tx };
        else if (delta) sessionDirection = null;
        if (wasUnavailable || analysis.open) render();
      }
    });
  }
  if (globalThis.PerformanceObserver?.supportedEntryTypes?.includes('resource')) {
    const observer = new PerformanceObserver(list => {
      let bytes = 0;
      for (const entry of list.getEntries()) {
        if (entry.startTime < observedAfter || privateHistoryEnabled()) continue;
        bytes += browserTransferBytes(entry);
        const category = browserResponseCategory(entry);
        if (category) addCategory(category.kind, category.bytes);
      }
      if (bytes > 0 && !native) recordBytes(bytes);
      else if (analysis.open) renderCategories();
    });
    observer.observe({ type: 'resource', buffered: true });
  }

  window.addEventListener('musicy-update-usage', event => {
    if (!validBytes(event.detail?.bytes) || typeof event.detail?.session !== 'string') return;
    const next = { session: event.detail.session, bytes: { update: event.detail.bytes } };
    addCategory('update', categoryDelta(updateSample, next, 'update'));
    updateSample = privateHistoryEnabled() ? undefined : next;
    if (analysis.open) renderCategories();
  });
  document.addEventListener('musicy-private-history', resetCategoryObservation);
  document.addEventListener('musicy-network-policy', () => {
    if (networkMode() === 'offline') cancelCategorySample();
    else if (native || analysis.open || playing) sampleBackend();
    updateCategoryTimer();
  });
  document.addEventListener('musicy-playback-state', event => {
    const next = Boolean(event.detail?.playing);
    if (next === playing) return;
    playing = next;
    updateCategoryTimer();
    cancelCategorySample();
    sampleBackend();
  });
  openButton.onclick = () => {
    render();
    analysis.showModal();
    sampleBackend();
    updateCategoryTimer();
  };
  analysis.querySelector('#refreshUsage').onclick = () => { render(); sampleBackend(); };
  analysis.addEventListener('close', () => { updateCategoryTimer(); cancelCategorySample(); });
  budgetInput.value = budget ?? '';
  budgetForm.onsubmit = event => {
    event.preventDefault();
    const next = parseBudgetMb(budgetInput.value);
    try {
      localStorage.setItem(BUDGET_KEY, JSON.stringify(next));
      budget = next;
      budgetSaveFailed = false;
    } catch {
      budgetSaveFailed = true;
    }
    render();
  };
  window.addEventListener('storage', event => {
    if (event.key === key && !unsaved) days = readDays();
    else if (event.key === BUDGET_KEY) {
      budget = parseBudgetMb(read('localStorage', BUDGET_KEY, null));
      budgetInput.value = budget ?? '';
      budgetSaveFailed = false;
    } else return;
    render();
  });
  document.addEventListener('musicy-language', render);
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) cancelCategorySample();
    else {
      render();
      if (native || analysis.open || playing) sampleBackend();
    }
    updateCategoryTimer();
  });
  analysis.querySelector('#clearUsage').onclick = () => {
    if (!confirm(translate('Clear Musicy’s local network usage history, including this session?'))) return;
    changeUsage(() => {
      session = null;
      sessionDirection = null;
      if (native) {
        try {
          localStorage.removeItem(rawKey);
          localStorage.removeItem(legacyKey);
        } catch {}
      }
      days = {};
      categorized = {};
      resetCategoryObservation();
    });
  };
  render();
  openButton.disabled = false;
}
