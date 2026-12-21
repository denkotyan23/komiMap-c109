const DB_NAME = "ComiketMapDB";
const DB_VERSION = 2;

// IndexedDB の初期化・接続処理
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
    };

    request.onsuccess = (event) => {
      resolve(event.target.result);
    };

    request.onerror = (event) => {
      console.error("IndexedDB エラー:", event.target.error);
      reject(event.target.error);
    };
  });
}

// データの全取得
async function getAllData(storeName) {
  try {
    const db = await openDB();
    return new Promise((resolve, reject) => {
      if (!db.objectStoreNames.contains(storeName)) {
        resolve(null);
        return;
      }

      const transaction = db.transaction(storeName, "readonly");
      const store = transaction.objectStore(storeName);
      const request = store.getAll();

      request.onsuccess = () => resolve(request.result[0] || null);
      request.onerror = () => reject(request.error);
    });
  } catch (err) {
    console.error(`getAllData (${storeName}) エラー:`, err);
    return null;
  }
}

// データの保存（上書き保存）
async function saveData(storeName, data) {
  try {
    const db = await openDB();
    return new Promise((resolve, reject) => {
      if (!db.objectStoreNames.contains(storeName)) {
        reject(new Error(`Store '${storeName}' does not exist.`));
        return;
      }

      const transaction = db.transaction(storeName, "readwrite");
      const store = transaction.objectStore(storeName);
      
      store.clear();
      const request = store.add(data);

      request.onsuccess = () => resolve(true);
      request.onerror = () => reject(request.error);
    });
  } catch (err) {
    console.error(`saveData (${storeName}) エラー:`, err);
  }
}
