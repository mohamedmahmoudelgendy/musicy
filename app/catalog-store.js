let opening;

function database() {
  if (!opening) {
    opening = new Promise((resolve, reject) => {
      const request = indexedDB.open('aymmora-identity-catalog', 1);
      request.onupgradeneeded = () => {
        request.result.createObjectStore('directories', { keyPath: 'id' });
        request.result.createObjectStore('files');
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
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

async function write(store, value, key) {
  const db = await database();
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(store, 'readwrite');
    if (key === undefined) transaction.objectStore(store).put(value);
    else transaction.objectStore(store).put(value, key);
    transaction.oncomplete = resolve;
    transaction.onabort = () => reject(transaction.error);
    transaction.onerror = () => reject(transaction.error);
  });
}

export const catalogStore = {
  directories: () => read('directories', (store) => store.getAll()),
  cacheDirectory: (id, directory) => write('directories', { id, directory }),
  file: (id) => read('files', (store) => store.get(id)),
  saveFile: (id, entry) => write('files', entry, id)
};
