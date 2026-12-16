/**
 * A second home for the save file.
 *
 * localStorage stays the primary store because it is synchronous — the app can
 * still write it from `pagehide`, where an asynchronous write would never get
 * the chance to finish. IndexedDB is the belt to that braces: written a moment
 * afterwards, and read back only when localStorage turns up empty, which is
 * what a cleared cache or a reinstalled app looks like from in here.
 *
 * Every call swallows its own failures and resolves to a plain value. Private
 * browsing, a blocked upgrade and a locked-up database all have to end as
 * "no mirror available" rather than as an exception the caller has to catch,
 * because none of them is a reason to stop the scoring app from working.
 */

const DB_NAME = 'tarneeb-scorer';
const DB_VERSION = 1;
const STORE = 'state';
const RECORD = 'current';
const TIMEOUT_MS = 3000;

/** Safari can leave an IndexedDB request pending forever; never wait on one. */
function withTimeout(promise, ms = TIMEOUT_MS) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('indexedDB timed out')), ms);
    promise.then(
      (value) => { clearTimeout(timer); resolve(value); },
      (error) => { clearTimeout(timer); reject(error); },
    );
  });
}

function openDb() {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined' || !indexedDB) {
      reject(new Error('no indexedDB'));
      return;
    }
    let request;
    try {
      request = indexedDB.open(DB_NAME, DB_VERSION);
    } catch (error) {
      reject(error);
      return;
    }
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE);
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error('indexedDB open failed'));
    request.onblocked = () => reject(new Error('indexedDB blocked'));
  });
}

async function withStore(mode, run) {
  let db = null;
  try {
    db = await withTimeout(openDb());
    return await withTimeout(new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, mode);
      const store = tx.objectStore(STORE);
      let result;
      try {
        result = run(store);
      } catch (error) {
        reject(error);
        return;
      }
      tx.oncomplete = () => resolve(result && result.value !== undefined ? result.value : result);
      tx.onerror = () => reject(tx.error || new Error('indexedDB transaction failed'));
      tx.onabort = () => reject(tx.error || new Error('indexedDB transaction aborted'));
    }));
  } catch {
    return null;
  } finally {
    try { if (db) db.close(); } catch { /* already gone */ }
  }
}

/** Write a copy of the save. Resolves true when it landed. */
export async function mirrorSave(state) {
  const record = { savedAt: new Date().toISOString(), state };
  const ok = await withStore('readwrite', (store) => {
    store.put(record, RECORD);
    return true;
  });
  return ok === true;
}

/** The mirrored save, or null when there is nothing to read. */
export async function mirrorLoad() {
  return withStore('readonly', (store) => {
    const holder = { value: null };
    const request = store.get(RECORD);
    request.onsuccess = () => { holder.value = request.result || null; };
    return holder;
  });
}

/**
 * Forget the mirror. Called when the user erases their history on purpose,
 * so that the next launch does not helpfully restore what they deleted.
 */
export async function mirrorClear() {
  const ok = await withStore('readwrite', (store) => {
    store.delete(RECORD);
    return true;
  });
  return ok === true;
}
