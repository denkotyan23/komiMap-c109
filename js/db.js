const DB_NAME = "ComiketMapDB";
const DB_VERSION = 3; // ストア追加のためバージョンアップ

function openDB() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);

    request.onupgradeneeded = (event) => {
      const db = event.target.result;

      if (!db.objectStoreNames.contains("maps")) {
        db.createObjectStore("maps", { autoIncrement: true });
      }
      if (!db.objectStoreNames.contains("circles")) {
        db.createObjectStore("circles", { autoIncrement: true });
      }
      if (!db.objectStoreNames.contains("users")) {
        db.createObjectStore("users", { autoIncrement: true });
      }
      if (!db.objectStoreNames.contains("pendingQueue")) {
        db.createObjectStore("pendingQueue", { keyPath: "key" });
      }
      if (!db.objectStoreNames.contains("meta")) {
        db.createObjectStore("meta", { keyPath: "key" });
      }
    };

    request.onsuccess = (event) => resolve(event.target.result);
    request.onerror = (event) => {
      console.error("IndexedDB エラー:", event.target.error);
      reject(event.target.error);
    };
  });
}

// 配列/オブジェクトを単一レコードとして取得
async function getAllData(storeName) {
  try {
    const db = await openDB();
    return new Promise((resolve, reject) => {
      if (!db.objectStoreNames.contains(storeName)) {
        resolve(null);
        return;
      }
      const tx = db.transaction(storeName, "readonly");
      const store = tx.objectStore(storeName);
      const req = store.getAll();
      req.onsuccess = () => resolve(req.result[0] || null);
      req.onerror = () => reject(req.error);
    });
  } catch (err) {
    console.error(`getAllData (${storeName}) エラー:`, err);
    return null;
  }
}

// データを上書き保存
async function saveData(storeName, data) {
  try {
    const db = await openDB();
    return new Promise((resolve, reject) => {
      if (!db.objectStoreNames.contains(storeName)) {
        reject(new Error(`Store '${storeName}' does not exist.`));
        return;
      }
      const tx = db.transaction(storeName, "readwrite");
      const store = tx.objectStore(storeName);
      store.clear();
      const req = store.add(data);
      req.onsuccess = () => resolve(true);
      req.onerror = () => reject(req.error);
    });
  } catch (err) {
    console.error(`saveData (${storeName}) エラー:`, err);
  }
}

// 再送キューに追加（同一サークルは最新状態で上書き）
async function enqueuePendingUpdate(item) {
  const key = `${item.userName}::${item.map}::${item.sname}::${item.circleName || ""}`;
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction("pendingQueue", "readwrite");
    const store = tx.objectStore("pendingQueue");
    const req = store.put({ ...item, key, queuedAt: Date.now() });
    req.onsuccess = () => resolve(true);
    req.onerror = () => reject(req.error);
  });
}

// 再送キューを全件取得
async function getPendingUpdates() {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction("pendingQueue", "readonly");
    const store = tx.objectStore("pendingQueue");
    const req = store.getAll();
    req.onsuccess = () => resolve(req.result || []);
    req.onerror = () => reject(req.error);
  });
}

// 再送キューから1件削除
async function removePendingUpdate(key) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction("pendingQueue", "readwrite");
    const store = tx.objectStore("pendingQueue");
    const req = store.delete(key);
    req.onsuccess = () => resolve(true);
    req.onerror = () => reject(req.error);
  });
}

// メタ情報保存・取得
async function setMeta(key, value) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction("meta", "readwrite");
    const req = tx.objectStore("meta").put({ key, value });
    req.onsuccess = () => resolve(true);
    req.onerror = () => reject(req.error);
  });
}

async function getMeta(key) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction("meta", "readonly");
    const req = tx.objectStore("meta").get(key);
    req.onsuccess = () => resolve(req.result ? req.result.value : null);
    req.onerror = () => reject(req.error);
  });
}
