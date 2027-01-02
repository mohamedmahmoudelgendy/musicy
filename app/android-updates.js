import { decideRequest, networkMode } from './network-policy.js';
import { translate } from './interface-preferences.js';

const repo = 'mohamedmahmoudelgendy/musicy-releases';
const endpoint = 'https://api.github.com/repos/' + repo + '/releases/latest';
const downloadRoot = 'https://github.com/' + repo + '/releases/download/';
const assetName = 'Musicy-android.apk';
const intervalMs = 4 * 60 * 60 * 1000;
const retryMs = 5 * 60 * 1000;

export function updateFromRelease(release, installedCode) {
  const tag = release?.tag_name;
  const match = typeof tag === 'string' && /^android-v([1-9][0-9]{0,8})$/.exec(tag);
  if (!match || release.draft || release.prerelease) return null;
  const version = Number(match[1]);
  if (!(version > installedCode) || !Array.isArray(release.assets)) return null;
  const url = downloadRoot + tag + '/' + assetName;
  const asset = release.assets.find(asset => asset?.name === assetName
    && asset.state === 'uploaded' && asset.browser_download_url === url && Number.isSafeInteger(asset.size)
    && asset.size > 0 && asset.size <= 512 * 1024 * 1024);
  return asset ? { version, url, size: asset.size } : null;
}

export function mayCheckUpdate({ mode, forced, checking, now, nextCheck, hidden = false }) {
  return mode !== 'offline' && !checking && (forced || (mode === 'normal' && !hidden && now >= nextCheck));
}

export function bindAndroidUpdates() {
  if (!navigator.userAgent.includes('MusicyAndroid')) return;
  const installedCode = Number(new URLSearchParams(location.search).get('androidVersionCode'));
  if (!Number.isSafeInteger(installedCode) || installedCode <= 0) return;
  const panel = document.querySelector('#androidUpdates');
  const status = document.querySelector('#androidUpdateStatus');
  const download = document.querySelector('#androidUpdateDownload');
  const installStatus = document.querySelector('#androidUpdateInstallStatus');
  const checkButton = document.querySelector('#androidUpdateCheck');
  const settingsButton = document.querySelector('#openSettings');
  panel.hidden = false;
  const cancel = document.createElement('a');
  cancel.className = 'btn btn-secondary';
  cancel.href = '/musicy-native/cancel-update';
  cancel.textContent = 'Cancel update download';
  panel.append(cancel);
  const wifi = document.createElement('p');
  wifi.textContent = 'APK updates download only on unmetered Wi-Fi.';
  panel.append(wifi);
  document.querySelector('#androidInstalledVersion').textContent = 'Installed build: ' + installedCode;
  let nextCheck = 0;
  let checking = false;
  let checkController;
  let automaticCheck = false;
  let availableUpdate;
  let lastChecked;
  const checkedAt = document.createElement('p');
  status.after(checkedAt);
  function updateLastCheck() {
    checkedAt.textContent = lastChecked ? translate('Last checked {time}', { time: lastChecked.toLocaleString(document.documentElement.lang) }) : '';
  }
  document.addEventListener('musicy-language', updateLastCheck);

  function showUpdate(update) {
    availableUpdate = update;
    download.hidden = !update;
    if (update) download.href = update.url;
    else download.removeAttribute('href');
    settingsButton.classList.toggle('update-available', Boolean(update));
    if (update) settingsButton.setAttribute('aria-label', 'Settings, update available');
    else settingsButton.setAttribute('aria-label', 'Settings');
  }

  async function check(force = false, startup = false) {
    if (networkMode() === 'offline') {
      checkController?.abort();
      showUpdate(null);
      status.textContent = 'Update checks are disabled in offline-only mode.';
      return;
    }
    if (!force && decideRequest({ kind: 'update', trigger: startup ? 'startup' : 'background' }).decision !== 'allow') {
      if (automaticCheck) checkController?.abort();
      if (Date.now() < nextCheck) return;
      status.textContent = 'Use Check for updates to check manually.';
      return;
    }
    if (!mayCheckUpdate({ mode: networkMode(), forced: force, checking, now: Date.now(), nextCheck, hidden: document.hidden })) return;
    checking = true;
    automaticCheck = !force;
    checkButton.disabled = true;
    const controller = new AbortController();
    checkController = controller;
    const timeout = setTimeout(() => controller.abort(), 12000);
    status.textContent = 'Checking GitHub...';
    try {
      const response = await fetch(endpoint, { signal: controller.signal, headers: { Accept: 'application/vnd.github+json' } });
      if (!response.ok && response.status !== 404) throw Error('GitHub unavailable');
      const update = response.ok ? updateFromRelease(await response.json(), installedCode) : null;
      if (controller.signal.aborted || networkMode() === 'offline') return;
      showUpdate(update);
      status.textContent = update ? translate('Update available • Build {version} • {size} MB', {
        version: update.version, size: (update.size / 1024 ** 2).toFixed(1)
      }) : translate('No newer Android release found.');
      nextCheck = Date.now() + intervalMs;
    } catch {
      if (networkMode() === 'offline') {
        showUpdate(null);
        status.textContent = 'Update checks are disabled in offline-only mode.';
      } else if (!automaticCheck || decideRequest({ kind: 'update', trigger: startup ? 'startup' : 'background' }).decision === 'allow') {
        status.textContent = 'Could not check GitHub. Try again when you are online.';
        nextCheck = Date.now() + retryMs;
      }
    } finally {
      lastChecked = new Date();
      updateLastCheck();
      clearTimeout(timeout);
      checkController = undefined;
      automaticCheck = false;
      checking = false;
      checkButton.disabled = false;
    }
  }

  checkButton.onclick = () => check(true);
  function showInstallStatus(message) {
    installStatus.hidden = false;
    installStatus.textContent = message;
  }
  document.addEventListener('musicy-network-policy', () => check());
  window.addEventListener('musicy-update-status', event => showInstallStatus(event.detail));
  download.addEventListener('click', event => {
    if (networkMode() === 'offline') {
      event.preventDefault();
      showInstallStatus('Turn off offline-only mode before downloading an update.');
      return;
    }
    if (decideRequest({ kind: 'update', download: true }).decision !== 'allow') {
      event.preventDefault();
      showInstallStatus('Connect to unmetered Wi-Fi before starting the update.');
      return;
    }
    if (!availableUpdate || !confirm(translate('Download build {version} on unmetered Wi-Fi? ({size} MB)', {
      version: availableUpdate.version, size: (availableUpdate.size / 1024 ** 2).toFixed(1)
    }))) {
      event.preventDefault();
      return;
    }
    showInstallStatus('Starting download...');
  });
  document.addEventListener('musicy-network-activity', () => check());
  document.addEventListener('visibilitychange', () => check());
  setInterval(() => { if (!document.hidden) check(); }, intervalMs);
  check(false, true);
}
