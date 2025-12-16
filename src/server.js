require('dotenv').config();
const http = require('http');
const path = require('path');
const fs = require('fs');
const express = require('express');
const cors = require('cors');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const multer = require('multer');

// Optional fallback if .env is blocked; uses config/local.env
require('dotenv').config({ path: path.join(__dirname, '..', 'config', 'local.env') });
const { connectDB } = require('./db');
const User = require('./models/User');
const Conversation = require('./models/Conversation');
const Message = require('./models/Message');
const { attachWebSocket } = require('./websocket');

const PORT = process.env.PORT || 4000;
const JWT_SECRET = process.env.JWT_SECRET || 'dev-secret';
const UPLOAD_DIR = path.join(__dirname, '..', 'uploads');

if (!fs.existsSync(UPLOAD_DIR)) {
  fs.mkdirSync(UPLOAD_DIR, { recursive: true });
}

const upload = multer({ dest: UPLOAD_DIR });

const app = express();
app.use(cors());
app.use(express.json());
app.use('/uploads', express.static(UPLOAD_DIR));
app.use(express.static(path.join(__dirname, '..', 'public')));

const signToken = (user) =>
  jwt.sign({ sub: user._id, username: user.username }, JWT_SECRET, { expiresIn: '7d' });

function authMiddleware(req, res, next) {
  const header = req.headers.authorization;
  if (!header) return res.status(401).json({ error: 'Missing Authorization header' });
  const [, token] = header.split(' ');
  try {
    const decoded = jwt.verify(token, JWT_SECRET);
    req.userId = decoded.sub;
    next();
  } catch (err) {
    res.status(401).json({ error: 'Invalid token' });
  }
}

app.get('/health', (_req, res) => {
  res.json({ ok: true, uptime: process.uptime() });
});

app.get('/users/search', authMiddleware, async (req, res) => {
  const { term = '' } = req.query;
  const q = term.trim();
  const users = await User.find(
    q ? { username: { $regex: q, $options: 'i' } } : {}
  )
    .limit(20)
    .lean();
  res.json(users.map(({ _id, username, displayName }) => ({ _id, username, displayName })));
});

app.post('/auth/register', async (req, res) => {
  try {
    const { username, displayName, password } = req.body;
    if (!username || !password) return res.status(400).json({ error: 'username and password required' });
    const existing = await User.findOne({ username });
    if (existing) return res.status(400).json({ error: 'username already exists' });
    const passwordHash = await bcrypt.hash(password, 10);
    const user = await User.create({
      username,
      displayName: displayName || username,
      passwordHash
    });
    const token = signToken(user);
    res.json({ user, token });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/auth/login', async (req, res) => {
  try {
    const { username, password } = req.body;
    const user = await User.findOne({ username });
    if (!user) return res.status(401).json({ error: 'invalid credentials' });
    const ok = await bcrypt.compare(password || '', user.passwordHash);
    if (!ok) return res.status(401).json({ error: 'invalid credentials' });
    const token = signToken(user);
    res.json({ user, token });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/me', authMiddleware, async (req, res) => {
  const user = await User.findById(req.userId).lean();
  res.json(user);
});

app.post('/conversations', authMiddleware, async (req, res) => {
  try {
    const { participantIds = [], name, isGroup } = req.body;
    const participants = Array.from(new Set([...participantIds.map(String), String(req.userId)]));
    if (participants.length < 2) {
      return res.status(400).json({ error: 'At least two participants are required' });
    }

    const conversation = await Conversation.create({
      name,
      isGroup: !!isGroup,
      participants,
      admins: [req.userId],
      createdBy: req.userId
    });
    res.json(conversation);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.patch('/conversations/:id', authMiddleware, async (req, res) => {
  try {
    const convo = await Conversation.findById(req.params.id);
    if (!convo) return res.status(404).json({ error: 'Not found' });
    if (!convo.admins.map(String).includes(req.userId)) return res.status(403).json({ error: 'Forbidden' });
    if (req.body.name) convo.name = req.body.name;
    await convo.save();
    res.json(convo);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/conversations/:id/members', authMiddleware, async (req, res) => {
  try {
    const convo = await Conversation.findById(req.params.id);
    if (!convo) return res.status(404).json({ error: 'Not found' });
    if (!convo.admins.map(String).includes(req.userId)) return res.status(403).json({ error: 'Forbidden' });
    const { userIds = [] } = req.body;
    const set = new Set(convo.participants.map(String));
    userIds.forEach((id) => set.add(String(id)));
    convo.participants = Array.from(set);
    await convo.save();
    res.json(convo);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.delete('/conversations/:id/members/:userId', authMiddleware, async (req, res) => {
  try {
    const convo = await Conversation.findById(req.params.id);
    if (!convo) return res.status(404).json({ error: 'Not found' });
    if (!convo.admins.map(String).includes(req.userId)) return res.status(403).json({ error: 'Forbidden' });
    convo.participants = convo.participants.filter((p) => String(p) !== req.params.userId);
    convo.admins = convo.admins.filter((p) => String(p) !== req.params.userId);
    await convo.save();
    res.json(convo);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/conversations/:id/leave', authMiddleware, async (req, res) => {
  const convo = await Conversation.findById(req.params.id);
  if (!convo) return res.status(404).json({ error: 'Not found' });
  convo.participants = convo.participants.filter((p) => String(p) !== req.userId);
  convo.admins = convo.admins.filter((p) => String(p) !== req.userId);
  await convo.save();
  res.json(convo);
});

app.get('/conversations', authMiddleware, async (req, res) => {
  try {
    const conversations = await Conversation.find({ participants: req.userId })
      .sort({ updatedAt: -1 })
      .lean();
    res.json(conversations);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/conversations/:conversationId/messages', authMiddleware, async (req, res) => {
  try {
    const { conversationId } = req.params;
    const { limit = 50, before } = req.query;
    const convo = await Conversation.findById(conversationId);
    if (!convo || !convo.participants.map(String).includes(req.userId)) {
      return res.status(404).json({ error: 'Conversation not found or unauthorized' });
    }
    const query = { conversationId };
    if (before) {
      query.createdAt = { $lt: new Date(before) };
    }
    const messages = await Message.find(query)
      .sort({ createdAt: -1 })
      .limit(Number(limit) || 50)
      .lean();
    res.json(messages.reverse());
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/conversations/:conversationId/search', authMiddleware, async (req, res) => {
  try {
    const { conversationId } = req.params;
    const { q } = req.query;
    const convo = await Conversation.findById(conversationId);
    if (!convo || !convo.participants.map(String).includes(req.userId)) {
      return res.status(404).json({ error: 'Conversation not found or unauthorized' });
    }
    const messages = await Message.find({
      conversationId,
      content: { $regex: q || '', $options: 'i' }
    })
      .sort({ createdAt: -1 })
      .limit(100)
      .lean();
    res.json(messages);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/messages', authMiddleware, async (req, res) => {
  try {
    const { conversationId, content, type = 'text', mediaUrl } = req.body;
    if (!conversationId || !content) {
      return res.status(400).json({ error: 'conversationId and content are required' });
    }
    const conversation = await Conversation.findById(conversationId);
    if (!conversation || !conversation.participants.map(String).includes(String(req.userId))) {
      return res.status(404).json({ error: 'Conversation not found or unauthorized' });
    }
    const message = await Message.create({
      conversationId,
      senderId: req.userId,
      content,
      type,
      mediaUrl
    });
    conversation.lastMessageAt = new Date();
    await conversation.save();
    res.json(message);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/upload', authMiddleware, upload.single('file'), (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'file is required' });
  const url = `/uploads/${req.file.filename}`;
  res.json({ url });
});

app.get('/', (_req, res) => {
  res.sendFile(path.join(__dirname, '..', 'public', 'index.html'));
});

async function start() {
  await connectDB(process.env.MONGODB_URI);
  const server = http.createServer(app);
  attachWebSocket(server, { jwtSecret: JWT_SECRET });
  server.listen(PORT, () => {
    console.log(`API listening on http://localhost:${PORT}`);
  });
}

start().catch((err) => {
  console.error('Failed to start server', err);
  process.exit(1);
});
