let opening;
const CACHE_AGE = 7 * 24 * 60 * 60 * 1000;
const CACHE_BYTES = 150 * 1024 * 1024;
const cacheStores = ['directories', 'temporaryAudio'];
const directoryBytes = entry => new TextEncoder().encode(JSON.stringify(entry)).length;
const policies = {
  directories: { limit: 80, age: entry => entry.directory.fetchedAt, protected: entry => entry.id.startsWith('device-'),
    size: entry => entry.cachedBytes ?? directoryBytes(entry) },
  temporaryAudio: { limit: 30, age: entry => entry.cachedAt, protected: () => false,
    size: entry => entry.blob?.size || 0 }
};

function database() {
  if (!opening) {
    opening = new Promise((resolve, reject) => {
      const request = indexedDB.open('aymmora-identity-catalog', 2);
      request.onupgradeneeded = event => {
        if (event.oldVersion < 1) {
          request.result.createObjectStore('directories', { keyPath: 'id' });
          request.result.createObjectStore('files');
        }
        request.result.createObjectStore('temporaryAudio', { keyPath: 'id' });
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

async function mutate(name, operation) {
  const db = await database();
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(name, 'readwrite');
    const result = operation(transaction.objectStore(name));
    transaction.oncomplete = () => resolve(result);
    transaction.onabort = () => reject(transaction.error);
  });
}

function isFresh(entry, policy, now) {
  return Number.isFinite(policy.age(entry)) && now - policy.age(entry) < CACHE_AGE;
}

function cachePlan(rows, now) {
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

async function maintain(value, { evictBytes = 0 } = {}) {
  const db = await database();
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(cacheStores, 'readwrite');
    const rows = [];
    let result;
    let readCount = 0;
    let failure;
    for (const name of cacheStores) {
      const request = transaction.objectStore(name).getAll();
      request.onerror = () => { failure = request.error; };
      request.onsuccess = () => {
        rows.push(...request.result.map(entry => ({ store: name, entry })));
        if (++readCount !== cacheStores.length) return;

        let next = rows;
        if (value) {
          const policy = policies[value.store];
          if (policy.protected(value.entry) || policy.size(value.entry) <= CACHE_BYTES) {
            next = rows.filter(row => row.store !== value.store || row.entry.id !== value.entry.id);
            next.push({ ...value, pending: true });
          }
        }
        result = cachePlan(next, Date.now());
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
        for (const row of result.removed) transaction.objectStore(row.store).delete(row.entry.id);
        const incoming = result.kept.find(row => row.pending);
        if (incoming) {
          const write = transaction.objectStore(incoming.store).put(incoming.entry);
          write.onerror = () => { failure = write.error; };
        }
      };
    }
    transaction.oncomplete = () => {
      const ids = result.removed.filter(row => row.store === 'directories' && !row.pending).map(row => row.entry.id);
      if (ids.length) document.dispatchEvent(new CustomEvent('musicy-catalog-evicted', { detail: ids }));
      resolve(result);
    };
    transaction.onabort = () => reject(failure || transaction.error);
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
  directories: async () => cacheEntries(await maintain(), 'directories'),
  async maintain() {
    const result = await maintain();
    return { directories: cacheEntries(result, 'directories'), audio: cacheEntries(result, 'temporaryAudio') };
  },
  cacheDirectory: async (id, directory) => {
    const entry = { id, directory };
    if (!id.startsWith('device-')) entry.cachedBytes = directoryBytes(entry);
    const result = await writeCache('directories', entry);
    return cacheEntries(result, 'directories').some(entry => entry.id === id);
  },
  removeDirectory: id => id.startsWith('device-') ? Promise.resolve() : mutate('directories', store => store.delete(id)),
  cacheFile: (id, entry) => writeCache('temporaryAudio', { ...entry, id, temporary: true, cachedAt: Date.now() }),
  removeTemporaryAudio: id => mutate('temporaryAudio', store => store.delete(id)),
  savedAudio,
  removeSavedAudio: id => String(id).startsWith('recording:device-')
    ? Promise.resolve() : mutate('files', store => store.delete(id)),
  async file(id) {
    const saved = await read('files', store => store.get(id));
    if (saved) return saved;
    const cached = await read('temporaryAudio', store => store.get(id));
    if (cached && isFresh(cached, policies.temporaryAudio, Date.now())) return cached;
  },
  saveFile: (id, entry) => mutate('files', store => store.put(entry, id))
};
