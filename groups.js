// Модуль создания и настройки групп
let editingGroupId = null;

window.openCreateGroupModal = async () => {
  editingGroupId = null;
  document.getElementById('group-modal-title').textContent = "Создать группу";
  document.getElementById('group-save-btn').textContent = "Создать";
  document.getElementById('groupNameInput').value = "";
  await renderGroupMembersChecklist({});
  document.getElementById('group-modal').classList.remove('hidden');
};

window.openGroupSettingsModal = async (groupId, groupData) => {
  editingGroupId = groupId;
  document.getElementById('group-modal-title').textContent = "Настройки группы";
  document.getElementById('group-save-btn').textContent = "Сохранить";
  document.getElementById('groupNameInput').value = (groupData && groupData.name) || "";
  await renderGroupMembersChecklist((groupData && groupData.members) || {});
  document.getElementById('group-modal').classList.remove('hidden');
};

window.closeGroupModal = () => {
  document.getElementById('group-modal').classList.add('hidden');
  editingGroupId = null;
};

async function renderGroupMembersChecklist(selectedMembers) {
  const box = document.getElementById('group-members-checklist');
  box.replaceChildren();
  const friendUids = Object.keys(friendsCache || {});
  if (friendUids.length === 0) {
    const p = document.createElement('p');
    p.className = 'muted';
    p.textContent = "Добавь друзей, чтобы включить их в группу (создатель добавится автоматически).";
    box.appendChild(p);
    return;
  }
  for (const uid of friendUids) {
    const p = await getUserProfileCached(uid);
    const row = document.createElement('label');
    row.className = 'group-check-row';
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.value = uid;
    cb.checked = Boolean(selectedMembers[uid]);
    const span = document.createElement('span');
    span.textContent = `${p.name} (@${p.username})`;
    row.append(cb, span);
    box.appendChild(row);
  }
}

window.saveGroupFromModal = async () => {
  const name = document.getElementById('groupNameInput').value.trim();
  if (!name) { alert("Введи название группы"); return; }

  const members = { [myUid]: true };
  document.querySelectorAll('#group-members-checklist input[type="checkbox"]:checked').forEach((cb) => {
    members[cb.value] = true;
  });

  if (editingGroupId) {
    await db.ref('groups/' + editingGroupId).update({ name, members });
    if (activeGroupId === editingGroupId) {
      activeGroupData = { ...(activeGroupData || {}), name, members };
      document.getElementById('peer-name').textContent = name;
      document.getElementById('peer-username').textContent = Object.keys(members).length + " участников • Настройки";
    }
  } else {
    const groupId = db.ref('groups').push().key;
    await db.ref('groups/' + groupId).set({
      name,
      owner: myUid,
      members,
      lastText: 'Группа создана',
      time: Date.now()
    });
  }
  closeGroupModal();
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
      const tm = document.createElement('span'); tm.className = 'muted'; tm.textContent = formatTime(g.time);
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
