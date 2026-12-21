// GASの「ウェブアプリ URL」（今年用にデプロイしたURLに差し替えてください）
const GAS_API_URL = "https://script.google.com/macros/s/AKfycbzuVgVwjnKSfN3e2gWen2mWZ_c_mj-uQ4Ec_r1wS6ShJv3hzOQzgzbWPHMvdzTD8Ik1/exec";

let selectedSname = null;
let currentMapPrefix = "w12"; // エリア (w12, s12, e123, e7)
let currentDay = "土";          // 曜日 ("土" または "日")
let currentUser = "user1";     // 選択中のユーザー ("user1" または "user2")
let searchQuery = "";
let unboughtOnly = false;

let cachedMapsData = [];
let cachedUsersData = {};

// トランスフォーム状態
let scale = 1;
let pointX = 200;
let pointY = 200;
let startX = 0;
let startY = 0;
let isDragging = false;
let initialPinchDistance = null;
let initialScale = 1;

// 通信スピナー制御
let activeRequests = 0;
function showLoading() {
  activeRequests++;
  const spinner = document.getElementById("loading-spinner");
  if (spinner) spinner.classList.remove("hidden");
}

function hideLoading() {
  activeRequests = Math.max(0, activeRequests - 1);
  if (activeRequests === 0) {
    const spinner = document.getElementById("loading-spinner");
    if (spinner) spinner.classList.add("hidden");
  }
}

// XSS対策: HTMLエスケープ
function escapeHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

// 安全なURL判定（http/httpsのみ許可）
function sanitizeUrl(rawUrl) {
  const trimmed = String(rawUrl ?? "").trim();
  if (!trimmed) return "";
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === "http:" || parsed.protocol === "https:" ? parsed.href : "";
  } catch {
    return "";
  }
}

function isTruthyBought(val) {
  return val === true || String(val).toUpperCase() === "TRUE";
}

function formatTime(isoStr) {
  if (!isoStr) return "未同期";
  const d = new Date(isoStr);
  if (Number.isNaN(d.getTime())) return "未同期";
  return `${d.getHours().toString().padStart(2, "0")}:${d.getMinutes().toString().padStart(2, "0")}更新`;
}

document.addEventListener("DOMContentLoaded", async () => {
  // 1. マップ切替ボタン（土/日 & エリア）
  const mapButtons = document.querySelectorAll(".map-btn");
  mapButtons.forEach((btn) => {
    btn.addEventListener("click", (e) => {
      const targetMap = e.target.dataset.map;
      if (currentMapPrefix === targetMap) {
        currentDay = currentDay === "土" ? "日" : "土";
      } else {
        currentMapPrefix = targetMap;
      }

      mapButtons.forEach((b) => {
        const bMap = b.dataset.map;
        b.textContent = `${bMap}${currentDay}`;
        if (bMap === currentMapPrefix) {
          b.classList.add("active");
          b.classList.toggle("map-sat", currentDay === "土");
          b.classList.toggle("map-sun", currentDay === "日");
        } else {
          b.classList.remove("active", "map-sat", "map-sun");
        }
      });

      deselectCircle();
      renderApp();
    });
  });

  // 2. ユーザー切替ボタン
  const userButtons = document.querySelectorAll(".user-btn");
  userButtons.forEach((btn) => {
    btn.addEventListener("click", (e) => {
      currentUser = e.target.dataset.user;
      userButtons.forEach((b) => b.classList.toggle("active", b.dataset.user === currentUser));
      deselectCircle();
      renderApp();
    });
  });

  // 3. 検索・フィルタ
  const searchInput = document.getElementById("search-input");
  if (searchInput) {
    searchInput.addEventListener("input", (e) => {
      searchQuery = e.target.value.trim().toLowerCase();
      renderApp();
    });
  }

  const unboughtChk = document.getElementById("unbought-only-chk");
  if (unboughtChk) {
    unboughtChk.addEventListener("change", (e) => {
      unboughtOnly = e.target.checked;
      renderApp();
    });
  }

  // 4. マップ操作セットアップ
  setupMapTransform();

  // 5. データ読み込み＆初期描画
  await refreshData();
  await updatePendingBadge();
  const lastSync = await getMeta("lastSyncAt");
  updateLastSyncText(lastSync);

  // 6. 同期ボタン（未送信キューを先に送ってから最新取得）
  const syncBtn = document.getElementById("sync-btn");
  if (syncBtn) {
    syncBtn.addEventListener("click", async () => {
      syncBtn.disabled = true;
      syncBtn.textContent = "同期中...";
      await flushPendingQueue();
      await syncWithGAS(true);
      renderApp();
      syncBtn.disabled = false;
      syncBtn.textContent = "同期";
    });
  }

  // 7. カードを閉じるボタン
  const closeBtn = document.getElementById("card-close-btn");
  if (closeBtn) closeBtn.addEventListener("click", deselectCircle);

  // 8. 画像モーダルの閉じる制御
  const imgModal = document.getElementById("image-modal");
  const imgCloseBtn = document.getElementById("image-modal-close");
  const imgOverlay = document.querySelector(".image-modal-overlay");
  const closeImageModal = () => imgModal && imgModal.classList.add("hidden");
  if (imgCloseBtn) imgCloseBtn.addEventListener("click", closeImageModal);
  if (imgOverlay) imgOverlay.addEventListener("click", closeImageModal);

  // 9. オンライン復帰時に未送信キューを自動再送
  window.addEventListener("online", async () => {
    updateStatusBadge();
    await flushPendingQueue();
  });
  window.addEventListener("offline", updateStatusBadge);
  updateStatusBadge();
});

function setupMapTransform() {
  const section = document.getElementById("map-section");
  const container = document.getElementById("map-container");
  if (!section || !container) return;

  const updateTransform = () => {
    container.style.transform = `translate(${pointX}px, ${pointY}px) scale(${scale})`;
  };
  updateTransform();

  section.addEventListener("wheel", (e) => {
    e.preventDefault();
    const rect = section.getBoundingClientRect();
    const mouseX = e.clientX - rect.left;
    const mouseY = e.clientY - rect.top;
    const zoomFactor = e.deltaY < 0 ? 1.15 : 1 / 1.15;
    const newScale = Math.min(Math.max(scale * zoomFactor, 0.2), 5);
    pointX = mouseX - (mouseX - pointX) * (newScale / scale);
    pointY = mouseY - (mouseY - pointY) * (newScale / scale);
    scale = newScale;
    updateTransform();
  }, { passive: false });

  section.addEventListener("mousedown", (e) => {
    if (e.button !== 0) return;
    isDragging = true;
    startX = e.clientX - pointX;
    startY = e.clientY - pointY;
  });

  window.addEventListener("mousemove", (e) => {
    if (!isDragging) return;
    pointX = e.clientX - startX;
    pointY = e.clientY - startY;
    updateTransform();
  });

  window.addEventListener("mouseup", () => {
    isDragging = false;
  });

  section.addEventListener("touchstart", (e) => {
    if (e.touches.length === 1) {
      isDragging = true;
      startX = e.touches[0].clientX - pointX;
      startY = e.touches[0].clientY - pointY;
    } else if (e.touches.length === 2) {
      isDragging = false;
      initialPinchDistance = Math.hypot(
        e.touches[0].clientX - e.touches[1].clientX,
        e.touches[0].clientY - e.touches[1].clientY
      );
      initialScale = scale;
    }
  }, { passive: false });

  section.addEventListener("touchmove", (e) => {
    if (isDragging && e.touches.length === 1) {
      e.preventDefault();
      pointX = e.touches[0].clientX - startX;
      pointY = e.touches[0].clientY - startY;
      updateTransform();
    } else if (e.touches.length === 2 && initialPinchDistance) {
      e.preventDefault();
      const dist = Math.hypot(
        e.touches[0].clientX - e.touches[1].clientX,
        e.touches[0].clientY - e.touches[1].clientY
      );
      const rect = section.getBoundingClientRect();
      const pinchCenterX = (e.touches[0].clientX + e.touches[1].clientX) / 2 - rect.left;
      const pinchCenterY = (e.touches[0].clientY + e.touches[1].clientY) / 2 - rect.top;
      const newScale = Math.min(Math.max(initialScale * (dist / initialPinchDistance), 0.2), 5);
      pointX = pinchCenterX - (pinchCenterX - pointX) * (newScale / scale);
      pointY = pinchCenterY - (pinchCenterY - pointY) * (newScale / scale);
      scale = newScale;
      updateTransform();
    }
  }, { passive: false });

  section.addEventListener("touchend", () => {
    isDragging = false;
  });

  container.addEventListener("click", (e) => {
    if (e.target === container || e.target.id === "pin-layer") {
      deselectCircle();
    }
  });
}

function updateStatusBadge() {
  const badge = document.getElementById("status-badge");
  if (!badge) return;
  badge.textContent = navigator.onLine ? "オンライン" : "オフライン";
  badge.className = navigator.onLine ? "online" : "offline";
}

function updateLastSyncText(isoStr) {
  const el = document.getElementById("last-sync-text");
  if (el) el.textContent = formatTime(isoStr);
}

async function updatePendingBadge() {
  const badge = document.getElementById("pending-badge");
  if (!badge) return;
  const list = await getPendingUpdates();
  if (list.length > 0) {
    badge.textContent = `未送信 ${list.length}`;
    badge.classList.remove("hidden");
  } else {
    badge.classList.add("hidden");
  }
}

async function refreshData() {
  showLoading();
  try {
    cachedMapsData = (await getAllData("maps")) || [];
    cachedUsersData = (await getAllData("users")) || {};

    if (!cachedMapsData || cachedMapsData.length === 0) {
      await syncWithGAS(false);
    } else {
      renderApp();
    }
  } finally {
    hideLoading();
  }
}

async function syncWithGAS(forceNoCache = false) {
  if (!navigator.onLine) {
    alert("オフラインのため同期できません。");
    return;
  }
  showLoading();
  try {
    const url = forceNoCache ? `${GAS_API_URL}?nocache=1` : GAS_API_URL;
    const res = await fetch(url);
    const data = await res.json();
    if (data.status === "error") {
      throw new Error(data.message || "GAS error");
    }
    if (data.maps) {
      cachedMapsData = data.maps;
      await saveData("maps", data.maps);
    }
    if (data.users) {
      cachedUsersData = data.users;
      await saveData("users", data.users);
    }
    const nowIso = data.updatedAt || new Date().toISOString();
    await setMeta("lastSyncAt", nowIso);
    updateLastSyncText(nowIso);
  } catch (err) {
    console.error("GAS同期エラー:", err);
    alert("同期に失敗しました。電波状況を確認してください。");
  } finally {
    hideLoading();
  }
}

// 未送信キューのフラッシュ
async function flushPendingQueue() {
  if (!navigator.onLine) return;
  const queue = await getPendingUpdates();
  if (queue.length === 0) return;

  showLoading();
  try {
    for (const item of queue) {
      try {
        const res = await fetch(GAS_API_URL, {
          method: "POST",
          headers: { "Content-Type": "text/plain;charset=utf-8" },
          body: JSON.stringify({
            userName: item.userName,
            map: item.map,
            sname: item.sname,
            circleName: item.circleName,
            isBought: item.isBought
          })
        });
        const json = await res.json();
        if (json.status === "success" || json.status === "not_found") {
          await removePendingUpdate(item.key);
        }
      } catch (err) {
        console.error("再送失敗:", err);
        break;
      }
    }
  } finally {
    hideLoading();
    await updatePendingBadge();
  }
}

function renderApp() {
  const pinLayer = document.getElementById("pin-layer");
  if (!pinLayer) return;
  pinLayer.innerHTML = "";

  const maps = cachedMapsData.filter((m) => String(m.sheet) === String(currentMapPrefix));
  const currentFullMapName = `${currentMapPrefix}${currentDay}`;
  const userList = (cachedUsersData[currentUser] || []).filter(
    (u) => String(u.Map) === currentFullMapName
  );

  const userMap = new Map();
  userList.forEach((u) => {
    const snameStr = String(u.sname);
    if (!userMap.has(snameStr)) userMap.set(snameStr, []);
    userMap.get(snameStr).push(u);
  });

  let clickStartX = 0;
  let clickStartY = 0;

  maps.forEach((m) => {
    const userInfos = userMap.get(String(m.sname)) || [];
    const pin = document.createElement("div");
    pin.className = "map-pin";

    let maxPrio = 0;
    let allBought = userInfos.length > 0;

    userInfos.forEach((info) => {
      if (info && info.優先度 !== undefined && info.優先度 !== "") {
        const p = parseInt(info.優先度, 10);
        if (p > maxPrio) maxPrio = p;
      }
      if (!isTruthyBought(info.購入済み)) allBought = false;
    });

    if (maxPrio >= 1 && maxPrio <= 5) pin.classList.add(`prio-${maxPrio}`);
    if (allBought) pin.classList.add("bought");
    if (String(m.sname) === String(selectedSname)) pin.classList.add("selected");

    // 検索・未購入フィルタ判定（一致しないピンは薄くする）
    let matchesFilter = true;
    if (unboughtOnly) {
      matchesFilter = userInfos.length > 0 && !allBought;
    }
    if (matchesFilter && searchQuery) {
      const boothMatch = String(m.booth || "").toLowerCase().includes(searchQuery);
      const circleMatch = userInfos.some((u) =>
        `${u.サークル名 || ""} ${u.著者 || ""} ${u.メモ || ""}`.toLowerCase().includes(searchQuery)
      );
      matchesFilter = boothMatch || circleMatch;
    }
    if (!matchesFilter && (unboughtOnly || searchQuery)) {
      pin.classList.add("dimmed");
    }

    pin.style.left = `${m.x}px`;
    pin.style.top = `${m.y}px`;
    pin.textContent = m.booth || "";
    pin.dataset.sname = m.sname;

    pin.addEventListener("pointerdown", (e) => {
      clickStartX = e.clientX;
      clickStartY = e.clientY;
    });

    pin.addEventListener("pointerup", (e) => {
      const moveDistance = Math.hypot(e.clientX - clickStartX, e.clientY - clickStartY);
      if (moveDistance < 6) {
        e.stopPropagation();
        selectCircle(m, userInfos);
      }
    });

    pinLayer.appendChild(pin);
  });
}

function selectCircle(mapData, userInfos) {
  selectedSname = mapData.sname;

  document.querySelectorAll(".map-pin").forEach((pin) => {
    pin.classList.toggle("selected", pin.dataset.sname === String(mapData.sname));
  });

  const card = document.getElementById("detail-card");
  const container = document.getElementById("circle-list-container");
  if (!card || !container) return;

  const elBooth = document.getElementById("circle-booth");
  if (elBooth) elBooth.textContent = mapData.booth || "-";

  let maxPrio = 0;
  if (userInfos && userInfos.length > 0) {
    userInfos.forEach((u) => {
      const p = parseInt(u.優先度 || 0, 10);
      if (p > maxPrio) maxPrio = p;
    });
  }

  const elPrio = document.getElementById("circle-max-prio");
  if (elPrio) {
    elPrio.textContent = `最高優先度 ${maxPrio}`;
    const prioColors = ["#555", "#80d8ff", "#ffeb3b", "#ff9800", "#ff5252", "#d50000"];
    elPrio.style.backgroundColor = prioColors[maxPrio] || "#555";
    elPrio.style.color = maxPrio === 1 || maxPrio === 2 ? "#000" : "#fff";
  }

  container.innerHTML = "";

  if (!userInfos || userInfos.length === 0) {
    container.innerHTML = `
      <div class="circle-item-block">
        <h2 class="circle-title">（未登録）</h2>
        <div class="circle-author">お気に入りデータがありません</div>
      </div>
    `;
  } else {
    userInfos.forEach((info) => {
      const block = document.createElement("div");
      block.className = "circle-item-block";

      const isBought = isTruthyBought(info.購入済み);
      if (isBought) block.classList.add("bought");

      const sideStr = escapeHtml(info.左右 ? String(info.左右).toUpperCase() : "-");
      const prioVal = parseInt(info.優先度 || 0, 10);
      const prioColors = ["#555", "#80d8ff", "#ffeb3b", "#ff9800", "#ff5252", "#d50000"];
      const prioBg = prioColors[prioVal] || "#555";
      const prioColor = prioVal === 1 || prioVal === 2 ? "#000" : "#fff";

      const oshinagakiRaw = info.お品書き ? String(info.お品書き).trim() : "";
      const oshinagakiUrl = sanitizeUrl(oshinagakiRaw);
      let oshinagakiHtml = "-";
      if (oshinagakiUrl) {
        oshinagakiHtml = `<button class="btn-image-view" data-img-url="${escapeHtml(oshinagakiUrl)}">📷 お品書き画像を表示</button>`;
      } else if (oshinagakiRaw !== "") {
        oshinagakiHtml = escapeHtml(oshinagakiRaw);
      }

      const safeUrl = sanitizeUrl(info.url);
      const urlHtml = safeUrl
        ? `<a href="${escapeHtml(safeUrl)}" target="_blank" rel="noopener noreferrer" class="link">開く</a>`
        : "-";

      block.innerHTML = `
        <div class="circle-item-header">
          <span class="circle-side-tag">スペース: ${sideStr}</span>
          <div>
            <span class="circle-item-prio" style="background:${prioBg}; color:${prioColor}">優先度 ${prioVal}</span>
            <label style="margin-left:8px; font-size:12px; cursor:pointer;">
              <input type="checkbox" class="buy-chk" ${isBought ? "checked" : ""}> 購入済み
            </label>
          </div>
        </div>
        <h2 class="circle-title">${escapeHtml(info.サークル名 || "（サークル名なし）")}</h2>
        <div class="circle-author">著者: ${escapeHtml(info.著者 || "-")}</div>
        <div class="card-body">
          <div class="info-row"><span class="label">お品書き/品目:</span><span class="value">${oshinagakiHtml}</span></div>
          <div class="info-row"><span class="label">購入品目:</span><span class="value">${escapeHtml(info.購入品目 || "-")}</span></div>
          <div class="info-row"><span class="label">予算・値段:</span><span class="value">${info.値段 ? `${escapeHtml(info.値段)} 円` : "-"}</span></div>
          <div class="info-row"><span class="label">X (Twitter):</span><span class="value">${urlHtml}</span></div>
          <div class="info-row"><span class="label">メモ:</span><span class="value">${escapeHtml(info.メモ || "-")}</span></div>
        </div>
      `;

      const chk = block.querySelector(".buy-chk");
      chk.addEventListener("change", (e) => {
        const checked = e.target.checked;
        info.購入済み = checked ? "TRUE" : "FALSE";
        block.classList.toggle("bought", checked);
        updatePinColor(mapData.sname, userInfos);
        updatePurchaseStatus(currentUser, info.Map, info.sname, info.サークル名, checked);
      });

      const imgBtn = block.querySelector(".btn-image-view");
      if (imgBtn) {
        imgBtn.addEventListener("click", (e) => {
          e.stopPropagation();
          openImageModal(imgBtn.dataset.imgUrl);
        });
      }

      container.appendChild(block);
    });
  }

  card.classList.remove("hidden");
}

function updatePinColor(sname, userInfos) {
  const pin = document.querySelector(`.map-pin[data-sname="${CSS.escape(String(sname))}"]`);
  if (!pin) return;

  let allBought = userInfos.length > 0;
  userInfos.forEach((info) => {
    if (!isTruthyBought(info.購入済み)) allBought = false;
  });
  pin.classList.toggle("bought", allBought);
}

function deselectCircle() {
  selectedSname = null;
  document.querySelectorAll(".map-pin").forEach((pin) => pin.classList.remove("selected"));
  const card = document.getElementById("detail-card");
  if (card) card.classList.add("hidden");
}

async function updatePurchaseStatus(userName, map, sname, circleName, isBought) {
  // 1. メモリ更新
  if (cachedUsersData[userName]) {
    const target = cachedUsersData[userName].find(
      (u) =>
        String(u.Map) === String(map) &&
        String(u.sname) === String(sname) &&
        String(u.サークル名) === String(circleName)
    );
    if (target) target.購入済み = isBought ? "TRUE" : "FALSE";
  }

  // 2. ローカルキャッシュ更新
  saveData("users", cachedUsersData).catch((err) => console.error(err));

  // 3. まず再送キューへ登録（失敗時・オフライン時に消えないようにする）
  const payload = { userName, map, sname, circleName, isBought };
  const key = `${userName}::${map}::${sname}::${circleName || ""}`;
  await enqueuePendingUpdate(payload);
  await updatePendingBadge();

  // 4. オンラインなら即時送信、成功したらキューから削除
  if (!navigator.onLine) return;

  showLoading();
  try {
    const res = await fetch(GAS_API_URL, {
      method: "POST",
      headers: { "Content-Type": "text/plain;charset=utf-8" },
      body: JSON.stringify(payload)
    });
    const json = await res.json();
    if (json.status === "success" || json.status === "not_found") {
      await removePendingUpdate(key);
    }
  } catch (err) {
    console.error("購入状態の送信失敗（キューに保持）:", err);
  } finally {
    hideLoading();
    await updatePendingBadge();
  }
}

function openImageModal(imgUrl) {
  const safeUrl = sanitizeUrl(imgUrl);
  if (!safeUrl) return;
  const modal = document.getElementById("image-modal");
  const modalImg = document.getElementById("image-modal-img");
  if (!modal || !modalImg) return;
  modalImg.src = safeUrl;
  modal.classList.remove("hidden");
}
