const key = 'musicy-network-days-v1';
const day = (date) => [date.getFullYear(), date.getMonth()+1, date.getDate()].join('-');

export function bindPreferences() {
  const settings = document.querySelector('#settingsDialog');
  const analysis = document.querySelector('#analysisDialog');
  const clear = document.querySelector('#clearUsage');
  const quality = document.querySelector('#alphaQuality');
  let session = 0;
  function read() {
    try { return JSON.parse(localStorage.getItem(key)) || {}; } catch { return {}; }
  }
  let days = read();

  function render() {
    const now = new Date();
    const today = days[day(now)] || 0;
    let week = 0;
    let month = 0;
    for (let offset = 0; offset < 30; offset++) {
      const date = new Date(now.getFullYear(),now.getMonth(),now.getDate()-offset);
      const bytes = days[day(date)] || 0;
      if (offset < 7) week += bytes;
      month += bytes;
    }
    for (const [i,bytes] of [session,today,week,month].entries()) {
      analysis.querySelectorAll('output')[i].textContent = (bytes/1_000_000).toFixed(2)+' MB';
    }
  }

  function save() {
    try { localStorage.setItem(key,JSON.stringify(days)); } catch { /* keep session usable */ }
  }
  function update(change) {
    const apply = () => { days = read(); change(); save(); if (analysis.open) render(); };
    if (navigator.locks) navigator.locks.request(key,apply).catch(() => {});
    else apply();
  }
  window.addEventListener('storage', event => {
    if (event.key !== key) return;
    days = read();
    if (analysis.open) render();
  });
  if (globalThis.PerformanceObserver?.supportedEntryTypes.includes('resource')) {
    const observer = new PerformanceObserver(list => {
      let bytes = 0;
      for (const entry of list.getEntries()) {
        if (!/^https?:/.test(entry.name)) continue;
        // A cache hit or an opaque response can expose zero wire bytes.
        bytes += entry.transferSize;
      }
      if (!bytes) return;
      const now = new Date();
      const date = day(now);
      session += bytes;
      update(() => {
        days[date] = (days[date] || 0) + bytes;
        for (const date of Object.keys(days)) {
          const [year,month,number] = date.split('-').map(Number);
          if (new Date(year,month-1,number) < new Date(now.getFullYear(),now.getMonth(),now.getDate()-29)) delete days[date];
        }
      });
    });
    observer.observe({type:'resource',buffered:true});
  }

  quality.value = localStorage.getItem('alpha-quality') || 'normal';
  quality.onchange = () => localStorage.setItem('alpha-quality',quality.value);
  const openSettings = document.querySelector('#openSettings');
  const openAnalysis = document.querySelector('#openAnalysis');
  openSettings.onclick = () => settings.showModal();
  openAnalysis.onclick = () => { render(); analysis.showModal(); };
  openSettings.disabled = openAnalysis.disabled = false;
  clear.onclick = () => {
    if (!confirm('Clear Musicy’s local network usage history, including this session?')) return;
    session = 0;
    update(() => { days = {}; });
  };
}
