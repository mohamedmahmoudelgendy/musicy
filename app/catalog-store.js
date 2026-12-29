import { isSmartAudio, SMART_AGE, SMART_CACHE_BYTES } from './smart-cache.js';

let opening;
const CACHE_AGE = 7 * 24 * 60 * 60 * 1000;
const CACHE_BYTES = 150 * 1024 * 1024;
const cacheStores = ['directories', 'temporaryAudio'];
const cacheSweepInterval = 15 * 60_000;
let nextCacheSweep = 0;
let backgroundSweep;
const directoryBytes = entry => new TextEncoder().encode(JSON.stringify(entry)).length;
const policies = {
  directories: { limit: 80, age: entry => entry.directory.fetchedAt, protected: entry => entry.id.startsWith('device-'),
    size: entry => entry.cachedBytes ?? directoryBytes(entry) },
  temporaryAudio: { limit: 30, age: entry => entry.cachedAt, protected: () => false,
    size: entry => entry.size ?? entry.blob?.size ?? 0 }
};

function database() {
  if (!opening) {
    opening = new Promise((resolve, reject) => {
      const request = indexedDB.open('aymmora-identity-catalog', 4);
      request.onupgradeneeded = event => {
        if (event.oldVersion < 1) {
          request.result.createObjectStore('directories', { keyPath: 'id' });
          request.result.createObjectStore('files');
        }
        if (event.oldVersion < 2) request.result.createObjectStore('temporaryAudio', { keyPath: 'id' });
        if (event.oldVersion < 3) request.result.createObjectStore('deletedDeviceTracks');
        if (event.oldVersion < 4) request.transaction.objectStore('files').createIndex('recordingMatch', 'matchKey');
      };
      request.onsuccess = () => {
        request.result.onversionchange = () => {
          request.result.close();
          opening = undefined;
        };
        resolve(request.result);
      };
      request.onerror = () => { opening = undefined; reject(request.error); };
    });
  }
  return opening;
}

async function read(store, operation) {
  const db = await database();
  return new Promise((resolve, reject) => {
    const request = operation(db.transaction(store).objectStore(store));
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function mutate(name, operation, signal) {
  const db = await database();
  signal?.throwIfAborted();
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(name, 'readwrite');
    const abort = () => transaction.abort();
    signal?.addEventListener('abort', abort, { once: true });
    transaction.onabort = () => {
      signal?.removeEventListener('abort', abort);
      reject(signal?.reason || transaction.error);
    };
    transaction.oncomplete = () => {
      signal?.removeEventListener('abort', abort);
      resolve(result);
    };
    const result = operation(transaction.objectStore(name));
  });
}

function isFresh(entry, policy, now) {
  const time = policy.age(entry);
  return Number.isFinite(time) && time <= now && now - time < CACHE_AGE;
}

export function cachePlan(rows, now) {
  const recent = [];
  const removed = [];
  const protectedRows = [];
  const counts = new Map();
  let bytes = 0;
  for (const row of rows) {
    const policy = policies[row.store];
    if (policy.protected(row.entry)) protectedRows.push(row);
    else if (!isFresh(row.entry, policy, now)) removed.push(row);
    else recent.push({ ...row, size: policy.size(row.entry), time: policy.age(row.entry) });
  }
  recent.sort((a, b) => b.time - a.time || Number(Boolean(b.pending)) - Number(Boolean(a.pending)));
  const kept = [];
  for (const row of recent) {
    const count = counts.get(row.store) || 0;
    if (count >= policies[row.store].limit) {
      removed.push(row);
    } else {
      counts.set(row.store, count + 1);
      kept.push(row);
      bytes += row.size;
    }
  }
  while (bytes > CACHE_BYTES && kept.length) {
    const oldest = kept.pop();
    removed.push(oldest);
    bytes -= oldest.size;
  }
  return { kept: [...protectedRows, ...kept], removed };
}

export function smartCachePlan(rows, value, now) {
  const removed = [];
  const retained = [];
  const smart = [];
  let bytes = policies.temporaryAudio.size(value.entry);
  let smartBytes = bytes;
  let audioCount = 1;
  if (!isSmartAudio(value.entry, now)) return { kept: rows, removed };
  for (const row of rows) {
    const policy = policies[row.store];
    if (policy.protected(row.entry)) {
      retained.push(row);
      continue;
    }
    const smartEntry = row.entry.provenance === 'smart-provider-download';
    if (!isFresh(row.entry, policy, now) || (smartEntry && !isSmartAudio(row.entry, now))) {
      removed.push(row);
      continue;
    }
    if (row.store === value.store && row.entry.id === value.entry.id) {
      if (!smartEntry) return { kept: rows, removed: [] };
      continue;
    }
    const size = policy.size(row.entry);
    bytes += size;
    if (row.store === 'temporaryAudio') audioCount++;
    if (smartEntry) {
      smartBytes += size;
      smart.push({ ...row, size });
    } else retained.push(row);
  }
  smart.sort((a, b) => (a.entry.lastUsed || a.entry.cachedAt) - (b.entry.lastUsed || b.entry.cachedAt));
  while (bytes > CACHE_BYTES || smartBytes > SMART_CACHE_BYTES || audioCount > policies.temporaryAudio.limit) {
    const oldest = smart.shift();
    if (!oldest) return { kept: rows, removed: [] };
    removed.push(oldest);
    audioCount--;
    bytes -= oldest.size;
    smartBytes -= oldest.size;
  }
  return { kept: [...retained, ...smart, { ...value, pending: true }], removed };
}

async function maintain(value, { evictBytes = 0, signal, smart = false } = {}) {
  const db = await database();
  signal?.throwIfAborted();
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(smart ? [...cacheStores, 'files'] : cacheStores, 'readwrite');
    const abort = () => transaction.abort();
    signal?.addEventListener('abort', abort, { once: true });
    let permanent;
    const rows = [];
    let result;
    let readCount = 0;
    let failure;
    // Imported tracks are discovered by the library's own query and never belong to this cache scan.
    const queries = [
      ['directories', IDBKeyRange.upperBound('device-', true)],
      ['directories', IDBKeyRange.lowerBound('device.')],
      ['temporaryAudio', undefined]
    ];
    if (smart) queries.push(['files', value.entry.id]);
    for (const [name, range] of queries) {
      const store = transaction.objectStore(name);
      const request = name === 'files' ? store.getKey(range) : store.getAll(range);
      request.onerror = () => { failure = request.error; };
      request.onsuccess = () => {
        if (name === 'files') permanent = request.result !== undefined;
        else rows.push(...request.result.map(entry => ({ store: name, entry })));
        if (++readCount !== queries.length) return;

        let next = rows;
        if (value) {
          const policy = policies[value.store];
          if (policy.protected(value.entry) || policy.size(value.entry) <= CACHE_BYTES) {
            next = rows.filter(row => row.store !== value.store || row.entry.id !== value.entry.id);
            next.push({ ...value, pending: true });
          }
        }
        const now = Date.now();
        result = smart
          ? permanent ? { kept: rows, removed: [] } : smartCachePlan(rows, value, now)
          : cachePlan(next, now);
        if (evictBytes) {
          let reclaimed = 0;
          let index = result.kept.length - 1;
          while (index >= 0 && reclaimed < evictBytes) {
            const row = result.kept[index--];
            if (policies[row.store].protected(row.entry)) continue;
            reclaimed += row.size;
            result.removed.push(row);
            result.kept.splice(index + 1, 1);
          }
        }
        for (const row of result.removed) {
          if (!row.pending) transaction.objectStore(row.store).delete(row.entry.id);
        }
        const incoming = result.kept.find(row => row.pending);
        if (incoming) {
          const write = transaction.objectStore(incoming.store).put(incoming.entry);
          write.onerror = () => { failure = write.error; };
        }
      };
    }
    transaction.oncomplete = () => {
      signal?.removeEventListener('abort', abort);
      const ids = result.removed.filter(row => row.store === 'directories' && !row.pending).map(row => row.entry.id);
      if (ids.length) document.dispatchEvent(new CustomEvent('musicy-catalog-evicted', { detail: ids }));
      const now = Date.now();
      nextCacheSweep = result.kept.reduce((deadline, row) => Number.isFinite(row.time)
        ? Math.min(deadline, row.time + CACHE_AGE) : deadline, now + cacheSweepInterval);
      resolve(result);
    };
    transaction.onabort = () => {
      signal?.removeEventListener('abort', abort);
      reject(signal?.reason || failure || transaction.error);
    };
  });
}

async function writeCache(store, entry) {
  try {
    return await maintain({ store, entry });
  } catch (error) {
    if (error?.name !== 'QuotaExceededError' || policies[store].protected(entry)) throw error;
    await maintain(undefined, { evictBytes: Math.max(policies[store].size(entry), 1024 * 1024) });
    return maintain({ store, entry });
  }
}

function cacheEntries(result, name) {
  return result.kept.filter(row => row.store === name).map(row => row.entry);
}

// Exact-content IDs are used only for new, explicitly user-imported local copies.
async function importDeviceFile(track, blob, fingerprint) {
  const id = 'device-sha256-' + fingerprint;
  const key = 'recording:' + id;
  if (!/^[a-f0-9]{64}$/.test(fingerprint) || track?.id !== id || track.recordingId !== key ||
      track.sourceType !== 'device' || !Number.isFinite(track.duration) || track.duration <= 0 ||
      !(blob instanceof Blob) || !blob.size || blob.size > 60 * 1024 * 1024) {
    throw new TypeError('Invalid local audio import.');
  }
  const db = await database();
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(['files', 'directories', 'deletedDeviceTracks'], 'readwrite');
    const files = transaction.objectStore('files');
    const directories = transaction.objectStore('directories');
    let failure, result, previousFile, previousDirectory, reads = 0;
    transaction.oncomplete = () => resolve(result);
    transaction.onabort = () => reject(failure || transaction.error || Error('Local audio import was cancelled.'));
    const fail = error => { failure = error; transaction.abort(); };
    function afterRead() {
      if (++reads !== 2) return;
      const existingTrack = previousDirectory?.directory?.tracks?.find(item => item.id === id && item.recordingId === key);
      // Never overwrite an unrelated or inconsistent existing record.
      if ((previousFile && (previousFile.fingerprint !== fingerprint || !previousFile.blob || previousFile.blob.size !== blob.size)) ||
          (previousDirectory && !existingTrack)) {
        fail(Error('Existing local audio metadata is inconsistent. No files were changed.'));
        return;
      }
      const directory = previousDirectory?.directory || { tracks: [track], albums: [] };
      const savedTrack = existingTrack || track;
      result = { track: savedTrack, directory, alreadyImported: Boolean(previousFile && previousDirectory) };
      if (result.alreadyImported) return;
      // One transaction commits both stores or rolls back the entire import.
      if (!previousFile) {
        const write = files.add({ blob, local: true, title: savedTrack.title, artist: savedTrack.artist,
          provenance: 'user-import', fingerprint }, key);
        write.onerror = () => { failure = write.error; };
      }
      if (!previousDirectory) {
        const write = directories.add({ id, directory });
        write.onerror = () => { failure = write.error; };
      }
      transaction.objectStore('deletedDeviceTracks').delete(id);
    }
    const fileRead = files.get(key);
    fileRead.onerror = () => { failure = fileRead.error; };
    fileRead.onsuccess = () => { previousFile = fileRead.result; afterRead(); };
    const directoryRead = directories.get(id);
    directoryRead.onerror = () => { failure = directoryRead.error; };
    directoryRead.onsuccess = () => { previousDirectory = directoryRead.result; afterRead(); };
  });
}

function localDirectoryTrack(entry, id) {
  const tracks = entry?.directory?.tracks;
  const track = tracks?.length === 1 ? tracks[0] : undefined;
  return track?.id === id && track.sourceType === 'device' && track.recordingId === 'recording:' + id ? track : undefined;
}

async function deviceLibrary() {
  const db = await database();
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(['files', 'directories', 'deletedDeviceTracks']);
    const files = transaction.objectStore('files');
    const directories = transaction.objectStore('directories').getAll(IDBKeyRange.bound('device-', 'device.', false, true));
    const deleted = transaction.objectStore('deletedDeviceTracks').getAllKeys();
    const tracks = [];
    directories.onsuccess = () => {
      for (const entry of directories.result) {
        const track = localDirectoryTrack(entry, entry.id);
        if (!track) continue;
        const file = files.getKey(track.recordingId);
        file.onsuccess = () => { if (file.result !== undefined) tracks.push(track); };
      }
    };
    transaction.oncomplete = () => resolve({ tracks, deleted: deleted.result });
    transaction.onabort = () => reject(transaction.error || Error('Could not read the local library.'));
  });
}

async function changeDeviceFile(id, update) {
  if (typeof id !== 'string' || !/^device-[\w-]+$/.test(id)) throw new TypeError('Invalid local track.');
  const db = await database();
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(['files', 'directories', 'deletedDeviceTracks'], 'readwrite');
    const files = transaction.objectStore('files');
    const directories = transaction.objectStore('directories');
    const directoryRead = directories.get(id);
    let failure, result;
    transaction.oncomplete = () => resolve(result);
    transaction.onabort = () => reject(failure || transaction.error || Error('Could not save the local library.'));
    directoryRead.onsuccess = () => {
      const entry = directoryRead.result;
      const track = localDirectoryTrack(entry, id);
      const key = 'recording:' + id;
      const fileRead = files.get(key);
      fileRead.onsuccess = () => {
        const file = fileRead.result;
        if (!track || !file?.local || !file.blob || (file.provenance && file.provenance !== 'user-import')) {
          failure = Error('The imported audio copy could not be found.');
          transaction.abort();
          return;
        }
        if (update) {
          const { title, artist, album, artworkUrl } = update;
          const next = { ...track, title, artist, album, artworkUrl };
          const directory = { ...entry.directory, tracks: [next] };
          directories.put({ ...entry, directory });
          // The audio blob and any import fingerprint are retained exactly.
          files.put({ ...file, title, artist, album, artworkUrl }, key);
          result = { track: next, directory };
        } else {
          files.delete(key);
          directories.delete(id);
          // Reconcile old app-state references after a crash or failed storage write.
          transaction.objectStore('deletedDeviceTracks').put(true, id);
        }
      };
    };
  });
}

async function currentDirectories() {
  const rows = await read('directories', store => store.getAll());
  const now = Date.now();
  return rows.filter(entry => policies.directories.protected(entry) || isFresh(entry, policies.directories, now));
}

async function savedAudio() {
  const db = await database();
  return new Promise((resolve, reject) => {
    const items = [];
    const request = db.transaction('files').objectStore('files').openCursor();
    request.onsuccess = () => {
      const cursor = request.result;
      if (!cursor) {
        resolve(items);
        return;
      }
      if (!String(cursor.key).startsWith('recording:device-')) {
        const { title, artist, blob } = cursor.value;
        items.push({ id: cursor.key, title, artist, size: blob?.size || 0 });
      }
      cursor.continue();
    };
    request.onerror = () => reject(request.error);
  });
}

export const catalogStore = {
  directories: currentDirectories,
  importDeviceFile,
  deviceLibrary,
  updateDeviceFile: changeDeviceFile,
  removeDeviceFile: id => changeDeviceFile(id),
  async maintain() {
    const result = await maintain();
    const directories = cacheEntries(result, 'directories').map(entry => ({
      id: entry.id,
      title: entry.directory.catalogArtist?.title || entry.directory.tracks?.[0]?.artist,
      trackCount: entry.directory.tracks?.length ?? 0,
      size: policies.directories.size(entry)
    }));
    const audio = cacheEntries(result, 'temporaryAudio').map(entry => ({
      id: entry.id, title: entry.title, artist: entry.artist, size: policies.temporaryAudio.size(entry), smart: isSmartAudio(entry)
    }));
    return { directories, audio };
  },
  maintainWhenDue() {
    if (backgroundSweep) return backgroundSweep;
    if (Date.now() < nextCacheSweep) return Promise.resolve();
    backgroundSweep = maintain().finally(() => { backgroundSweep = undefined; });
    return backgroundSweep;
  },
  cacheDirectory: async (id, directory) => {
    const entry = { id, directory };
    if (!id.startsWith('device-')) entry.cachedBytes = directoryBytes(entry);
    const result = await writeCache('directories', entry);
    return cacheEntries(result, 'directories').some(entry => entry.id === id);
  },
  removeDirectory: id => id.startsWith('device-') ? Promise.resolve() : mutate('directories', store => store.delete(id)),
  async cacheFile(id, entry, { smart = false, signal } = {}) {
    const cachedAt = Date.now();
    const row = { ...entry, id, temporary: true, cachedAt, size: entry.blob?.size ?? 0 };
    if (!smart) return writeCache('temporaryAudio', row);
    row.expiresAt = cachedAt + SMART_AGE;
    const result = await maintain({ store: 'temporaryAudio', entry: row }, { smart, signal });
    return result.kept.some(entry => entry.pending);
  },
  async touchSmartAudio(id) {
    const db = await database();
    return new Promise((resolve, reject) => {
      const transaction = db.transaction('temporaryAudio', 'readwrite');
      const store = transaction.objectStore('temporaryAudio');
      const request = store.get(id);
      request.onsuccess = () => {
        if (isSmartAudio(request.result)) store.put({ ...request.result, lastUsed: Date.now() });
      };
      transaction.oncomplete = resolve;
      transaction.onabort = () => reject(transaction.error);
    });
  },
  async promoteSmartAudio(id, signal) {
    const db = await database();
    signal?.throwIfAborted();
    return new Promise((resolve, reject) => {
      const transaction = db.transaction(['temporaryAudio', 'files'], 'readwrite');
      const abort = () => transaction.abort();
      const temporary = transaction.objectStore('temporaryAudio');
      const files = transaction.objectStore('files');
      let saved = false;
      signal?.addEventListener('abort', abort, { once: true });
      const request = temporary.get(id);
      request.onsuccess = () => {
        const entry = request.result;
        if (!isSmartAudio(entry)) return;
        const existing = files.getKey(id);
        existing.onsuccess = () => {
          if (existing.result === undefined) {
            const { id, temporary: transient, cachedAt, expiresAt, size, lastUsed, ...recording } = entry;
            files.add({ ...recording, provenance: 'provider-download' }, id);
          }
          temporary.delete(id);
          saved = true;
        };
      };
      transaction.oncomplete = () => {
        signal?.removeEventListener('abort', abort);
        resolve(saved);
      };
      transaction.onabort = () => {
        signal?.removeEventListener('abort', abort);
        reject(signal?.reason || transaction.error);
      };
    });
  },
  clearTemporaryAudio: () => mutate('temporaryAudio', store => store.clear()),
  removeTemporaryAudio: id => mutate('temporaryAudio', store => store.delete(id)),
  savedAudio,
  removeSavedAudio: id => String(id).startsWith('recording:device-')
    ? Promise.resolve() : mutate('files', store => store.delete(id)),
  savedFile: id => read('files', store => store.get(id)),
  matchingSavedFiles: key => key
    ? read('files', store => store.index('recordingMatch').getAll(key)) : Promise.resolve([]),
  temporaryFile: id => read('temporaryAudio', store => store.get(id)),
  async file(id) {
    const saved = await this.savedFile(id);
    if (saved) return saved;
    const cached = await read('temporaryAudio', store => store.get(id));
    if (cached && isFresh(cached, policies.temporaryAudio, Date.now())) return cached;
  },
  saveFile: (id, entry, signal) => mutate('files', store => store.put(entry, id), signal)
};
