const repo = 'mohamedmahmoudelgendy/musicy';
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
  const ready = release.assets.some(asset => asset?.name === assetName
    && asset.state === 'uploaded' && asset.browser_download_url === url && asset.size > 0);
  return ready ? { version, url } : null;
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
  document.querySelector('#androidInstalledVersion').textContent = 'Installed build: ' + installedCode;
  let nextCheck = 0;
  let checking = false;

  function showUpdate(update) {
    download.hidden = !update;
    if (update) download.href = update.url;
    else download.removeAttribute('href');
    settingsButton.classList.toggle('update-available', Boolean(update));
    if (update) settingsButton.setAttribute('aria-label', 'Settings, update available');
    else settingsButton.setAttribute('aria-label', 'Settings');
  }

  async function check(force = false) {
    if (checking || (!force && Date.now() < nextCheck)) return;
    checking = true;
    checkButton.disabled = true;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 12000);
    status.textContent = 'Checking GitHub...';
    try {
      const response = await fetch(endpoint, { signal: controller.signal, headers: { Accept: 'application/vnd.github+json' } });
      if (!response.ok && response.status !== 404) throw Error('GitHub unavailable');
      const update = response.ok ? updateFromRelease(await response.json(), installedCode) : null;
      showUpdate(update);
      status.textContent = update ? 'Update available: build ' + update.version + '.' : 'No newer Android release found.';
      nextCheck = Date.now() + intervalMs;
    } catch {
      status.textContent = 'Could not check GitHub. Try again when you are online.';
      nextCheck = Date.now() + retryMs;
    } finally {
      clearTimeout(timeout);
      checking = false;
      checkButton.disabled = false;
    }
  }

  checkButton.onclick = () => check(true);
  function showInstallStatus(message) {
    installStatus.hidden = false;
    installStatus.textContent = message;
  }
  window.addEventListener('musicy-update-status', event => showInstallStatus(event.detail));
  download.addEventListener('click', () => showInstallStatus('Starting download...'));
  settingsButton.addEventListener('click', () => check());
  document.addEventListener('visibilitychange', () => { if (!document.hidden) check(); });
  setInterval(() => { if (!document.hidden) check(); }, intervalMs);
  check();
}
