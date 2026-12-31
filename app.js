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
let currentMainTab = 'chats';
let searchDebounceTimer = null;

// --- Кэширование профилей и фотографий ---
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
  profileCache[uid] = { data: profile, cachedAt: Date.now() };
  saveProfileCache();
}
async function getUserProfileCached(uid, forceRefresh = false) {
  if (!uid) return { name: 'Пользователь', username: 'user', avatar: '' };
  const entry = profileCache[uid];
  if (!forceRefresh && entry && entry.data && (Date.now() - entry.cachedAt < PROFILE_CACHE_TTL)) {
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

// --- Пароль: показать / скрыть ---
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

// --- Тема и расширенный выбор цветов акцента ---
let themeState = {
  mode: 'dark',
  bg: '#0f1412',
  accent: '#22c55e',
  dark: '#16a34a',
  msgMine: '#1b5e38'
};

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

function savePreferences() {
  localStorage.setItem('app_theme_v2', JSON.stringify(themeState));
  syncThemeUI();
}

window.setThemeMode = (mode) => {
  themeState.mode = mode;
  if (mode === 'light' && themeState.bg === '#0f1412') themeState.bg = '#f1f6f3';
  if (mode === 'dark' && themeState.bg === '#f1f6f3') themeState.bg = '#0f1412';
  savePreferences();
};

window.applyPresetTheme = (bg, accent, dark, msgMine, el) => {
  themeState.bg = themeState.mode === 'light' ? '#f1f6f3' : bg;
  themeState.accent = accent;
  themeState.dark = dark;
  themeState.msgMine = msgMine;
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
  if (/^#[0-9a-fA-F]{6}$/.test(val)) {
    themeState.accent = val;
    themeState.dark = val;
    savePreferences();
  }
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
  currentChatRef = null;
  activePeerUid = null;
  activeGroupId = null;
  await auth.signOut();
  document.getElementById('main-app').classList.add('hidden');
  document.getElementById('chat-screen').classList.add('hidden');
  document.getElementById('reg-screen').classList.remove('hidden');
  switchAuthMode('login');
};

function startMainApp() {
  document.getElementById('main-app').classList.remove('hidden');
  renderYouTubeProfile();
  listenFriends();
  listenUserChats();
  if (typeof window.listenGroups === 'function') window.listenGroups();
  if (typeof window.initPeerCalls === 'function') window.initPeerCalls();
  if (typeof window.listenIncomingAndHistoryCalls === 'function') window.listenIncomingAndHistoryCalls();
}

// --- Профиль в стиле YouTube ---
function renderYouTubeProfile() {
  renderAvatar(document.getElementById('yt-avatar'), myProfile);
  document.getElementById('yt-name').textContent = myProfile.name || "Пользователь";
  document.getElementById('yt-username').textContent = '@' + (myProfile.username || "user");
}

window.openEditProfileModal = () => {
  document.getElementById('editNameInput').value = myProfile.name || "";
  document.getElementById('editUserInput').value = myProfile.username || "";
  editAvatarBase64 = myProfile.avatar || "";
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
  document.getElementById('edit-profile-panel').classList.remove('hidden');
};
window.closeEditProfileModal = () => {
  document.getElementById('edit-profile-panel').classList.add('hidden');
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
    status.textContent = "Профиль сохранён ✓";
    setTimeout(() => { status.textContent = ""; closeEditProfileModal(); }, 1000);
  } catch (e) { status.textContent = "Ошибка: " + e.message; }
};

// Навигация
window.switchMainTab = (tab) => {
  currentMainTab = tab;
  ['chats', 'calls', 'profile'].forEach(t => {
    document.getElementById('view-' + t).classList.toggle('hidden', t !== tab);
    document.getElementById('nav-' + t).classList.toggle('active', t === tab);
  });
};

window.switchChatsTab = (tab) => {
  document.getElementById('tab-chats').classList.toggle('active', tab === 'chats');
  document.getElementById('tab-friends').classList.toggle('active', tab === 'friends');
  document.getElementById('tab-groups').classList.toggle('active', tab === 'groups');
  document.getElementById('chat-list').classList.toggle('hidden', tab !== 'chats');
  document.getElementById('friends-list').classList.toggle('hidden', tab !== 'friends');
  document.getElementById('groups-list').classList.toggle('hidden', tab !== 'groups');
};

window.openSettings = () => {
  document.getElementById('main-app').classList.add('hidden');
  document.getElementById('settings-screen').classList.remove('hidden');
};
window.closeSettings = () => {
  document.getElementById('settings-screen').classList.add('hidden');
  document.getElementById('main-app').classList.remove('hidden');
};

// Умный поиск
window.onSearchInput = () => {
  clearTimeout(searchDebounceTimer);
  const val = document.getElementById('searchInput').value.trim();
  if (!val) { document.getElementById('search-results').classList.add('hidden'); return; }
  searchDebounceTimer = setTimeout(() => window.findUser(), 250);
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
      let score = 3;
      if (uname === rawQuery || name === rawQuery) score = 0;
      else if (uname.startsWith(rawQuery) || name.startsWith(rawQuery)) score = 1;
      matches.push({ uid, profile: p, score });
    }
  });
  matches.sort((a, b) => a.score - b.score);
  box.replaceChildren();
  box.classList.remove('hidden');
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
  document.getElementById('main-app').classList.add('hidden');
  document.getElementById('chat-screen').classList.add('hidden');
  document.getElementById('user-profile-screen').classList.remove('hidden');
  renderAvatar(document.getElementById('up-avatar'), profile);
  document.getElementById('up-name').textContent = profile.name || "";
  document.getElementById('up-username').textContent = '@' + (profile.username || "");
  updateFriendBtn();
}
function updateFriendBtn() {
  document.getElementById('up-friend-btn').textContent = friendsCache[viewedPeerUid] ? "Убрать из друзей" : "Добавить в друзья";
}
window.closeUserProfile = () => {
  document.getElementById('user-profile-screen').classList.add('hidden');
  if (activePeerUid) document.getElementById('chat-screen').classList.remove('hidden');
  else document.getElementById('main-app').classList.remove('hidden');
};
window.toggleFriend = async () => {
  if (!viewedPeerUid) return;
  const ref = db.ref('friends/' + myUid + '/' + viewedPeerUid);
  if (friendsCache[viewedPeerUid]) await ref.remove(); else await ref.set(true);
  updateFriendBtn();
};
window.messageFromProfile = () => { document.getElementById('user-profile-screen').classList.add('hidden'); openChat(viewedPeerUid, viewedPeerProfile); };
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
      const nm = document.createElement('div'); nm.className = 'list-name'; nm.textContent = p.name;
      const sub = document.createElement('div'); sub.className = 'list-sub'; sub.textContent = '@' + p.username;
      info.append(nm, sub); item.append(av, info);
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
      const nm = document.createElement('div'); nm.className = 'list-name'; nm.textContent = p.name;
      const tm = document.createElement('span'); tm.className = 'muted'; tm.textContent = formatTime(meta.time);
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
  setupChatScreen(groupData.name || "Группа", memberCount + " участников • Настройки", { name: groupData.name || "Г", avatar: "" }, 'groupChats/' + groupId);
}

function setupChatScreen(title, subtitle, avatarProfile, dbPath) {
  document.getElementById('main-app').classList.add('hidden');
  document.getElementById('chat-screen').classList.remove('hidden');
  document.getElementById('peer-name').textContent = title;
  document.getElementById('peer-username').textContent = subtitle;
  renderAvatar(document.getElementById('peer-avatar'), avatarProfile);
  cancelEdit();

  if (currentChatRef) currentChatRef.off();
  currentChatRef = db.ref(dbPath);

  currentChatRef.on('value', async (snap) => {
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
        const senderP = await getUserProfileCached(m.sender);
        const sEl = document.createElement('div');
        sEl.className = 'msg-sender';
        sEl.textContent = senderP.name || 'Участник';
        div.appendChild(sEl);
      }

      if (m.type === 'photo' && typeof m.photo === 'string') {
        const img = document.createElement('img'); img.src = m.photo; img.className = 'msg-photo';
        div.appendChild(img);
      } else if (m.type === 'audio' && typeof m.audio === 'string') {
        const audio = document.createElement('audio'); audio.controls = true; audio.src = m.audio;
        div.appendChild(audio);
      } else {
        const textEl = document.createElement('div'); textEl.textContent = m.text || "";
        div.appendChild(textEl);
      }

      const meta = document.createElement('div'); meta.className = 'msg-meta';
      const editedTag = m.edited ? 'ред. ' : '';
      const readTag = isMine ? (m.read ? '✓✓' : '✓') : '';
      meta.textContent = editedTag + formatTime(m.time) + (readTag ? ' ' + readTag : '');
      div.appendChild(meta);

      // Меню «Изменить / Удалить» по нажатию на сообщение
      div.onclick = (e) => {
        e.stopPropagation();
        openMessageContextMenu(key, m.text || "", isMine, m.type === 'text');
      };

      fragment.appendChild(div);
    }

    if (Object.keys(updates).length > 0) currentChatRef.update(updates);
    box.replaceChildren(fragment);
    box.scrollTop = box.scrollHeight;
  });
}

window.openChatHeaderTarget = () => {
  if (activeGroupId && typeof window.openGroupSettingsModal === 'function') {
    window.openGroupSettingsModal(activeGroupId, activeGroupData);
  } else if (activePeerUid) {
    openUserProfile(activePeerUid, activePeerProfile);
  }
};

window.closeChat = () => {
  if (currentChatRef) currentChatRef.off();
  currentChatRef = null; activePeerUid = null; activeGroupId = null;
  cancelEdit();
  document.getElementById('chat-screen').classList.add('hidden');
  document.getElementById('main-app').classList.remove('hidden');
};

// Контекстное меню сообщения
function openMessageContextMenu(key, text, isMine, isText) {
  contextMsgKey = key; contextMsgText = text; contextMsgIsMine = isMine; contextMsgIsText = isText;
  document.getElementById('ctx-edit-btn').classList.toggle('hidden', !(isMine && isText));
  document.getElementById('ctx-delete-btn').classList.toggle('hidden', !isMine);
  if (!isMine && !(isMine && isText)) return;
  document.getElementById('msg-context-backdrop').classList.remove('hidden');
}
window.closeMessageContextMenu = () => {
  document.getElementById('msg-context-backdrop').classList.add('hidden');
};
window.contextEditMessage = () => {
  closeMessageContextMenu();
  if (!contextMsgKey) return;
  editingMsgKey = contextMsgKey;
  document.getElementById('msgInput').value = contextMsgText;
  document.getElementById('edit-banner').classList.remove('hidden');
  document.getElementById('msgInput').focus();
};
window.contextDeleteMessage = async () => {
  const key = contextMsgKey;
  closeMessageContextMenu();
  if (!currentChatRef || !key) return;
  await currentChatRef.child(key).remove();
};

window.cancelEdit = () => {
  editingMsgKey = null;
  document.getElementById('edit-banner').classList.add('hidden');
};

function updateChatSummary(lastText) {
  const now = Date.now();
  if (activeGroupId) {
    db.ref('groups/' + activeGroupId).update({ lastText, time: now });
    return;
  }
  db.ref('userChats/' + myUid + '/' + activePeerUid).set({ lastText, time: now });
  db.ref('userChats/' + activePeerUid + '/' + myUid).set({ lastText, time: now });
}

window.sendMessage = async () => {
  const input = document.getElementById('msgInput');
  const text = input.value.trim();
  if (!text || !currentChatRef) return;
  if (editingMsgKey) {
    await currentChatRef.child(editingMsgKey).update({ text, edited: true });
    cancelEdit();
  } else {
    await currentChatRef.push({ type: 'text', sender: myUid, text, time: Date.now(), read: false });
    updateChatSummary(text);
  }
  input.value = "";
};

window.sendPhoto = (e) => {
  const file = e.target.files[0]; if (!file || !currentChatRef) return;
  compressImage(file, 720, 0.72, async (b64) => {
    await currentChatRef.push({ type: 'photo', sender: myUid, photo: b64, time: Date.now(), read: false });
    updateChatSummary('📷 Фото');
  });
  e.target.value = "";
};

// Голосовые сообщения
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
            updateChatSummary('🎤 Голосовое сообщение');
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
