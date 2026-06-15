const params = new URLSearchParams(window.location.search);
let roomId = params.get('room') || 'default';

const els = {
  status: document.getElementById('status'),
  statusText: document.getElementById('status-text'),
  roomId: document.getElementById('room-id'),
  board: document.getElementById('board'),
  items: document.getElementById('items'),
  empty: document.getElementById('empty-state'),
  composer: document.getElementById('composer'),
  composerPreview: document.getElementById('composer-preview'),
  composerPreviewText: document.getElementById('composer-preview-text'),
  sendText: document.getElementById('send-text'),
  copyLink: document.getElementById('copy-link'),
  newRoom: document.getElementById('new-room'),
  toast: document.getElementById('toast'),
};

const items = new Map();
let ws = null;
let reconnectTimer = null;
let reconnectDelay = 1000;

function uid() {
  return `${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
}

function formatTime(ts) {
  return new Date(ts).toLocaleString('ro-RO', {
    day: '2-digit',
    month: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function showToast(message) {
  els.toast.textContent = message;
  els.toast.classList.add('show');
  clearTimeout(showToast.timer);
  showToast.timer = setTimeout(() => els.toast.classList.remove('show'), 2400);
}

function setStatus(state, text) {
  els.status.classList.remove('connected', 'disconnected');
  if (state) els.status.classList.add(state);
  els.statusText.textContent = text;
}

function isConnected() {
  return ws && ws.readyState === WebSocket.OPEN;
}

function updateEmptyState() {
  const topLevel = [...items.values()].filter((item) => !item.parentId);
  els.empty.classList.toggle('hidden', topLevel.length > 0);
}

function wsUrl() {
  const backend = window.APP_CONFIG?.WS_BACKEND_URL?.trim();
  if (backend) {
    const base = new URL(backend);
    const protocol = base.protocol === 'https:' ? 'wss:' : 'ws:';
    return `${protocol}//${base.host}/?room=${encodeURIComponent(roomId)}`;
  }
  const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${protocol}//${window.location.host}/?room=${encodeURIComponent(roomId)}`;
}

function send(payload) {
  if (!isConnected()) {
    showToast('Nu ești conectat. Așteaptă reconectarea...');
    return false;
  }
  ws.send(JSON.stringify(payload));
  return true;
}

function kindLabel(kind) {
  return kind === 'image' ? 'Screenshot' : 'Text';
}

function createItemNode(item, isReply) {
  const node = document.createElement('article');
  node.className = isReply ? 'item item-reply' : 'item';
  node.dataset.id = item.id;

  node.innerHTML = `
    <div class="item-header">
      <div class="item-badges">
        <span class="badge">${kindLabel(item.kind)}</span>
        <span class="item-meta"></span>
      </div>
      <button type="button" class="item-delete" title="Șterge">✕</button>
    </div>
    <div class="item-body"></div>
    <div class="replies"></div>
    <div class="reply-box">
      <input type="text" class="reply-input" placeholder="Răspunde..." maxlength="2000">
      <button type="button" class="btn btn-small btn-primary reply-send">Răspunde</button>
    </div>
  `;

  node.querySelector('.item-delete').addEventListener('click', () => {
    send({ type: 'delete', id: item.id });
  });

  const replyInput = node.querySelector('.reply-input');
  const replySend = node.querySelector('.reply-send');

  function submitReply() {
    const text = replyInput.value.trim();
    if (!text) return;
    if (addText(text, item.id)) {
      replyInput.value = '';
    }
  }

  replySend.addEventListener('click', submitReply);
  replyInput.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      submitReply();
    }
  });

  return node;
}

function fillItemNode(node, item) {
  node.querySelector('.item-meta').textContent = formatTime(item.createdAt);
  const body = node.querySelector('.item-body');

  if (item.kind === 'text') {
    body.className = 'item-body item-text';
    body.textContent = item.text;
  } else if (item.kind === 'image') {
    body.className = 'item-body item-image';
    body.innerHTML = `<img src="${item.dataUrl}" alt="Screenshot" loading="lazy">`;
  }
}

function renderAll() {
  els.items.innerHTML = '';

  const topLevel = [...items.values()]
    .filter((item) => !item.parentId)
    .sort((a, b) => a.createdAt - b.createdAt);

  for (const item of topLevel) {
    renderThread(item);
  }

  updateEmptyState();
}

function renderThread(item, isReply = false) {
  let node = document.querySelector(`[data-id="${item.id}"]`);

  if (!node) {
    node = createItemNode(item, isReply);
    if (isReply) {
      const parentNode = document.querySelector(`[data-id="${item.parentId}"] .replies`);
      if (parentNode) {
        parentNode.appendChild(node);
      } else {
        els.items.appendChild(node);
      }
    } else {
      els.items.appendChild(node);
    }
  }

  fillItemNode(node, item);
  items.set(item.id, item);

  const replies = [...items.values()]
    .filter((entry) => entry.parentId === item.id)
    .sort((a, b) => a.createdAt - b.createdAt);

  for (const reply of replies) {
    renderThread(reply, true);
  }
}

function removeItems(ids) {
  for (const id of ids) {
    items.delete(id);
    const node = document.querySelector(`[data-id="${id}"]`);
    if (node) node.remove();
  }
  updateEmptyState();
}

function clearBoard() {
  items.clear();
  els.items.innerHTML = '';
  updateEmptyState();
}

function connect() {
  if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) {
    return;
  }

  setStatus(null, 'Conectare...');
  ws = new WebSocket(wsUrl());

  ws.addEventListener('open', () => {
    reconnectDelay = 1000;
    setStatus('connected', 'Conectat');
  });

  ws.addEventListener('message', (event) => {
    const msg = JSON.parse(event.data);

    if (msg.type === 'sync') {
      clearBoard();
      for (const item of msg.items || []) {
        items.set(item.id, item);
      }
      renderAll();
      return;
    }

    if (msg.type === 'add') {
      items.set(msg.item.id, msg.item);
      if (msg.item.parentId) {
        renderThread(msg.item, true);
      } else {
        renderThread(msg.item, false);
      }
      updateEmptyState();
      return;
    }

    if (msg.type === 'delete') {
      removeItems(msg.ids || [msg.id]);
      return;
    }

    if (msg.type === 'error') {
      showToast(msg.message || 'Eroare');
    }
  });

  ws.addEventListener('close', () => {
    setStatus('disconnected', 'Deconectat — reconectare...');
    scheduleReconnect();
  });

  ws.addEventListener('error', () => {
    ws.close();
  });
}

function scheduleReconnect() {
  clearTimeout(reconnectTimer);
  reconnectTimer = setTimeout(() => {
    reconnectDelay = Math.min(reconnectDelay * 1.5, 10000);
    connect();
  }, reconnectDelay);
}

function addText(text, parentId = null) {
  const trimmed = text.trim();
  if (!trimmed) return false;

  return send({
    type: 'add',
    item: {
      id: uid(),
      kind: 'text',
      text: trimmed,
      parentId,
      createdAt: Date.now(),
    },
  });
}

function addImage(file, parentId = null) {
  if (!file || !file.type.startsWith('image/')) return;

  const reader = new FileReader();
  reader.onload = () => {
    if (
      send({
        type: 'add',
        item: {
          id: uid(),
          kind: 'image',
          dataUrl: reader.result,
          parentId,
          createdAt: Date.now(),
        },
      })
    ) {
      showToast(parentId ? 'Screenshot adăugat ca răspuns' : 'Screenshot adăugat');
    }
  };
  reader.readAsDataURL(file);
}

function handlePaste(event) {
  const clipboard = event.clipboardData;
  if (!clipboard) return;

  const imageItem = [...clipboard.items].find((item) => item.type.startsWith('image/'));
  if (imageItem) {
    event.preventDefault();
    addImage(imageItem.getAsFile());
    return;
  }

  if (event.target.matches('textarea, input')) return;

  const text = clipboard.getData('text/plain');
  if (text && text.trim()) {
    event.preventDefault();
    addText(text);
  }
}

function randomRoomId() {
  return Math.random().toString(36).slice(2, 10);
}

function updateComposerPreview() {
  const value = els.composer.value;
  if (!value) {
    els.composerPreviewText.textContent = '';
    els.composerPreview.classList.add('hidden');
    return;
  }
  els.composerPreviewText.textContent = value;
  els.composerPreview.classList.remove('hidden');
}

function submitComposer() {
  if (addText(els.composer.value)) {
    els.composer.value = '';
    updateComposerPreview();
    els.composer.focus();
  }
}

els.roomId.textContent = roomId;

els.sendText.addEventListener('click', submitComposer);

els.composer.addEventListener('input', updateComposerPreview);

els.composer.addEventListener('keydown', (event) => {
  if (event.key === 'Enter' && !event.shiftKey) {
    event.preventDefault();
    submitComposer();
  }
});

document.addEventListener('paste', handlePaste);

els.empty.addEventListener('click', () => {
  els.composer.focus();
});

els.board.addEventListener('click', (event) => {
  if (event.target === els.board || event.target === els.empty) {
    els.composer.focus();
  }
});

els.copyLink.addEventListener('click', async () => {
  const url = `${window.location.origin}${window.location.pathname}?room=${encodeURIComponent(roomId)}`;
  try {
    await navigator.clipboard.writeText(url);
    showToast('Link copiat!');
  } catch {
    prompt('Copiază link-ul:', url);
  }
});

els.newRoom.addEventListener('click', () => {
  roomId = randomRoomId();
  window.history.replaceState({}, '', `?room=${encodeURIComponent(roomId)}`);
  els.roomId.textContent = roomId;
  clearBoard();
  if (ws) ws.close();
  connect();
  showToast('Cameră nouă creată');
});

connect();
updateEmptyState();
