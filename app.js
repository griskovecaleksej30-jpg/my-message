// === НАСТРОЙКА ДОСТУПА К ПАНЕЛИ РАЗРАБОТЧИКА ===
const DEV_USERNAMES = ['funban', 'admin'];
const DEV_UIDS = [];

function isDeveloper() {
  if (!myUid) return false;
  const uname = ((myProfile && myProfile.username) || '').toLowerCase();
  return DEV_UIDS.includes(myUid) || DEV_USERNAMES.includes(uname);
}

function loadScript(src) {
  return new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = src;
    s.onload = resolve;
    s.onerror = () => reject(new Error("Не удалось загрузить " + src));
    document.head.appendChild(s);
  });
}

let db, auth, myUid, myProfile;
let activePeerUid = null, activePeerProfile = null, activeGroupId = null, activeGroupData = null;
let currentChatId = null, currentChatRef = null;
let viewedPeerUid = null, viewedPeerProfile = null;
let regAvatarBase64 = "", editAvatarBase64 = "";
let editingMsgKey = null, contextMsgKey = null, contextMsgText = "", contextMsgIsMine = false, contextMsgIsText = false;
let friendsCache = {};
let chatsCache = {};
let allUsersCache = {};
let currentMainTab = 'chats';
let searchDebounceTimer = null;
let devUsersList = [];

let screenStack = ['main-app'];
let handlingPopState = false;

function showOnlyScreen(screenId) {
  ['main-app', 'edit-profile-screen', 'user-profile-screen', 'group-info-screen', 'settings-screen', 'dev-panel-screen', 'chat-screen'].forEach((id) => {
    const el = document.getElementById(id);
    if (el) el.classList.toggle('hidden', id !== screenId);
  });
}

function navigateToScreen(screenId, pushHistory = true) {
  if (screenStack[screenStack.length - 1] !== screenId) {
    screenStack.push(screenId);
    if (pushHistory && !handlingPopState) {
      try { history.pushState({ screen: screenId }, '', '#' + screenId); } catch (e) {}
    }
  }
  showOnlyScreen(screenId);
}

window.goBack = () => {
  if (screenStack.length > 1) {
    history.back();
  } else {
    showOnlyScreen('main-app');
  }
};

function applyPopStateBack() {
  for (const id of ['theme-modal-backdrop', 'msg-context-backdrop', 'group-modal']) {
    const el = document.getElementById(id);
    if (el && !el.classList.contains('hidden')) {
      el.classList.add('hidden');
      return true;
    }
  }
  if (screenStack.length > 1) {
    const currentScreen = screenStack[screenStack.length - 1];
    if (currentScreen === 'chat-screen') {
      if (currentChatRef) currentChatRef.off();
      currentChatRef = null; activePeerUid = null; activeGroupId = null;
      cancelEdit();
    }
    screenStack.pop();
    showOnlyScreen(screenStack[screenStack.length - 1]);
    return true;
  }
  showOnlyScreen('main-app');
  return false;
}

window.addEventListener('popstate', () => {
  handlingPopState = true;
  applyPopStateBack();
  handlingPopState = false;
});

const PROFILE_CACHE_KEY = 'messenger_profiles_cache_v1';
const PROFILE_CACHE_TTL = 1000 * 60 * 30;
let profileCache = {};

function loadProfileCache() {
  try {
    const raw = localStorage.getItem(PROFILE_CACHE_KEY);
    if (raw) profileCache = JSON.parse(raw) || {};
  } catch (e) { profileCache = {}; }
}
function saveProfileCache() {
  try { localStorage.setItem(PROFILE_CACHE_KEY, JSON.stringify(profileCache)); }
  catch (e) { profileCache = {}; }
}
function cacheUserProfile(uid, profile) {
  if (!uid || !profile) return;
  allUsersCache[uid] = profile;
  profileCache[uid] = { data: profile, cachedAt: Date.now() };
  saveProfileCache();
}
async function getUserProfileCached(uid, forceRefresh = false) {
  if (!uid) return { name: 'Пользователь', username: 'user', avatar: '' };
  const entry = profileCache[uid];
  if (!forceRefresh && entry && entry.data && (Date.now() - entry.cachedAt < PROFILE_CACHE_TTL)) {
    allUsersCache[uid] = entry.data;
    return entry.data;
  }
  const snap = await db.ref('users/' + uid).once('value');
  const data = snap.val() || { name: uid, username: 'user', avatar: '' };
  cacheUserProfile(uid, data);
  return data;
}
window.clearAppCache = () => {
  profileCache = {};
  localStorage.removeItem(PROFILE_CACHE_KEY);
  alert("Кэш профилей и фотографий очищен");
};

window.togglePasswordVisibility = (inputId, btn) => {
  const input = document.getElementById(inputId);
  if (!input) return;
  const isPass = input.type === 'password';
  input.type = isPass ? 'text' : 'password';
  if (btn) btn.textContent = isPass ? '🙈' : '👁';
};

function usernameToEmail(username) { return username + "@messenger.local"; }

window.switchAuthMode = (mode) => {
  document.getElementById('reg-error').textContent = "";
  document.getElementById('auth-tab-register').classList.toggle('active', mode === 'register');
  document.getElementById('auth-tab-login').classList.toggle('active', mode === 'login');
  document.getElementById('form-register').classList.toggle('hidden', mode !== 'register');
  document.getElementById('form-login').classList.toggle('hidden', mode !== 'login');
};

function formatTime(ts) {
  if (!ts) return "";
  return new Date(ts).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
}

function renderAvatar(el, profile) {
  el.replaceChildren();
  if (profile && profile.avatar) {
    const img = document.createElement('img');
    img.src = profile.avatar;
    el.appendChild(img);
  } else {
    el.textContent = (profile && profile.name && profile.name[0]) ? profile.name[0].toUpperCase() : "?";
  }
}

function compressImage(file, maxSize, quality, cb) {
  const reader = new FileReader();
  reader.onload = (ev) => {
    const img = new Image();
    img.onload = () => {
      const canvas = document.createElement('canvas');
      let w = img.width, h = img.height;
      if (w > h && w > maxSize) { h = Math.round(h * maxSize / w); w = maxSize; }
      else if (h > maxSize) { w = Math.round(w * maxSize / h); h = maxSize; }
      canvas.width = w; canvas.height = h;
      canvas.getContext('2d').drawImage(img, 0, 0, w, h);
      cb(canvas.toDataURL('image/jpeg', quality));
    };
    img.src = ev.target.result;
  };
  reader.readAsDataURL(file);
}

window.handleRegAvatar = (e) => {
  const file = e.target.files[0]; if (!file) return;
  compressImage(file, 150, 0.75, (b64) => {
    regAvatarBase64 = b64;
    const preview = document.getElementById('avatar-preview');
    const img = document.createElement('img'); img.src = b64;
    preview.replaceChildren(img, document.getElementById('avatarInput'));
  });
};

window.handleEditAvatar = (e) => {
  const file = e.target.files[0]; if (!file) return;
  compressImage(file, 150, 0.75, (b64) => {
    editAvatarBase64 = b64;
    const preview = document.getElementById('edit-avatar-preview');
    const img = document.createElement('img'); img.src = b64;
    preview.replaceChildren(img, document.getElementById('editAvatarInput'));
  });
};

let themeState = { mode: 'dark', bg: '#0f1412', accent: '#22c55e', dark: '#16a34a', msgMine: '#1b5e38' };

function syncThemeUI() {
  document.body.classList.toggle('light', themeState.mode === 'light');
  document.documentElement.style.setProperty('--bg', themeState.bg);
  document.documentElement.style.setProperty('--accent', themeState.accent);
  document.documentElement.style.setProperty('--accent-dark', themeState.dark);
  document.documentElement.style.setProperty('--msg-mine', themeState.msgMine);

  document.getElementById('mode-dark-btn').classList.toggle('active', themeState.mode === 'dark');
  document.getElementById('mode-light-btn').classList.toggle('active', themeState.mode === 'light');
  document.getElementById('slot-bg-preview').style.background = themeState.bg;
  document.getElementById('slot-accent-preview').style.background = themeState.accent;
  document.getElementById('slot-msg-preview').style.background = themeState.msgMine;
  document.getElementById('picker-bg').value = themeState.bg;
  document.getElementById('picker-accent').value = themeState.accent;
  document.getElementById('picker-msg').value = themeState.msgMine;
  document.getElementById('hex-input').value = themeState.accent.toUpperCase();
}

function loadPreferences() {
  try {
    const saved = JSON.parse(localStorage.getItem('app_theme_v2') || 'null');
    if (saved) themeState = { ...themeState, ...saved };
  } catch (e) {}
  syncThemeUI();
}
function savePreferences() { localStorage.setItem('app_theme_v2', JSON.stringify(themeState)); syncThemeUI(); }
window.openThemeModal = () => document.getElementById('theme-modal-backdrop').classList.remove('hidden');
window.closeThemeModal = () => document.getElementById('theme-modal-backdrop').classList.add('hidden');
window.setThemeMode = (mode) => {
  themeState.mode = mode;
  if (mode === 'light' && themeState.bg === '#0f1412') themeState.bg = '#f1f6f3';
  if (mode === 'dark' && themeState.bg === '#f1f6f3') themeState.bg = '#0f1412';
  savePreferences();
};
window.applyPresetTheme = (bg, accent, dark, msgMine, el) => {
  themeState.bg = themeState.mode === 'light' ? '#f1f6f3' : bg;
  themeState.accent = accent; themeState.dark = dark; themeState.msgMine = msgMine;
  document.querySelectorAll('.preset-ring').forEach(r => r.classList.remove('active'));
  if (el) el.classList.add('active');
  savePreferences();
};
window.onCustomColorChange = () => {
  themeState.bg = document.getElementById('picker-bg').value;
  themeState.accent = document.getElementById('picker-accent').value;
  themeState.msgMine = document.getElementById('picker-msg').value;
  themeState.dark = themeState.accent;
  savePreferences();
};
window.onHexInputChange = () => {
  let val = document.getElementById('hex-input').value.trim();
  if (!val.startsWith('#')) val = '#' + val;
  if (/^#[0-9a-fA-F]{6}$/.test(val)) { themeState.accent = val; themeState.dark = val; savePreferences(); }
};
window.resetThemeDefaults = () => {
  themeState = { mode: 'dark', bg: '#0f1412', accent: '#22c55e', dark: '#16a34a', msgMine: '#1b5e38' };
  savePreferences();
};

async function initApp() {
  loadPreferences();
  loadProfileCache();
  try {
    const base = 'https://www.' + 'gstatic' + '.com/firebasejs/8.10.1/';
    await loadScript(base + 'firebase-app.js');
    await loadScript(base + 'firebase-auth.js');
    await loadScript(base + 'firebase-database.js');

    const firebaseConfig = {
      apiKey: "AIzaSyCjPfMpIZ8N_Iq28waGDGFFUUqa8SbXuPY",
      databaseURL: 'https://' + 'my-mesedge-default-rtdb.europe-west1.firebasedatabase.app/'
    };
    if (!firebase.apps.length) firebase.initializeApp(firebaseConfig);
    auth = firebase.auth();
    db = firebase.database();

    auth.onAuthStateChanged(async (user) => {
      if (user) {
        myUid = user.uid;
        myProfile = await getUserProfileCached(myUid, true);
        if (myProfile && myProfile.username) {
          document.getElementById('reg-screen').classList.add('hidden');
          startMainApp();
          return;
        }
      }
      document.getElementById('main-app').classList.add('hidden');
      document.getElementById('reg-screen').classList.remove('hidden');
    });
  } catch (err) {
    alert("Ошибка подключения: " + err.message);
  }
}

window.registerUser = async () => {
  const name = document.getElementById('nameInput').value.trim();
  const rawUser = document.getElementById('userInput').value.trim().toLowerCase().replace(/[^a-z0-9_]/g, '');
  const password = document.getElementById('passInput').value;
  const errBox = document.getElementById('reg-error');
  errBox.textContent = "";
  if (!name || rawUser.length < 3) { errBox.textContent = "Введи имя и ник (мин. 3 символа)"; return; }
  if (!password || password.length < 6) { errBox.textContent = "Пароль должен быть не короче 6 символов"; return; }
  try {
    const cred = await auth.createUserWithEmailAndPassword(usernameToEmail(rawUser), password);
    myUid = cred.user.uid;
    await db.ref('usernames/' + rawUser).set(myUid);
    myProfile = { name, username: rawUser, avatar: regAvatarBase64 };
    await db.ref('users/' + myUid).set(myProfile);
    cacheUserProfile(myUid, myProfile);
    document.getElementById('reg-screen').classList.add('hidden');
    startMainApp();
  } catch (e) {
    errBox.textContent = e.code === 'auth/email-already-in-use' ? "Этот @username уже занят!" : ("Ошибка: " + e.message);
  }
};

window.loginUser = async () => {
  const rawUser = document.getElementById('loginUserInput').value.trim().toLowerCase().replace(/[^a-z0-9_]/g, '');
  const password = document.getElementById('loginPassInput').value;
  const errBox = document.getElementById('reg-error');
  errBox.textContent = "";
  if (rawUser.length < 3 || !password) { errBox.textContent = "Введи имя пользователя и пароль"; return; }
  try {
    const cred = await auth.signInWithEmailAndPassword(usernameToEmail(rawUser), password);
    myUid = cred.user.uid;
    myProfile = await getUserProfileCached(myUid, true);
    document.getElementById('reg-screen').classList.add('hidden');
    startMainApp();
  } catch (e) { errBox.textContent = "Неверный ник или пароль"; }
};

window.loginWithGoogle = async () => {
  const errBox = document.getElementById('reg-error');
  errBox.textContent = "";
  try {
    const provider = new firebase.auth.GoogleAuthProvider();
    const cred = await auth.signInWithPopup(provider);
    myUid = cred.user.uid;
    const userRef = db.ref('users/' + myUid);
    const snap = await userRef.once('value');
    if (snap.exists()) {
      myProfile = snap.val();
    } else {
      const baseName = cred.user.displayName || "Пользователь";
      const emailPrefix = (cred.user.email || "user").split('@')[0];
      let candidate = emailPrefix.toLowerCase().replace(/[^a-z0-9_]/g, '');
      if (candidate.length < 3) candidate = "user_" + myUid.slice(0, 5).toLowerCase();
      let finalUser = candidate;
      const tx = await db.ref('usernames/' + finalUser).transaction((cur) => cur === null ? myUid : undefined);
      if (!tx.committed) {
        finalUser = candidate + "_" + myUid.slice(0, 4).toLowerCase();
        await db.ref('usernames/' + finalUser).set(myUid);
      }
      myProfile = { name: baseName, username: finalUser, avatar: cred.user.photoURL || "" };
      await userRef.set(myProfile);
    }
    cacheUserProfile(myUid, myProfile);
    document.getElementById('reg-screen').classList.add('hidden');
    startMainApp();
  } catch (e) {
    errBox.textContent = "Ошибка входа через Google: " + e.message;
  }
};

window.logoutUser = async () => {
  if (currentChatRef) currentChatRef.off();
  currentChatRef = null; activePeerUid = null; activeGroupId = null;
  await auth.signOut();
  screenStack = ['main-app'];
  showOnlyScreen('reg-screen');
  document.getElementById('reg-screen').classList.remove('hidden');
  switchAuthMode('login');
};

function startMainApp() {
  screenStack = ['main-app'];
  try { history.replaceState({ screen: 'main-app' }, '', '#main-app'); } catch (e) {}
  showOnlyScreen('main-app');
  renderYouTubeProfile();
  updateDevVisibility();
  listenAllUsersCache();
  listenFriends();
  listenUserChats();
  if (typeof window.listenGroups === 'function') window.listenGroups();
  if (typeof window.initPeerCalls === 'function') window.initPeerCalls();
  if (typeof window.listenIncomingAndHistoryCalls === 'function') window.listenIncomingAndHistoryCalls();
}

function listenAllUsersCache() {
  db.ref('users').on('value', (snap) => {
    allUsersCache = {};
    snap.forEach((child) => {
      allUsersCache[child.key] = child.val() || {};
      cacheUserProfile(child.key, allUsersCache[child.key]);
    });
    if (typeof window.renderGroupInfoMembers === 'function' && activeGroupData) {
      window.renderGroupInfoMembers(activeGroupData);
    }
  });
}

function updateDevVisibility() {
  const row = document.getElementById('dev-entry-row');
  if (row) row.classList.toggle('hidden', !isDeveloper());
}

function renderYouTubeProfile() {
  renderAvatar(document.getElementById('yt-avatar'), myProfile);
  document.getElementById('yt-name').textContent = myProfile.name || "Пользователь";
  document.getElementById('yt-username').textContent = '@' + (myProfile.username || "user");
}

window.openEditProfileScreen = () => {
  document.getElementById('editNameInput').value = myProfile.name || "";
  document.getElementById('editUserInput').value = myProfile.username || "";
  editAvatarBase64 = myProfile.avatar || "";
  document.getElementById('profile-save-msg').textContent = "";
  const preview = document.getElementById('edit-avatar-preview');
  const inputEl = document.getElementById('editAvatarInput');
  if (myProfile.avatar) {
    const img = document.createElement('img'); img.src = myProfile.avatar;
    preview.replaceChildren(img, inputEl);
  } else {
    const span = document.createElement('span');
    span.textContent = (myProfile.name && myProfile.name[0]) ? myProfile.name[0].toUpperCase() : "?";
    preview.replaceChildren(span, inputEl);
  }
  navigateToScreen('edit-profile-screen');
};

window.saveMyProfile = async () => {
  const name = document.getElementById('editNameInput').value.trim();
  const newUser = document.getElementById('editUserInput').value.trim().toLowerCase().replace(/[^a-z0-9_]/g, '');
  const status = document.getElementById('profile-save-msg');
  if (!name || newUser.length < 3) { status.textContent = "Имя и ник обязательны"; return; }
  try {
    if (newUser !== myProfile.username) {
      const tx = await db.ref('usernames/' + newUser).transaction((cur) => cur === null ? myUid : undefined);
      if (!tx.committed) { status.textContent = "Этот @username уже занят"; return; }
      await db.ref('usernames/' + myProfile.username).remove();
    }
    myProfile = { name, username: newUser, avatar: editAvatarBase64 };
    await db.ref('users/' + myUid).set(myProfile);
    cacheUserProfile(myUid, myProfile);
    renderYouTubeProfile();
    updateDevVisibility();
    status.textContent = "Профиль сохранён ✓";
    setTimeout(() => { window.goBack(); }, 500);
  } catch (e) { status.textContent = "Ошибка: " + e.message; }
};

// --- Панель разработчика ---
window.openDevPanel = async () => {
  if (!isDeveloper()) return;
  navigateToScreen('dev-panel-screen');
  await loadDevUsers();
};
window.loadDevUsers = async () => {
  if (!isDeveloper()) return;
  try {
    const snap = await db.ref('users').once('value');
    devUsersList = [];
    snap.forEach((child) => { devUsersList.push({ uid: child.key, ...(child.val() || {}) }); });
    devUsersList.sort((a, b) => (a.username || '').localeCompare(b.username || ''));
    renderDevUsers();
  } catch (e) {
    alert("Ошибка загрузки пользователей: " + e.message);
  }
};
window.renderDevUsers = () => {
  const box = document.getElementById('dev-users-list');
  const q = (document.getElementById('devSearchInput').value || '').trim().toLowerCase();
  const filtered = devUsersList.filter(u =>
    !q || (u.name || '').toLowerCase().includes(q) || (u.username || '').toLowerCase().includes(q) || (u.uid || '').toLowerCase().includes(q)
  );
  document.getElementById('dev-stats').textContent = `Всего аккаунтов: ${devUsersList.length} (показано: ${filtered.length})`;
  box.replaceChildren();
  if (filtered.length === 0) { box.innerHTML = '<p class="empty-state">Аккаунты не найдены</p>'; return; }
  const fragment = document.createDocumentFragment();
  filtered.forEach((u) => {
    const card = document.createElement('div'); card.className = 'dev-user-card';
    const top = document.createElement('div'); top.className = 'dev-user-top';
    const av = document.createElement('div'); av.className = 'avatar-sm'; renderAvatar(av, u);
    const info = document.createElement('div'); info.className = 'list-info';
    const nm = document.createElement('div'); nm.className = 'list-name'; nm.textContent = u.name || '(без имени)';
    const sub = document.createElement('div'); sub.className = 'list-sub'; sub.textContent = `@${u.username || 'user'} • ${u.uid}`;
    info.append(nm, sub); top.append(av, info);
    const actions = document.createElement('div'); actions.className = 'dev-user-actions';
    const openBtn = document.createElement('button'); openBtn.className = 'secondary-btn'; openBtn.textContent = 'Профиль';
    openBtn.onclick = () => openUserProfile(u.uid, u);
    const delBtn = document.createElement('button'); delBtn.className = 'danger-btn'; delBtn.textContent = 'Удалить из БД';
    delBtn.disabled = u.uid === myUid;
    delBtn.onclick = async () => {
      if (!confirm(`Удалить аккаунт @${u.username} (${u.uid}) из базы данных?`)) return;
      if (u.username) await db.ref('usernames/' + u.username).remove();
      await db.ref('users/' + u.uid).remove();
      await loadDevUsers();
    };
    actions.append(openBtn, delBtn); card.append(top, actions); fragment.appendChild(card);
  });
  box.appendChild(fragment);
};

window.switchMainTab = (tab) => {
  currentMainTab = tab;
  ['chats', 'calls', 'profile'].forEach(t => {
    document.getElementById('view-' + t).classList.toggle('hidden', t !== tab);
    document.getElementById('nav-' + t).classList.toggle('active', t === tab);
  });
};
window.switchChatsTab = (tab) => {
  const order = ['chats', 'friends', 'groups'];
  const idx = Math.max(0, order.indexOf(tab));
  document.getElementById('tab-chats').classList.toggle('active', tab === 'chats');
  document.getElementById('tab-friends').classList.toggle('active', tab === 'friends');
  document.getElementById('tab-groups').classList.toggle('active', tab === 'groups');

  const indicator = document.getElementById('chats-tab-indicator');
  if (indicator) indicator.style.transform = `translateX(${idx * 100}%)`;

  const map = {
    chats: document.getElementById('chat-list'),
    friends: document.getElementById('friends-list'),
    groups: document.getElementById('groups-list')
  };
  Object.entries(map).forEach(([key, el]) => {
    const isActive = key === tab;
    el.classList.toggle('hidden', !isActive);
    if (isActive) {
      el.classList.remove('tab-vibe-enter');
      void el.offsetWidth;
      el.classList.add('tab-vibe-enter');
    }
  });
};
window.openSettings = () => { updateDevVisibility(); navigateToScreen('settings-screen'); };

window.onSearchInput = () => {
  clearTimeout(searchDebounceTimer);
  const val = document.getElementById('searchInput').value.trim();
  if (!val) { document.getElementById('search-results').classList.add('hidden'); return; }
  searchDebounceTimer = setTimeout(() => window.findUser(), 220);
};
window.findUser = async () => {
  const rawQuery = document.getElementById('searchInput').value.trim().toLowerCase().replace(/^@+/, '');
  const box = document.getElementById('search-results');
  if (!rawQuery) { box.classList.add('hidden'); return; }
  const usersSnap = await db.ref('users').once('value');
  const matches = [];
  usersSnap.forEach((child) => {
    const uid = child.key;
    if (uid === myUid) return;
    const p = child.val() || {};
    const uname = (p.username || '').toLowerCase();
    const name = (p.name || '').toLowerCase();
    if (uname.includes(rawQuery) || name.includes(rawQuery)) {
      cacheUserProfile(uid, p);
      matches.push({ uid, profile: p });
    }
  });
  box.replaceChildren(); box.classList.remove('hidden');
  if (matches.length === 0) {
    const p = document.createElement('p'); p.className = 'muted'; p.style.padding = '8px 12px';
    p.textContent = "Никого не найдено"; box.appendChild(p); return;
  }
  const fragment = document.createDocumentFragment();
  matches.slice(0, 15).forEach(({ uid, profile }) => {
    const item = document.createElement('div'); item.className = 'list-item';
    const av = document.createElement('div'); av.className = 'avatar-sm'; renderAvatar(av, profile);
    const info = document.createElement('div'); info.className = 'list-info';
    const nm = document.createElement('div'); nm.className = 'list-name'; nm.textContent = profile.name || profile.username;
    const sub = document.createElement('div'); sub.className = 'list-sub'; sub.textContent = '@' + (profile.username || 'user');
    info.append(nm, sub); item.append(av, info);
    item.onclick = () => { box.classList.add('hidden'); document.getElementById('searchInput').value = ""; openUserProfile(uid, profile); };
    fragment.appendChild(item);
  });
  box.appendChild(fragment);
};

function openUserProfile(uid, profile) {
  viewedPeerUid = uid; viewedPeerProfile = profile;
  renderAvatar(document.getElementById('up-avatar'), profile);
  document.getElementById('up-name').textContent = profile.name || "";
  document.getElementById('up-username').textContent = '@' + (profile.username || "");
  updateFriendBtn();
  navigateToScreen('user-profile-screen');
}
function updateFriendBtn() {
  document.getElementById('up-friend-btn').textContent = friendsCache[viewedPeerUid] ? "Убрать из друзей" : "Добавить в друзья";
}
window.toggleFriend = async () => {
  if (!viewedPeerUid || !myUid) return;
  try {
    const ref = db.ref('friends/' + myUid + '/' + viewedPeerUid);
    if (friendsCache[viewedPeerUid]) {
      await ref.remove();
      delete friendsCache[viewedPeerUid];
    } else {
      await ref.set(true);
      friendsCache[viewedPeerUid] = true;
    }
    updateFriendBtn();
  } catch (e) {
    alert("Не удалось обновить друзей: " + e.message);
  }
};
window.messageFromProfile = () => openChat(viewedPeerUid, viewedPeerProfile);
window.startCallFromProfile = () => { if (typeof window.startCall === 'function') window.startCall(viewedPeerUid, viewedPeerProfile); };

function listenFriends() {
  db.ref('friends/' + myUid).on('value', async (snap) => {
    friendsCache = snap.val() || {};
    const box = document.getElementById('friends-list');
    const uids = Object.keys(friendsCache);
    if (uids.length === 0) { box.innerHTML = '<p class="empty-state">Пока нет друзей.</p>'; return; }
    const fragment = document.createDocumentFragment();
    for (const uid of uids) {
      const p = await getUserProfileCached(uid);
      const item = document.createElement('div'); item.className = 'list-item';
      const av = document.createElement('div'); av.className = 'avatar-sm'; renderAvatar(av, p);
      const info = document.createElement('div'); info.className = 'list-info';
      const nm = document.createElement('div'); nm.className = 'list-name'; nm.textContent = p.name || p.username;
      const sub = document.createElement('div'); sub.className = 'list-sub'; sub.textContent = '@' + (p.username || 'user');
      info.append(nm, sub);

      const actions = document.createElement('div'); actions.className = 'list-actions';
      const callBtn = document.createElement('button'); callBtn.className = 'action-icon-btn'; callBtn.title = 'Позвонить'; callBtn.textContent = '📞';
      callBtn.onclick = (e) => { e.stopPropagation(); if (typeof window.startCall === 'function') window.startCall(uid, p); };
      const msgBtn = document.createElement('button'); msgBtn.className = 'action-icon-btn'; msgBtn.title = 'Написать'; msgBtn.textContent = '💬';
      msgBtn.onclick = (e) => { e.stopPropagation(); openChat(uid, p); };
      actions.append(callBtn, msgBtn);

      item.append(av, info, actions);
      item.onclick = () => openUserProfile(uid, p);
      fragment.appendChild(item);
    }
    box.replaceChildren(fragment);
  });
}

function listenUserChats() {
  db.ref('userChats/' + myUid).on('value', async (snap) => {
    chatsCache = snap.val() || {};
    const box = document.getElementById('chat-list');
    const entries = Object.entries(chatsCache).sort((a, b) => (b[1].time || 0) - (a[1].time || 0));
    if (entries.length === 0) { box.innerHTML = '<p class="empty-state">Нет активных чатов.</p>'; return; }
    const fragment = document.createDocumentFragment();
    for (const [peerUid, meta] of entries) {
      const p = await getUserProfileCached(peerUid);
      const item = document.createElement('div'); item.className = 'list-item';
      const av = document.createElement('div'); av.className = 'avatar-sm'; renderAvatar(av, p);
      const info = document.createElement('div'); info.className = 'list-info';
      const row = document.createElement('div'); row.className = 'list-row';
      const nm = document.createElement('div'); nm.className = 'list-name'; nm.textContent = p.name || p.username;
      const tm = document.createElement('span'); tm.className = 'list-time'; tm.textContent = formatTime(meta.time);
      row.append(nm, tm);
      const sub = document.createElement('div'); sub.className = 'list-sub'; sub.textContent = meta.lastText || '';
      info.append(row, sub); item.append(av, info);
      item.onclick = () => openChat(peerUid, p);
      fragment.appendChild(item);
    }
    box.replaceChildren(fragment);
  });
}

function openChat(peerUid, peerProfile) {
  activeGroupId = null; activeGroupData = null;
  activePeerUid = peerUid; activePeerProfile = peerProfile;
  currentChatId = [myUid, peerUid].sort().join('_');
  document.getElementById('chat-call-btn').classList.remove('hidden');
  setupChatScreen(peerProfile.name || "", '@' + (peerProfile.username || ""), peerProfile, 'chats/' + currentChatId);
}

function openGroupChat(groupId, groupData) {
  activePeerUid = null; activePeerProfile = null;
  activeGroupId = groupId; activeGroupData = groupData;
  currentChatId = 'group_' + groupId;
  document.getElementById('chat-call-btn').classList.add('hidden');
  const memberCount = Object.keys(groupData.members || {}).length;
  setupChatScreen(groupData.name || "Группа", memberCount + " участников • Нажми для инфо", { name: groupData.name || "Г", avatar: "" }, 'groupChats/' + groupId);
}

function setupChatScreen(title, subtitle, avatarProfile, dbPath) {
  document.getElementById('peer-name').textContent = title;
  document.getElementById('peer-username').textContent = subtitle;
  renderAvatar(document.getElementById('peer-avatar'), avatarProfile);
  cancelEdit();
  navigateToScreen('chat-screen');

  if (currentChatRef) currentChatRef.off();
  const chatRef = db.ref(dbPath);
  currentChatRef = chatRef;

  chatRef.on('value', async (snap) => {
    if (currentChatRef !== chatRef) return;
    const subEl = document.getElementById('peer-username');
    if (subEl) subEl.textContent = 'msgs: ' + snap.numChildren() + ' | ' + String(myUid || '').slice(0, 6);
    try {
    const box = document.getElementById('messages');
    const fragment = document.createDocumentFragment();
    const updates = {};
    const rows = [];
    snap.forEach((child) => rows.push({ key: child.key, m: child.val() || {} }));

    for (const { key, m } of rows) {
      const isMine = m.sender === myUid;
      if (!isMine && !m.read) updates[key + '/read'] = true;

      const div = document.createElement('div');
      div.className = 'msg ' + (isMine ? 'mine' : 'other');

      if (activeGroupId && !isMine) {
        let senderName = 'Участник';
        try {
          const senderP = await getUserProfileCached(m.sender);
          if (senderP && senderP.name) senderName = senderP.name;
        } catch (e) {}
        const sEl = document.createElement('div'); sEl.className = 'msg-sender';
        sEl.textContent = senderName; div.appendChild(sEl);
      }

      if (m.type === 'photo' && typeof m.photo === 'string') {
        const img = document.createElement('img'); img.src = m.photo; img.className = 'msg-photo'; div.appendChild(img);
      } else if (m.type === 'audio' && typeof m.audio === 'string') {
        const audio = document.createElement('audio'); audio.controls = true; audio.src = m.audio; div.appendChild(audio);
      } else {
        const textEl = document.createElement('div'); textEl.textContent = m.text || ""; div.appendChild(textEl);
      }

      const meta = document.createElement('div'); meta.className = 'msg-meta';
      const editedTag = m.edited ? 'ред. ' : '';
      const readTag = isMine ? (m.read ? '✓✓' : '✓') : '';
      meta.textContent = editedTag + formatTime(m.time) + (readTag ? ' ' + readTag : '');
      div.appendChild(meta);

      div.onclick = (e) => {
        if (e.target && e.target.tagName === 'AUDIO') return;
        e.stopPropagation();
        openMessageContextMenu(key, m.text || "", isMine, m.type === 'text');
      };
      div.oncontextmenu = (e) => {
        e.preventDefault();
        e.stopPropagation();
        openMessageContextMenu(key, m.text || "", isMine, m.type === 'text');
      };
      fragment.appendChild(div);
    }

    if (Object.keys(updates).length > 0) currentChatRef.update(updates).catch(() => {});
    box.replaceChildren(fragment);
    box.scrollTop = box.scrollHeight;
    } catch (err) {
      console.error('Chat render error:', err);
      const box = document.getElementById('messages');
      if (box) box.textContent = 'ERR: ' + (err && err.message ? err.message : err);
    }
  });
}

window.openChatHeaderTarget = () => {
  if (activeGroupId && typeof window.openGroupInfoScreen === 'function') {
    window.openGroupInfoScreen(activeGroupId, activeGroupData);
  } else if (activePeerUid) {
    openUserProfile(activePeerUid, activePeerProfile);
  }
};

function openMessageContextMenu(key, text, isMine, isText) {
  contextMsgKey = key; contextMsgText = text; contextMsgIsMine = isMine; contextMsgIsText = isText;
  if (!isMine) return;
  document.getElementById('ctx-edit-btn').classList.toggle('hidden', !isText);
  document.getElementById('ctx-delete-btn').classList.remove('hidden');
  document.getElementById('msg-context-backdrop').classList.remove('hidden');
}
window.closeMessageContextMenu = () => document.getElementById('msg-context-backdrop').classList.add('hidden');
window.contextEditMessage = () => {
  closeMessageContextMenu();
  if (!contextMsgKey) return;
  editingMsgKey = contextMsgKey;
  document.getElementById('msgInput').value = contextMsgText;
  document.getElementById('edit-banner').classList.remove('hidden');
  document.getElementById('msgInput').focus();
};
window.contextDeleteMessage = async () => {
  const key = contextMsgKey; closeMessageContextMenu();
  if (!currentChatRef || !key) return;
  await currentChatRef.child(key).remove();
};
window.cancelEdit = () => { editingMsgKey = null; document.getElementById('edit-banner').classList.add('hidden'); };

async function updateChatSummary(lastText) {
  const now = Date.now();
  if (activeGroupId) {
    await db.ref('groups/' + activeGroupId).update({ lastText, time: now });
    return;
  }
  const payload = { lastText, time: now };
  await db.ref('userChats/' + myUid + '/' + activePeerUid).set(payload);
  await db.ref('userChats/' + activePeerUid + '/' + myUid).set(payload).catch(() => {});
}

window.sendMessage = async () => {
  const input = document.getElementById('msgInput');
  const text = input.value.trim();
  if (!text || !currentChatRef) return;
  try {
    if (editingMsgKey) {
      await currentChatRef.child(editingMsgKey).update({ text, edited: true });
      cancelEdit();
    } else {
      input.value = "";
      await currentChatRef.push({ type: 'text', sender: myUid, text, time: Date.now(), read: false });
      await updateChatSummary(text);
    }
  } catch (e) {
    alert("Ошибка отправки: " + e.message);
  }
};

window.sendPhoto = (e) => {
  const file = e.target.files[0]; if (!file || !currentChatRef) return;
  compressImage(file, 720, 0.72, async (b64) => {
    await currentChatRef.push({ type: 'photo', sender: myUid, photo: b64, time: Date.now(), read: false });
    await updateChatSummary('📷 Фото');
  });
  e.target.value = "";
};

let mediaRecorder, audioChunks = [], isRecording = false, recordTimer;
window.toggleRecord = async () => {
  const micBtn = document.getElementById('micBtn');
  const input = document.getElementById('msgInput');
  if (!isRecording) {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const mimeType = MediaRecorder.isTypeSupported("audio/mp4") ? "audio/mp4" : (MediaRecorder.isTypeSupported("audio/webm") ? "audio/webm" : "");
      mediaRecorder = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);
      audioChunks = [];
      mediaRecorder.ondataavailable = (e) => { if (e.data.size > 0) audioChunks.push(e.data); };
      mediaRecorder.onstop = () => {
        const blob = new Blob(audioChunks, { type: mediaRecorder.mimeType || "audio/webm" });
        const reader = new FileReader();
        reader.onloadend = async () => {
          if (currentChatRef) {
            await currentChatRef.push({ type: 'audio', sender: myUid, audio: reader.result, time: Date.now(), read: false });
            await updateChatSummary('🎤 Голосовое сообщение');
          }
        };
        reader.readAsDataURL(blob);
        stream.getTracks().forEach(t => t.stop());
      };
      mediaRecorder.start();
      isRecording = true; micBtn.classList.add('recording'); micBtn.textContent = "⏹";
      input.placeholder = "Запись (до 20 сек)...";
      recordTimer = setTimeout(() => { if (isRecording) window.toggleRecord(); }, 20000);
    } catch (e) { alert("Нет доступа к микрофону"); }
  } else {
    clearTimeout(recordTimer);
    if (mediaRecorder && mediaRecorder.state !== "inactive") mediaRecorder.stop();
    isRecording = false; micBtn.classList.remove('recording'); micBtn.textContent = "🎤";
    input.placeholder = "Сообщение...";
  }
};

initApp();
