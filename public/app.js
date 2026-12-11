const statusBadge = document.getElementById('status-badge');
const pinGate = document.getElementById('pin-gate');
const pinForm = document.getElementById('pin-form');
const pinInput = document.getElementById('pin-input');
const pinError = document.getElementById('pin-error');
const appContent = document.getElementById('app-content');
const hostUrlEl = document.getElementById('host-url');
const hostPinEl = document.getElementById('host-pin');
const hostQrEl = document.getElementById('host-qr');
const stopServerBtn = document.getElementById('stop-server-btn');
const clipboardForm = document.getElementById('clipboard-form');
const clipboardInput = document.getElementById('clipboard-input');
const clipboardList = document.getElementById('clipboard-list');
const clipboardEmpty = document.getElementById('clipboard-empty');
const clearBtn = document.getElementById('clear-btn');
const clearAllBtn = document.getElementById('clear-all-btn');
const uploadForm = document.getElementById('upload-form');
const fileInput = document.getElementById('file-input');
const uploadBtn = document.getElementById('upload-btn');
const progressWrap = document.getElementById('upload-progress-wrap');
const progressBar = document.getElementById('upload-progress-bar');
const uploadStatus = document.getElementById('upload-status');
const fileList = document.getElementById('file-list');
const fileEmpty = document.getElementById('file-empty');

let socket = null;
let items = [];
let isHost = false;
let latestFiles = [];
let clearedAt = Number(sessionStorage.getItem('lan_bridge_cleared_at') || 0);

function setStatus(state, label) {
  statusBadge.className = `badge ${state}`;
  statusBadge.textContent = label;
}

function isValidHttpUrl(text) {
  const trimmed = text.trim();
  if (!/^https?:\/\/\S+$/i.test(trimmed)) return false;
  try {
    const url = new URL(trimmed);
    return url.protocol === 'http:' || url.protocol === 'https:';
  } catch {
    return false;
  }
}

async function copyText(text, button) {
  let copied = false;

  if (navigator.clipboard && window.isSecureContext) {
    try {
      await navigator.clipboard.writeText(text);
      copied = true;
    } catch {
      copied = false;
    }
  }

  // Fallback for http:// LAN URLs on mobile browsers
  if (!copied) {
    const temp = document.createElement('textarea');
    temp.value = text;
    temp.setAttribute('readonly', '');
    temp.style.position = 'fixed';
    temp.style.opacity = '0';
    document.body.appendChild(temp);
    temp.select();
    temp.setSelectionRange(0, temp.value.length);
    try {
      copied = document.execCommand('copy');
    } catch {
      copied = false;
    }
    document.body.removeChild(temp);
  }

  const original = button.textContent;
  button.textContent = copied ? 'Copied!' : 'Copy failed';
  setTimeout(() => {
    button.textContent = original;
  }, 1500);
}

function renderItems() {
  clipboardList.innerHTML = '';
  clipboardEmpty.style.display = items.length === 0 ? 'block' : 'none';

  for (const item of items) {
    const li = document.createElement('li');
    li.className = 'clipboard-item';

    if (isValidHttpUrl(item.text)) {
      const link = document.createElement('a');
      link.className = 'clipboard-link';
      link.href = item.text.trim();
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      link.textContent = item.text.trim();
      li.appendChild(link);
    } else {
      const textEl = document.createElement('div');
      textEl.className = 'clipboard-text';
      textEl.textContent = item.text;
      li.appendChild(textEl);
    }

    const meta = document.createElement('div');
    meta.className = 'clipboard-meta';

    const time = document.createElement('span');
    time.className = 'clipboard-time';
    time.textContent = new Date(item.createdAt).toLocaleTimeString([], {
      hour: '2-digit',
      minute: '2-digit',
    });

    const copyBtn = document.createElement('button');
    copyBtn.type = 'button';
    copyBtn.className = 'btn-copy';
    copyBtn.textContent = 'Copy';
    copyBtn.addEventListener('click', () => copyText(item.text, copyBtn));

    meta.appendChild(time);
    meta.appendChild(copyBtn);
    li.appendChild(meta);
    clipboardList.appendChild(li);
  }
}

function connectWebSocket() {
  const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  const wsUrl = `${protocol}//${window.location.host}`;
  setStatus('connecting', 'Connecting...');

  socket = new WebSocket(wsUrl);

  socket.addEventListener('open', () => {
    setStatus('connected', 'Connected');
  });

  socket.addEventListener('message', (event) => {
    let msg;
    try {
      msg = JSON.parse(event.data);
    } catch {
      return;
    }

    if (msg.type === 'history' && Array.isArray(msg.items)) {
      items = msg.items.filter((item) => new Date(item.createdAt).getTime() > clearedAt);
      renderItems();
    } else if (msg.type === 'clipboard' && msg.item) {
      items.unshift(msg.item);
      if (items.length > 20) items.pop();
      renderItems();
    } else if (msg.type === 'files-updated') {
      loadFiles();
    }
  });

  socket.addEventListener('close', (event) => {
    if (event.code === 4001) {
      showLockedState();
      return;
    }
    setStatus('disconnected', 'Reconnecting...');
    setTimeout(connectWebSocket, 2000);
  });
}

function sendClipboard() {
  const text = clipboardInput.value;
  if (!text.trim() || !socket || socket.readyState !== WebSocket.OPEN) return;

  socket.send(JSON.stringify({ type: 'clipboard', text }));
  clipboardInput.value = '';
  clipboardInput.focus();
}

clipboardForm.addEventListener('submit', (e) => {
  e.preventDefault();
  sendClipboard();
});

clipboardInput.addEventListener('keydown', (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
    e.preventDefault();
    sendClipboard();
  }
});

clearBtn.addEventListener('click', () => {
  clearedAt = Date.now();
  sessionStorage.setItem('lan_bridge_cleared_at', String(clearedAt));
  items = [];
  renderItems();
});

clearAllBtn.addEventListener('click', () => {
  if (socket && socket.readyState === WebSocket.OPEN) {
    socket.send(JSON.stringify({ type: 'clear' }));
  }
});

function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  const units = ['KB', 'MB', 'GB'];
  let value = bytes / 1024;
  let idx = 0;
  while (value >= 1024 && idx < units.length - 1) {
    value /= 1024;
    idx += 1;
  }
  return `${value.toFixed(1)} ${units[idx]}`;
}

function renderFiles(files) {
  latestFiles = files;
  fileList.innerHTML = '';
  fileEmpty.style.display = files.length === 0 ? 'block' : 'none';

  for (const file of files) {
    const li = document.createElement('li');
    li.className = 'file-item';

    const info = document.createElement('div');
    info.className = 'file-info';

    const name = document.createElement('div');
    name.className = 'file-name';
    name.textContent = file.displayName;

    const size = document.createElement('div');
    size.className = 'file-size';
    size.textContent = formatBytes(file.size);

    info.appendChild(name);
    info.appendChild(size);

    const actions = document.createElement('div');
    actions.className = 'file-actions';

    const downloadLink = document.createElement('a');
    downloadLink.className = 'btn-download';
    downloadLink.href = `/api/files/${encodeURIComponent(file.name)}`;
    downloadLink.setAttribute('download', file.displayName);
    downloadLink.textContent = 'Download';
    actions.appendChild(downloadLink);

    if (isHost) {
      const deleteBtn = document.createElement('button');
      deleteBtn.type = 'button';
      deleteBtn.className = 'btn-delete';
      deleteBtn.textContent = 'Delete';
      deleteBtn.addEventListener('click', async () => {
        deleteBtn.disabled = true;
        try {
          await fetch(`/api/files/${encodeURIComponent(file.name)}`, { method: 'DELETE' });
        } catch {
          deleteBtn.disabled = false;
        }
      });
      actions.appendChild(deleteBtn);
    }

    li.appendChild(info);
    li.appendChild(actions);
    fileList.appendChild(li);
  }
}

async function loadFiles() {
  try {
    const res = await fetch('/api/files');
    if (!res.ok) return;
    const data = await res.json();
    if (Array.isArray(data.files)) {
      renderFiles(data.files);
    }
  } catch {
    // Ignore transient network errors
  }
}

uploadForm.addEventListener('submit', (e) => {
  e.preventDefault();
  const files = fileInput.files;
  if (!files || files.length === 0) return;

  const formData = new FormData();
  for (const file of files) {
    formData.append('files', file);
  }

  const xhr = new XMLHttpRequest();
  xhr.open('POST', '/api/upload');

  progressWrap.classList.remove('hidden');
  progressBar.style.width = '0%';
  uploadStatus.textContent = '0%';
  uploadBtn.disabled = true;

  xhr.upload.addEventListener('progress', (event) => {
    if (event.lengthComputable) {
      const percent = Math.round((event.loaded / event.total) * 100);
      progressBar.style.width = `${percent}%`;
      uploadStatus.textContent = `${percent}%`;
    }
  });

  xhr.addEventListener('load', () => {
    uploadBtn.disabled = false;
    if (xhr.status >= 200 && xhr.status < 300) {
      progressBar.style.width = '100%';
      uploadStatus.textContent = 'Done!';
      fileInput.value = '';
      loadFiles();
      setTimeout(() => progressWrap.classList.add('hidden'), 1500);
    } else {
      if (xhr.status === 401) {
        showLockedState();
        return;
      }
      let message = 'Failed';
      try {
        const errData = JSON.parse(xhr.responseText);
        if (errData && errData.error) message = `Failed: ${errData.error}`;
      } catch {
        // Keep generic message
      }
      uploadStatus.textContent = message;
    }
  });

  xhr.addEventListener('error', () => {
    uploadBtn.disabled = false;
    uploadStatus.textContent = 'Error';
  });

  xhr.send(formData);
});

function showLockedState() {
  setStatus('connecting', 'Locked');
  pinGate.classList.remove('hidden');
  appContent.classList.add('hidden');
  pinInput.focus();
}

async function loadHostInfo() {
  try {
    const res = await fetch('/api/host-info');
    if (!res.ok) return;
    const data = await res.json();
    if (data.lanUrl) hostUrlEl.textContent = data.lanUrl;
    if (data.pin) hostPinEl.textContent = data.pin;
    if (data.qrDataUrl) {
      hostQrEl.src = data.qrDataUrl;
      hostQrEl.classList.remove('hidden');
    }
    if (data.isHost) {
      isHost = true;
      stopServerBtn.classList.remove('hidden');
      clearAllBtn.classList.remove('hidden');
      if (latestFiles.length > 0) {
        renderFiles(latestFiles);
      }
    }
  } catch {
    // Ignore transient errors
  }
}

stopServerBtn.addEventListener('click', async () => {
  stopServerBtn.disabled = true;
  stopServerBtn.textContent = 'Stopping...';
  try {
    await fetch('/api/shutdown', { method: 'POST' });
  } catch {
    // Server may close before response finishes
  }
  setStatus('disconnected', 'Stopped');
  stopServerBtn.textContent = 'Server Stopped';
});

function showUnlockedState() {
  pinGate.classList.add('hidden');
  appContent.classList.remove('hidden');
  pinError.classList.add('hidden');
  connectWebSocket();
  loadFiles();
  loadHostInfo();
}

pinForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  const pin = pinInput.value.trim();
  if (!/^\d{4}$/.test(pin)) {
    pinError.textContent = 'Please enter a 4-digit PIN.';
    pinError.classList.remove('hidden');
    return;
  }

  try {
    const res = await fetch('/api/auth', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pin }),
    });
    const data = await res.json();
    if (res.ok && data.authenticated) {
      pinInput.value = '';
      showUnlockedState();
    } else {
      pinError.textContent = data.error || 'Incorrect PIN.';
      pinError.classList.remove('hidden');
      pinInput.select();
    }
  } catch {
    pinError.textContent = 'Connection error. Please try again.';
    pinError.classList.remove('hidden');
  }
});

async function initAuth() {
  try {
    const res = await fetch('/api/auth/status');
    const data = await res.json();
    if (data.authenticated) {
      showUnlockedState();
    } else {
      showLockedState();
    }
  } catch {
    showLockedState();
  }
}

initAuth();
