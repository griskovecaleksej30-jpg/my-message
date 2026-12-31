// Модуль аудиозвонков (PeerJS WebRTC + Firebase сигнализация)
let peer = null;
let currentPeerCall = null;
let localCallStream = null;
let remoteAudioEl = null;

let activeCallId = null;
let activeCallData = null;
let callTimerInterval = null;
let callSeconds = 0;
let isMuted = false;

window.initPeerCalls = () => {
  if (peer || typeof Peer === 'undefined' || !myUid) return;
  try {
    peer = new Peer('msg_' + myUid, { debug: 0 });
    peer.on('call', async (incomingCall) => {
      currentPeerCall = incomingCall;
      try {
        localCallStream = await requestMicrophonePermission();
        incomingCall.answer(localCallStream);
        attachRemoteAudio(incomingCall);
      } catch (e) {
        // Пользователь может ответить позже через кнопку «Принять»
      }
    });
  } catch (e) {}
};

async function requestMicrophonePermission() {
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    throw new Error("Браузер не поддерживает микрофон");
  }
  return await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
}

function attachRemoteAudio(call) {
  call.on('stream', (remoteStream) => {
    if (!remoteAudioEl) {
      remoteAudioEl = document.createElement('audio');
      remoteAudioEl.autoplay = true;
      document.body.appendChild(remoteAudioEl);
    }
    remoteAudioEl.srcObject = remoteStream;
  });
}

window.startCall = async (peerUid, peerProfile) => {
  if (!peerUid || typeof db === 'undefined' || !db) return;
  try {
    localCallStream = await requestMicrophonePermission();
  } catch (e) {
    alert("Разреши доступ к микрофону для звонка");
    return;
  }

  const callId = db.ref('calls').push().key;
  activeCallId = callId;
  await db.ref('calls/' + callId).set({
    from: myUid,
    to: peerUid,
    status: 'ringing',
    time: Date.now()
  });

  if (peer) {
    const outgoing = peer.call('msg_' + peerUid, localCallStream);
    currentPeerCall = outgoing;
    if (outgoing) attachRemoteAudio(outgoing);
  }

  showCallOverlay(peerProfile, 'Вызов...', false);
  watchActiveCall(callId);
};

function showCallOverlay(profile, statusText, isIncoming) {
  renderAvatar(document.getElementById('call-avatar'), profile);
  document.getElementById('call-peer-name').textContent = (profile && profile.name) || "Пользователь";
  document.getElementById('call-status').textContent = statusText;
  document.getElementById('call-timer').textContent = "00:00";
  document.getElementById('call-accept-btn').classList.toggle('hidden', !isIncoming);
  document.getElementById('call-overlay').classList.remove('hidden');
}

function startCallTimer() {
  stopCallTimer();
  callSeconds = 0;
  callTimerInterval = setInterval(() => {
    callSeconds++;
    const m = String(Math.floor(callSeconds / 60)).padStart(2, '0');
    const s = String(callSeconds % 60).padStart(2, '0');
    document.getElementById('call-timer').textContent = m + ':' + s;
  }, 1000);
}

function stopCallTimer() {
  if (callTimerInterval) { clearInterval(callTimerInterval); callTimerInterval = null; }
}

function stopLocalAudio() {
  if (localCallStream) {
    localCallStream.getTracks().forEach(t => t.stop());
    localCallStream = null;
  }
  if (currentPeerCall) {
    try { currentPeerCall.close(); } catch (e) {}
    currentPeerCall = null;
  }
}

function watchActiveCall(callId) {
  db.ref('calls/' + callId).on('value', (snap) => {
    const data = snap.val();
    if (!data) return;
    activeCallData = data;
    if (data.status === 'active') {
      document.getElementById('call-status').textContent = 'Разговор';
      document.getElementById('call-accept-btn').classList.add('hidden');
      if (!callTimerInterval) startCallTimer();
    } else if (data.status === 'ended' || data.status === 'declined') {
      stopCallTimer();
      stopLocalAudio();
      document.getElementById('call-overlay').classList.add('hidden');
      db.ref('calls/' + callId).off();
      activeCallId = null; activeCallData = null; isMuted = false;
      document.getElementById('call-mute-btn').textContent = '🎙';
    }
  });
}

window.acceptCall = async () => {
  if (!activeCallId) return;
  try {
    localCallStream = await requestMicrophonePermission();
    if (currentPeerCall) {
      currentPeerCall.answer(localCallStream);
      attachRemoteAudio(currentPeerCall);
    }
  } catch (e) {
    alert("Разреши доступ к микрофону, чтобы принять звонок");
    return;
  }
  await db.ref('calls/' + activeCallId).update({ status: 'active' });
};

window.endOrDeclineCall = async () => {
  if (!activeCallId) {
    stopLocalAudio();
    document.getElementById('call-overlay').classList.add('hidden');
    return;
  }
  const nextStatus = (activeCallData && activeCallData.status === 'ringing' && activeCallData.to === myUid)
    ? 'declined' : 'ended';
  await db.ref('calls/' + activeCallId).update({ status: nextStatus });
};

window.toggleMute = () => {
  isMuted = !isMuted;
  if (localCallStream) {
    localCallStream.getAudioTracks().forEach(t => { t.enabled = !isMuted; });
  }
  document.getElementById('call-mute-btn').textContent = isMuted ? '🔇' : '🎙';
};

window.listenIncomingAndHistoryCalls = () => {
  db.ref('calls').orderByChild('time').limitToLast(30).on('value', async (snap) => {
    const list = document.getElementById('calls-list');
    const items = [];
    snap.forEach((child) => {
      const c = child.val();
      if (c && (c.from === myUid || c.to === myUid)) items.push({ id: child.key, ...c });
    });
    items.reverse();

    const incoming = items.find(c => c.to === myUid && c.status === 'ringing');
    if (incoming && activeCallId !== incoming.id) {
      activeCallId = incoming.id;
      const p = await getUserProfileCached(incoming.from);
      showCallOverlay(p, 'Входящий аудиозвонок', true);
      watchActiveCall(incoming.id);
    }

    if (items.length === 0) {
      list.innerHTML = '<p class="empty-state">Здесь будут отображаться аудиозвонки</p>';
      return;
    }

    const fragment = document.createDocumentFragment();
    for (const c of items) {
      const peerUid = c.from === myUid ? c.to : c.from;
      const p = await getUserProfileCached(peerUid);
      const item = document.createElement('div'); item.className = 'list-item';
      const av = document.createElement('div'); av.className = 'avatar-sm'; renderAvatar(av, p);
      const info = document.createElement('div'); info.className = 'list-info';
      const nm = document.createElement('div'); nm.className = 'list-name'; nm.textContent = p.name;
      const sub = document.createElement('div'); sub.className = 'list-sub';
      const dir = c.from === myUid ? 'Исходящий' : 'Входящий';
      sub.textContent = `${dir} • ${c.status} • ${formatTime(c.time)}`;
      info.append(nm, sub);
      const callBtn = document.createElement('button'); callBtn.className = 'icon-btn'; callBtn.textContent = '📞';
      callBtn.onclick = (e) => { e.stopPropagation(); window.startCall(peerUid, p); };
      item.append(av, info, callBtn);
      item.onclick = () => openUserProfile(peerUid, p);
      fragment.appendChild(item);
    }
    list.replaceChildren(fragment);
  });
};
