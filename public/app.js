const apiBase = '';
let currentUser = null;
let authToken = localStorage.getItem('token') || null;
let ws = null;
let conversations = [];
let activeConversationId = null;
let messages = new Map(); // conversationId -> array
let typingTimeout = null;

const statusPill = document.getElementById('status');
const currentUserEl = document.getElementById('currentUser');
const enableNotificationsBtn = document.getElementById('enableNotifications');

const registerForm = document.getElementById('registerForm');
const regUsername = document.getElementById('regUsername');
const regDisplayName = document.getElementById('regDisplayName');
const regPassword = document.getElementById('regPassword');
const loginForm = document.getElementById('loginForm');
const loginUsername = document.getElementById('loginUsername');
const loginPassword = document.getElementById('loginPassword');

const conversationForm = document.getElementById('conversationForm');
const participantIdsInput = document.getElementById('participantIds');
const conversationNameInput = document.getElementById('conversationName');
const isGroupInput = document.getElementById('isGroup');
const refreshConversationsBtn = document.getElementById('refreshConversations');
const renameInput = document.getElementById('renameInput');
const renameBtn = document.getElementById('renameBtn');
const addMembersInput = document.getElementById('addMembersInput');
const addMembersBtn = document.getElementById('addMembersBtn');
const findUserInput = document.getElementById('findUserInput');
const findUserBtn = document.getElementById('findUserBtn');
const userSearchResults = document.getElementById('userSearchResults');
const conversationList = document.getElementById('conversationList');

const activeConversationEl = document.getElementById('activeConversation');
const messagesEl = document.getElementById('messages');
const typingEl = document.getElementById('typing');
const messageForm = document.getElementById('messageForm');
const messageInput = document.getElementById('messageInput');
const fileInput = document.getElementById('fileInput');
const searchInput = document.getElementById('searchInput');
const searchBtn = document.getElementById('searchBtn');

function setStatus(online) {
  statusPill.textContent = online ? 'online' : 'offline';
  statusPill.className = `pill ${online ? 'online' : 'offline'}`;
}

function logError(err) {
  console.error(err);
  alert(err.message || err);
}

async function api(path, options = {}) {
  const headers = { ...(options.headers || {}) };
  if (!(options.body instanceof FormData)) headers['content-type'] = headers['content-type'] || 'application/json';
  if (authToken) headers.Authorization = `Bearer ${authToken}`;
  const res = await fetch(apiBase + path, { ...options, headers });
  if (!res.ok) {
    const text = await res.text();
    throw new Error(text || 'Request failed');
  }
  return res.headers.get('content-type')?.includes('application/json') ? res.json() : res.text();
}

function connectSocket() {
  if (!authToken) return;
  if (ws) ws.close();
  const url = `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}`;
  ws = new WebSocket(url);

  ws.onopen = () => {
    setStatus(true);
    ws.send(JSON.stringify({ type: 'auth', token: authToken }));
  };

  ws.onclose = () => {
    setStatus(false);
    setTimeout(connectSocket, 2000);
  };

  ws.onerror = (evt) => console.error('ws error', evt);

  ws.onmessage = (event) => {
    const data = JSON.parse(event.data);
    if (data.type === 'authConfirmed') {
      console.log('authed');
    } else if (data.type === 'newMessage') {
      upsertMessage(data.message);
      renderMessages();
      if (activeConversationId === data.message.conversationId && data.message.senderId !== currentUser._id) {
        markRead(data.message.id);
      }
      maybeNotify(data.message);
    } else if (data.type === 'messageSent') {
      replaceTempMessage(data.tempId, data.message);
      renderMessages();
    } else if (data.type === 'messageStatus') {
      updateMessageStatus(data.messageId, data.status, data.at);
      renderMessages();
    } else if (data.type === 'typing') {
      if (data.conversationId === activeConversationId && data.from !== currentUser._id) {
        typingEl.textContent = `${data.from} is typing...`;
        clearTimeout(typingTimeout);
        typingTimeout = setTimeout(() => (typingEl.textContent = ''), 1200);
      }
    } else if (data.type === 'error') {
      logError(new Error(data.message));
    }
  };
}

function storeAuth(user, token) {
  currentUser = user;
  authToken = token;
  localStorage.setItem('token', token);
  currentUserEl.textContent = `Logged in as ${user.displayName || user.username} (id: ${user._id})`;
  connectSocket();
  loadConversations().catch(logError);
}

async function handleRegister(e) {
  e.preventDefault();
  try {
    const payload = {
      username: regUsername.value.trim(),
      displayName: regDisplayName.value.trim(),
      password: regPassword.value
    };
    const { user, token } = await api('/auth/register', {
      method: 'POST',
      body: JSON.stringify(payload)
    });
    storeAuth(user, token);
  } catch (err) {
    logError(err);
  }
}

async function handleLogin(e) {
  e.preventDefault();
  try {
    const payload = {
      username: loginUsername.value.trim(),
      password: loginPassword.value
    };
    const { user, token } = await api('/auth/login', {
      method: 'POST',
      body: JSON.stringify(payload)
    });
    storeAuth(user, token);
  } catch (err) {
    logError(err);
  }
}

async function handleConversationSubmit(e) {
  e.preventDefault();
  if (!currentUser) return alert('Login first');
  try {
    const ids = participantIdsInput.value
      .split(',')
      .map((x) => x.trim())
      .filter(Boolean);
  if (!ids.includes(currentUser._id)) ids.push(currentUser._id);
    const conversation = await api('/conversations', {
      method: 'POST',
      body: JSON.stringify({
        participantIds: ids,
        name: conversationNameInput.value.trim(),
        isGroup: isGroupInput.checked
      })
    });
    conversations.unshift(conversation);
    renderConversations();
  } catch (err) {
    logError(err);
  }
}

async function handleRename() {
  if (!activeConversationId) return alert('Select a conversation');
  if (!renameInput.value.trim()) return;
  const updated = await api(`/conversations/${activeConversationId}`, {
    method: 'PATCH',
    body: JSON.stringify({ name: renameInput.value.trim() })
  });
  conversations = conversations.map((c) => (c._id === updated._id ? updated : c));
  renderConversations();
}

function renderUserSearch(users) {
  userSearchResults.innerHTML = '';
  users.forEach((u) => {
    const li = document.createElement('li');
    li.textContent = `${u.username} (${u._id})`;
    li.style.cursor = 'pointer';
    li.onclick = () => {
      const existing = participantIdsInput.value.trim();
      participantIdsInput.value = existing ? `${existing},${u._id}` : u._id;
    };
    userSearchResults.appendChild(li);
  });
  if (!users.length) {
    const li = document.createElement('li');
    li.textContent = 'No users found';
    userSearchResults.appendChild(li);
  }
}

async function handleFindUser() {
  const term = findUserInput.value.trim();
  if (!term) return;
  const users = await api(`/users/search?term=${encodeURIComponent(term)}`);
  renderUserSearch(users);
}

async function handleAddMembers() {
  if (!activeConversationId) return alert('Select a conversation');
  const ids = addMembersInput.value
    .split(',')
    .map((x) => x.trim())
    .filter(Boolean);
  if (!ids.length) return;
  const updated = await api(`/conversations/${activeConversationId}/members`, {
    method: 'POST',
    body: JSON.stringify({ userIds: ids })
  });
  conversations = conversations.map((c) => (c._id === updated._id ? updated : c));
  renderConversations();
}

async function loadConversations() {
  if (!currentUser) return;
  const data = await api(`/conversations`);
  conversations = data;
  renderConversations();
}

function renderConversations() {
  conversationList.innerHTML = '';
  conversations.forEach((c) => {
    const li = document.createElement('li');
    const title = c.name || (c.isGroup ? 'Group' : 'Conversation');
    li.textContent = `${title} • ${c.participants.length} participants`;
    if (c._id === activeConversationId) li.classList.add('active');
    li.onclick = () => selectConversation(c._id);
    conversationList.appendChild(li);
  });
}

async function selectConversation(id) {
  activeConversationId = id;
  activeConversationEl.textContent = `Conversation: ${id}`;
  await loadMessages(id);
  renderMessages();
  markUnreadAsRead();
}

async function loadMessages(conversationId) {
  const data = await api(`/conversations/${conversationId}/messages`);
  messages.set(conversationId, data.map(normalizeMessage));
}

function renderMessages(listOverride) {
  const list = listOverride || messages.get(activeConversationId) || [];
  messagesEl.innerHTML = '';
  list.forEach((m) => {
    const div = document.createElement('div');
    div.className = `msg ${m.senderId === currentUser?._id ? 'self' : 'peer'}`;
    const body =
      m.type === 'media' && m.mediaUrl
        ? `<a href="${m.mediaUrl}" target="_blank">📎 Attachment</a>`
        : m.content;
    div.innerHTML = `
      <div>${body}</div>
      <div class="meta">${new Date(m.createdAt).toLocaleTimeString()} • ${m.status}</div>
    `;
    messagesEl.appendChild(div);
  });
  messagesEl.scrollTop = messagesEl.scrollHeight;
}

function upsertMessage(msg) {
  const convId = msg.conversationId;
  const list = messages.get(convId) || [];
  const exists = list.find((m) => m.id === msg.id);
  if (!exists) {
    list.push(normalizeMessage(msg));
    list.sort((a, b) => new Date(a.createdAt) - new Date(b.createdAt));
  }
  messages.set(convId, list);
}

function replaceTempMessage(tempId, real) {
  const list = messages.get(real.conversationId) || [];
  const idx = list.findIndex((m) => m.tempId === tempId);
  if (idx >= 0) {
    list[idx] = normalizeMessage(real);
  } else {
    list.push(normalizeMessage(real));
  }
  list.sort((a, b) => new Date(a.createdAt) - new Date(b.createdAt));
  messages.set(real.conversationId, list);
}

function updateMessageStatus(messageId, status, at) {
  for (const [cid, list] of messages.entries()) {
    const msg = list.find((m) => m.id === messageId);
    if (msg) {
      msg.status = status;
      if (status === 'read') msg.readAt = at;
    }
  }
}

function normalizeMessage(m) {
  return {
    id: m.id || String(m._id || ''),
    conversationId: m.conversationId,
    senderId: m.senderId,
    content: m.content,
    type: m.type || 'text',
    mediaUrl: m.mediaUrl,
    status: m.status || 'sent',
    createdAt: m.createdAt,
    tempId: m.tempId
  };
}

function sendTyping(isTyping) {
  if (!ws || ws.readyState !== WebSocket.OPEN || !activeConversationId) return;
  ws.send(
    JSON.stringify({
      type: 'typing',
      conversationId: activeConversationId,
      isTyping
    })
  );
}

function markRead(messageId) {
  if (!ws || ws.readyState !== WebSocket.OPEN) return;
  ws.send(JSON.stringify({ type: 'markRead', messageId }));
}

function markUnreadAsRead() {
  const list = messages.get(activeConversationId) || [];
  list.forEach((m) => {
    if (m.senderId !== currentUser._id && m.status !== 'read') {
      markRead(m.id);
    }
  });
}

async function handleSendMessage(e) {
  e.preventDefault();
  if (!currentUser) return alert('Login first');
  if (!activeConversationId) return alert('Select a conversation first');
  const content = messageInput.value.trim();
  const file = fileInput.files[0];
  if (!content && !file) return;

  let mediaUrl;
  let type = 'text';
  if (file) {
    const form = new FormData();
    form.append('file', file);
    const upload = await api('/upload', { method: 'POST', body: form });
    mediaUrl = upload.url;
    type = 'media';
  }

  const tempId = crypto.randomUUID();
  const draft = {
    id: tempId,
    tempId,
    conversationId: activeConversationId,
    senderId: currentUser._id,
    content: mediaUrl || content,
    mediaUrl,
    type,
    status: 'sent',
    createdAt: new Date().toISOString()
  };
  upsertMessage(draft);
  renderMessages();

  if (ws && ws.readyState === WebSocket.OPEN) {
    ws.send(
      JSON.stringify({
        type: 'sendMessage',
        conversationId: activeConversationId,
        content: mediaUrl || content,
        mediaUrl,
        tempId,
        type
      })
    );
  } else {
    alert('Socket not connected yet.');
  }
  messageInput.value = '';
  fileInput.value = '';
  sendTyping(false);
}

async function handleSearch() {
  if (!activeConversationId) return alert('Select a conversation');
  const q = searchInput.value.trim();
  const results = await api(`/conversations/${activeConversationId}/search?q=${encodeURIComponent(q)}`);
  renderMessages(results.map(normalizeMessage));
}

function maybeNotify(message) {
  if (Notification.permission !== 'granted') return;
  if (message.senderId === currentUser._id) return;
  const text = message.type === 'media' ? 'Sent an attachment' : message.content;
  new Notification('New message', { body: text });
}

function initNotifications() {
  if (!('Notification' in window)) return alert('Notifications not supported');
  if (Notification.permission === 'granted') return;
  Notification.requestPermission();
}

registerForm.addEventListener('submit', handleRegister);
loginForm.addEventListener('submit', handleLogin);
conversationForm.addEventListener('submit', handleConversationSubmit);
refreshConversationsBtn.addEventListener('click', () => loadConversations().catch(logError));
renameBtn.addEventListener('click', () => handleRename().catch(logError));
addMembersBtn.addEventListener('click', () => handleAddMembers().catch(logError));
findUserBtn.addEventListener('click', () => handleFindUser().catch(logError));
messageForm.addEventListener('submit', (e) => handleSendMessage(e).catch(logError));
messageInput.addEventListener('input', () => sendTyping(true));
searchBtn.addEventListener('click', () => handleSearch().catch(logError));
enableNotificationsBtn.addEventListener('click', initNotifications);

(async function bootstrap() {
  setStatus(false);
  if (authToken) {
    try {
      const me = await api('/me');
      currentUser = me;
      currentUserEl.textContent = `Logged in as ${me.displayName || me.username} (id: ${me._id})`;
      connectSocket();
      await loadConversations();
    } catch (err) {
      console.warn('Token invalid, clearing');
      localStorage.removeItem('token');
      authToken = null;
    }
  }
})();

