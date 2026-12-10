const CACHE_NAME = 'alpha-music-v18.1';

const APP_SHELL = [
  './',
  './index.html', './preferences.js', './android-updates.js',
  './official-player.js',
  './vendor-ui.css',
  './vendor-ui.js',
  './styles.css',
  './abort.js', './app.js', './alpha.css', './discovery.js', './device.js', './listening-cache.js', './global-seed.json',
  './catalog.js', './collection-history.js',
  './catalog-index.json',
  './catalog-sqlite.js',
  './sqlite3.wasm',
  './catalog-store.js',
  './local-catalog.js',
  './search-keys.js',
  './search-results.js',
  './search-session.js',
  './search-track-row.js',
  './catalog-audio-tags.js',
  './official-catalog.js',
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
  './library-view.js',
  './mobile-home.js',
  './mobile-player.js',
  './mobile-player-styles.css',
  './mobile-styles.css',
  './playback.js',
  './playback-queue.js',
  './player-controls.js',
  './player-shell.js',
  './player-styles.css',
  './player-view.js',
  './windows-transport.js',
  './playlist-dialogs.js',
  './queue-styles.css',
  './queue-view.js',
  './search-styles.css',
  './search-view.js',
  './shell-styles.css',
  './sonora-hero.webp', './genre-artwork.png',
  './track-styles.css',
  './track-context-menu.js',
  './track-views.js',
  './ui-elements.js',
  './manifest.webmanifest',
  './icons/icon.svg',
  './icons/icon-192.png',
  './icons/icon-512.png'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(APP_SHELL)).then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith('alpha-music-') && k !== CACHE_NAME).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

const bundledPaths = new Set(APP_SHELL.map(path => new URL(path, self.location.href).pathname));

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin || url.search || !bundledPaths.has(url.pathname)) {
    return;
  }

  if (request.headers.has('range')) {
    event.respondWith(fetch(request).catch(() => caches.match(request)));
    return;
  }

  // Network-first for HTML, JS, CSS, and manifest so updates always apply immediately
  const isCodeOrDoc = /\.(html|js|css|webmanifest)$/i.test(url.pathname) || url.pathname.endsWith('/');
  if (isCodeOrDoc) {
    event.respondWith(
      fetch(request, { cache: 'no-cache' })
        .then((response) => {
          if (response && response.status === 200 && response.type === 'basic') {
            const copy = response.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(request, copy));
          }
          return response;
        })
        .catch(() => caches.match(request, { ignoreSearch: true }))
    );
    return;
  }

  // Cache-first for static assets
  event.respondWith(
    caches.match(request).then((cached) => {
      if (cached) return cached;
      return fetch(request).then((response) => {
        if (response && response.status === 200 && response.type === 'basic') {
          const copy = response.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(request, copy));
        }
        return response;
      });
    })
  );
});

