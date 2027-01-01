// Модуль создания, просмотра страницы и редактирования групп
let editingGroupId = null;
let infoGroupId = null;

window.openCreateGroupModal = async () => {
  editingGroupId = null;
  document.getElementById('group-modal-title').textContent = "Создать группу";
  document.getElementById('group-save-btn').textContent = "Создать";
  document.getElementById('groupNameInput').value = "";
  document.getElementById('group-modal-error').textContent = "";
  await renderGroupMembersChecklist({});
  document.getElementById('group-modal').classList.remove('hidden');
};

window.openGroupSettingsModal = async (groupId, groupData) => {
  editingGroupId = groupId;
  document.getElementById('group-modal-title').textContent = "Редактировать группу";
  document.getElementById('group-save-btn').textContent = "Сохранить";
  document.getElementById('groupNameInput').value = (groupData && groupData.name) || "";
  document.getElementById('group-modal-error').textContent = "";
  await renderGroupMembersChecklist((groupData && groupData.members) || {});
  document.getElementById('group-modal').classList.remove('hidden');
};

window.openEditActiveGroupModal = () => {
  if (!infoGroupId || !activeGroupData) return;
  openGroupSettingsModal(infoGroupId, activeGroupData);
};

window.closeGroupModal = () => {
  document.getElementById('group-modal').classList.add('hidden');
  editingGroupId = null;
};

async function renderGroupMembersChecklist(selectedMembers) {
  const box = document.getElementById('group-members-checklist');
  box.replaceChildren();

  let candidateIds = Object.keys(allUsersCache || {});
  if (candidateIds.length === 0 && typeof db !== 'undefined' && db) {
    try {
      const snap = await db.ref('users').once('value');
      snap.forEach((child) => {
        allUsersCache[child.key] = child.val() || {};
      });
      candidateIds = Object.keys(allUsersCache);
    } catch (e) {}
  }

  candidateIds = candidateIds.filter(uid => uid !== myUid);
  if (candidateIds.length === 0) {
    const p = document.createElement('p');
    p.className = 'muted';
    p.textContent = "Других аккаунтов пока нет — группа создастся с тобой как участником.";
    box.appendChild(p);
    return;
  }

  for (const uid of candidateIds) {
    const p = allUsersCache[uid] || await getUserProfileCached(uid);
    const row = document.createElement('label');
    row.className = 'group-check-row';
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.value = uid;
    cb.checked = Boolean(selectedMembers && selectedMembers[uid]);
    const span = document.createElement('span');
    span.textContent = `${p.name || uid} (@${p.username || 'user'})`;
    row.append(cb, span);
    box.appendChild(row);
  }
}

window.saveGroupFromModal = async () => {
  const errEl = document.getElementById('group-modal-error');
  errEl.textContent = "";
  const name = document.getElementById('groupNameInput').value.trim();
  if (!name) { errEl.textContent = "Введи название группы"; return; }
  if (!myUid) { errEl.textContent = "Ты не авторизован"; return; }

  const members = { [myUid]: true };
  document.querySelectorAll('#group-members-checklist input[type="checkbox"]:checked').forEach((cb) => {
    members[cb.value] = true;
  });

  try {
    if (editingGroupId) {
      await db.ref('groups/' + editingGroupId).update({ name, members });
      if (activeGroupId === editingGroupId) {
        activeGroupData = { ...(activeGroupData || {}), name, members };
        document.getElementById('peer-name').textContent = name;
        document.getElementById('peer-username').textContent = Object.keys(members).length + " участников • Нажми для инфо";
      }
      if (infoGroupId === editingGroupId) {
        activeGroupData = { ...(activeGroupData || {}), name, members };
        window.renderGroupInfoMembers(activeGroupData);
      }
    } else {
      const groupId = db.ref('groups').push().key;
      const newGroup = {
        name,
        owner: myUid,
        members,
        lastText: 'Группа создана',
        time: Date.now()
      };
      await db.ref('groups/' + groupId).set(newGroup);
      switchChatsTab('groups');
    }
    closeGroupModal();
  } catch (e) {
    errEl.textContent = "Ошибка сохранения группы: " + e.message;
  }
};

window.openGroupInfoScreen = (groupId, groupData) => {
  infoGroupId = groupId;
  activeGroupData = groupData || activeGroupData;
  window.renderGroupInfoMembers(activeGroupData || {});
  navigateToScreen('group-info-screen');
};

window.renderGroupInfoMembers = (groupData) => {
  if (!groupData) return;
  const av = document.getElementById('gi-avatar');
  av.replaceChildren();
  av.textContent = (groupData.name && groupData.name[0]) ? groupData.name[0].toUpperCase() : "Г";
  document.getElementById('gi-name').textContent = groupData.name || "Группа";

  const memberIds = Object.keys(groupData.members || {});
  document.getElementById('gi-count').textContent = memberIds.length + " участников";

  const list = document.getElementById('gi-members-list');
  list.replaceChildren();
  for (const uid of memberIds) {
    const p = allUsersCache[uid] || (uid === myUid ? myProfile : { name: uid, username: 'user', avatar: '' });
    const item = document.createElement('div'); item.className = 'list-item';
    const mAv = document.createElement('div'); mAv.className = 'avatar-sm'; renderAvatar(mAv, p);
    const info = document.createElement('div'); info.className = 'list-info';
    const nm = document.createElement('div'); nm.className = 'list-name';
    nm.textContent = (p.name || 'Пользователь') + (uid === myUid ? ' (ты)' : '');
    const sub = document.createElement('div'); sub.className = 'list-sub'; sub.textContent = '@' + (p.username || 'user');
    info.append(nm, sub);
    item.append(mAv, info);
    if (uid !== myUid) {
      item.onclick = () => openUserProfile(uid, p);
    }
    list.appendChild(item);
  }
};

window.openActiveGroupChatFromInfo = () => {
  if (!infoGroupId || !activeGroupData) return;
  openGroupChat(infoGroupId, activeGroupData);
};

window.listenGroups = () => {
  db.ref('groups').on('value', (snap) => {
    const box = document.getElementById('groups-list');
    const items = [];
    snap.forEach((child) => {
      const g = child.val();
      if (g && g.members && g.members[myUid]) {
        items.push({ id: child.key, ...g });
      }
    });
    items.sort((a, b) => (b.time || 0) - (a.time || 0));

    if (items.length === 0) {
      box.innerHTML = '<p class="empty-state">Групп пока нет. Нажми «+» сверху, чтобы создать.</p>';
      return;
    }
    const fragment = document.createDocumentFragment();
    for (const g of items) {
      const item = document.createElement('div'); item.className = 'list-item';
      const av = document.createElement('div'); av.className = 'avatar-sm';
      av.textContent = (g.name && g.name[0]) ? g.name[0].toUpperCase() : "Г";
      const info = document.createElement('div'); info.className = 'list-info';
      const row = document.createElement('div'); row.className = 'list-row';
      const nm = document.createElement('div'); nm.className = 'list-name'; nm.textContent = g.name;
      const tm = document.createElement('span'); tm.className = 'list-time'; tm.textContent = formatTime(g.time);
      row.append(nm, tm);
      const sub = document.createElement('div'); sub.className = 'list-sub';
      sub.textContent = `${Object.keys(g.members || {}).length} уч. • ${g.lastText || ''}`;
      info.append(row, sub);
      item.append(av, info);
      item.onclick = () => openGroupChat(g.id, g);
      fragment.appendChild(item);
    }
    box.replaceChildren(fragment);
  });
};
