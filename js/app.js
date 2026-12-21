// GASの「ウェブアプリ URL」
const GAS_API_URL = "https://script.google.com/macros/s/AKfycbzuVgVwjnKSfN3e2gWen2mWZ_c_mj-uQ4Ec_r1wS6ShJv3hzOQzgzbWPHMvdzTD8Ik1/exec";

let selectedSname = null;
let currentMapPrefix = "w12"; // エリア (w12, s12, e123, e7)
let currentDay = "土";          // 曜日 ("土" または "日")
let currentUser = "user1";     // 選択中のユーザー ("user1" または "user2")

// メモリ上に最新データを保持する変数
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

// ----------------------------------
// スピナー表示制御ヘルパー
// ----------------------------------
let activeRequests = 0; // 通信カウント（重なり対策）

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

document.addEventListener("DOMContentLoaded", async () => {
  // 1. マップ切替ボタン（土/日 & エリア）
  const mapButtons = document.querySelectorAll(".map-btn");
  mapButtons.forEach((btn) => {
    btn.addEventListener("click", (e) => {
      const targetMap = e.target.dataset.map;
      if (currentMapPrefix === targetMap) {
        currentDay = (currentDay === "土") ? "日" : "土";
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

  // 2. ユーザー切替ボタン (user1 / user2)
  const userButtons = document.querySelectorAll(".user-btn");
  userButtons.forEach((btn) => {
    btn.addEventListener("click", (e) => {
      currentUser = e.target.dataset.user;
      userButtons.forEach((b) => {
        b.classList.toggle("active", b.dataset.user === currentUser);
      });
      deselectCircle();
      renderApp();
    });
  });

  // 3. マップ操作セットアップ
  setupMapTransform();

  // 4. データ読み込み＆初期描画
  await refreshData();

  // 5. 同期ボタン
  const syncBtn = document.getElementById("sync-btn");
  if (syncBtn) {
    syncBtn.addEventListener("click", async () => {
      syncBtn.disabled = true;
      syncBtn.textContent = "同期中...";
      await syncWithGAS();
      renderApp();
      syncBtn.disabled = false;
      syncBtn.textContent = "同期";
    });
  }

  // 6. カードを閉じるボタン
  const closeBtn = document.getElementById("card-close-btn");
  if (closeBtn) {
    closeBtn.addEventListener("click", deselectCircle);
  }

  // 7. 画像モーダルの閉じる制御
  const imgModal = document.getElementById("image-modal");
  const imgCloseBtn = document.getElementById("image-modal-close");
  const imgOverlay = document.querySelector(".image-modal-overlay");

  const closeImageModal = () => {
    if (imgModal) imgModal.classList.add("hidden");
  };

  if (imgCloseBtn) imgCloseBtn.addEventListener("click", closeImageModal);
  if (imgOverlay) imgOverlay.addEventListener("click", closeImageModal);

  window.addEventListener("online", updateStatusBadge);
  window.addEventListener("offline", updateStatusBadge);
  updateStatusBadge();
});

// マップ移動・ズーム設定
function setupMapTransform() {
  const section = document.getElementById("map-section");
  const container = document.getElementById("map-container");
  if (!section || !container) return;

  const updateTransform = () => {
    container.style.transform = `translate(${pointX}px, ${pointY}px) scale(${scale})`;
  };
  updateTransform();

  // 1. マウスホイール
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

  // 2. マウスドラッグ操作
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

  // 3. タッチ操作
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

async function refreshData() {
  showLoading();
  try {
    cachedMapsData = (await getAllData("maps")) || [];
    cachedUsersData = (await getAllData("users")) || {};

    if (!cachedMapsData || cachedMapsData.length === 0) {
      await syncWithGAS();
    } else {
      renderApp();
    }
  } finally {
    hideLoading();
  }
}

async function syncWithGAS() {
  if (!navigator.onLine) return alert("オフラインのため同期できません。");
  showLoading();
  try {
    const res = await fetch(GAS_API_URL);
    const data = await res.json();
    if (data.maps) {
      cachedMapsData = data.maps;
      await saveData("maps", data.maps);
    }
    if (data.users) {
      cachedUsersData = data.users;
      await saveData("users", data.users);
    }
  } catch (err) {
    console.error("GAS同期エラー:", err);
  } finally {
    hideLoading();
  }
}

// アプリメイン描画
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
    if (!userMap.has(snameStr)) {
      userMap.set(snameStr, []);
    }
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
      const isBought = info.購入済み === true || String(info.購入済み).toUpperCase() === "TRUE";
      if (!isBought) {
        allBought = false;
      }
    });

    if (maxPrio >= 1 && maxPrio <= 5) {
      pin.classList.add(`prio-${maxPrio}`);
    }

    if (allBought) {
      pin.classList.add("bought");
    }

    if (String(m.sname) === String(selectedSname)) {
      pin.classList.add("selected");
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

// ピン選択時処理
function selectCircle(mapData, userInfos) {
  selectedSname = mapData.sname;

  document.querySelectorAll(".map-pin").forEach((pin) => {
    pin.classList.toggle("selected", pin.dataset.sname === String(mapData.sname));
  });

  const card = document.getElementById("detail-card");
  const container = document.getElementById("circle-list-container");
  if (!card || !container) return;

  const elBooth = document.getElementById("circle-booth");
  if (elBooth) {
    elBooth.textContent = mapData.booth || "-";
  }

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
    elPrio.style.color = (maxPrio === 1 || maxPrio === 2) ? "#000" : "#fff";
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

      const isBought = info.購入済み === true || String(info.購入済み).toUpperCase() === "TRUE";
      if (isBought) {
        block.classList.add("bought");
      }

      const sideStr = info.左右 ? String(info.左右).toUpperCase() : "-";
      const prioVal = parseInt(info.優先度 || 0, 10);
      const prioColors = ["#555", "#80d8ff", "#ffeb3b", "#ff9800", "#ff5252", "#d50000"];
      const prioBg = prioColors[prioVal] || "#555";
      const prioColor = (prioVal === 1 || prioVal === 2) ? "#000" : "#fff";

      const oshinagaki = info.お品書き ? String(info.お品書き).trim() : "";
      let oshinagakiHtml = "-";
      if (oshinagaki.startsWith("http://") || oshinagaki.startsWith("https://")) {
        oshinagakiHtml = `<button class="btn-image-view" data-img-url="${oshinagaki}">📷 お品書き画像を表示</button>`;
      } else if (oshinagaki !== "") {
        oshinagakiHtml = oshinagaki;
      }

      const urlHtml = (info.url && String(info.url).trim() !== "")
        ? `<a href="${info.url}" target="_blank" rel="noopener noreferrer" class="link">開く</a>`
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
        <h2 class="circle-title">${info.サークル名 || "（サークル名なし）"}</h2>
        <div class="circle-author">著者: ${info.著者 || "-"}</div>
        <div class="card-body">
          <div class="info-row"><span class="label">お品書き/品目:</span><span class="value">${oshinagakiHtml}</span></div>
          <div class="info-row"><span class="label">購入品目:</span><span class="value">${info.購入品目 || "-"}</span></div>
          <div class="info-row"><span class="label">予算・値段:</span><span class="value">${info.値段 ? info.値段 + " 円" : "-"}</span></div>
          <div class="info-row"><span class="label">X (Twitter):</span><span class="value">${urlHtml}</span></div>
          <div class="info-row"><span class="label">メモ:</span><span class="value">${info.メモ || "-"}</span></div>
        </div>
      `;

      // ★リアルタイム（即時）更新イベント
      const chk = block.querySelector(".buy-chk");
      chk.addEventListener("change", (e) => {
        const checked = e.target.checked;
        info.購入済み = checked ? "TRUE" : "FALSE";
        
        // 1. 詳細カード内の文字（取り消し線）を一瞬で反映
        block.classList.toggle("bought", checked);

        // 2. マップ上の「ピンの色（灰色化）」をピンポイント更新
        updatePinColor(mapData.sname, userInfos);

        // 3. バックグラウンド（非同期）でローカルDBとGASに保存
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

// ピンの色だけをピンポイント更新する関数（画面全体の再描画を回避）
function updatePinColor(sname, userInfos) {
  const pin = document.querySelector(`.map-pin[data-sname="${sname}"]`);
  if (!pin) return;

  let allBought = userInfos.length > 0;
  userInfos.forEach((info) => {
    const isBought = info.購入済み === true || String(info.購入済み).toUpperCase() === "TRUE";
    if (!isBought) allBought = false;
  });

  if (allBought) {
    pin.classList.add("bought");
  } else {
    pin.classList.remove("bought");
  }
}

function deselectCircle() {
  selectedSname = null;
  document.querySelectorAll(".map-pin").forEach((pin) => pin.classList.remove("selected"));
  const card = document.getElementById("detail-card");
  if (card) card.classList.add("hidden");
}

// 購入状態の保存処理（通信時にスピナーを表示）
async function updatePurchaseStatus(userName, map, sname, circleName, isBought) {
  // 1. メモリ上のデータを更新
  if (cachedUsersData[userName]) {
    const target = cachedUsersData[userName].find(u => 
      String(u.Map) === String(map) && 
      String(u.sname) === String(sname) && 
      String(u.サークル名) === String(circleName)
    );
    if (target) {
      target.購入済み = isBought ? "TRUE" : "FALSE";
    }
  }

  // 2. ローカルキャッシュ（IndexedDB等）へ非同期書き込み
  saveData("users", cachedUsersData).catch(err => console.error(err));

  // 3. オフラインなら通信しない
  if (!navigator.onLine) return;

  // 4. GASへ送信（スピナー表示）
  showLoading();
  try {
    await fetch(GAS_API_URL, {
      method: "POST",
      headers: { "Content-Type": "text/plain;charset=utf-8" },
      body: JSON.stringify({
        userName,
        map,
        sname,
        circleName,
        isBought
      })
    });
  } catch (err) {
    console.error("購入状態の送信失敗:", err);
  } finally {
    hideLoading();
  }
}

function openImageModal(imgUrl) {
  const modal = document.getElementById("image-modal");
  const modalImg = document.getElementById("image-modal-img");
  if (!modal || !modalImg) return;

  modalImg.src = imgUrl;
  modal.classList.remove("hidden");
}
