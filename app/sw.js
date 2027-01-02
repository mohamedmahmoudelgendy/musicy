const CACHE_NAME = 'alpha-music-v19-preview.26';

const APP_SHELL = [
  './',
  './index.html', './preferences.js', './interface-preferences.js', './android-updates.js', './network-policy.js', './network-usage.js',
  './library-tools.js', './sleep-timer.js', './library-backup.js', './device-editor.js', './search-metadata.js', './chart-feed.js', './chart-artwork.js', './chart-actions.js', './playback-indicator.js',
  './playback-source.js', './recording-metadata.js', './search-history.js',
  './artist-identity.js', './artist-directory.js', './history-migration.js',
  './official-player.js',
  './vendor-ui.css',
  './vendor-ui.js',
  './styles.css',
  './abort.js', './app.js', './alpha.css', './inferno.css', './discovery.js', './device.js', './listening-cache.js',
  './catalog.js', './collection-history.js',
  './metadata-seed.json',
  './catalog-sqlite.js',
  './sqlite3.wasm',
  './catalog-store.js',
  './local-catalog.js', './catalog-refresh.js', './catalog-refresh-selection.js',
  './search-keys.js',
  './search-results.js',
  './search-session.js',
  './search-track-row.js',
  './catalog-audio-tags.js',
  './offline-audio.js',
  './recording-audio.js',
  './recording-match.js',
  './storage.js',
  './app-dom.js',
  './app-state.js',
  './artist-playlists.js',
  './collection-artwork.js',
  './context-menu-styles.css',
  './dialog-styles.css',
  './home-styles.css',
  './ids.js',
  './library-styles.css',
  './library-view.js', './library-order.js',
  './mobile-home.js',
  './mobile-player.js',
  './mobile-player-styles.css',
  './mobile-styles.css',
  './playback.js', './playback-preferences.js', './smart-offline.js', './smart-cache.js', './smooth-playback.js',
  './playback-diagnostics.js',
  './system-playback.js',
  './playback-queue.js',
  './player-controls.js',
  './player-shell.js',
  './player-styles.css',
  './player-view.js',
  './windows-transport.js',
  './playlist-dialogs.js',
  './queue-styles.css',
  './queue-view.js', './queue-reorder.js',
  './search-styles.css',
  './search-view.js',
  './shell-styles.css',
  './sonora-hero.webp', './genre-artwork.png',
  './track-styles.css',
  './track-context-menu.js',
  './track-views.js',
  './ui-elements.js',
  './manifest.webmanifest',
  './icons/icon.svg', './icons/musicy-mark.svg', './icons/wordmark-light.svg', './icons/wordmark-dark.svg',
  './icons/icon-192.png',
  './icons/icon-512.png'
];

self.addEventListener('install', (event) => {
  // A waiting worker leaves the current app and playback running until its last tab closes.
  const requests = APP_SHELL.map(path => new Request(new URL(path, self.location.href), { cache: 'reload' }));
  event.waitUntil(caches.open(CACHE_NAME).then(cache => cache.addAll(requests)));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(caches.keys().then(keys => Promise.all(keys
    .filter(key => key.startsWith('alpha-music-') && key !== CACHE_NAME)
    .map(key => caches.delete(key)))));
});

const bundledPaths = new Set(APP_SHELL.map(path => new URL(path, self.location.href).pathname));

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET' || request.headers.has('range')) return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin || url.search || !bundledPaths.has(url.pathname)) return;

  // Read the active app shell as one version, even while the server hosts the next build.
  event.respondWith(caches.open(CACHE_NAME).then(cache => cache.match(request))
    .then(cached => cached || fetch(request)));
});
