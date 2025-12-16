const WebSocket = require('ws');
const jwt = require('jsonwebtoken');
const Conversation = require('./models/Conversation');
const Message = require('./models/Message');
const User = require('./models/User');

const PING_INTERVAL_MS = 25000;

function attachWebSocket(server, { jwtSecret }) {
  const wss = new WebSocket.Server({ server });
  const clientsByUser = new Map(); // userId -> socket
  const socketMeta = new WeakMap(); // socket -> { userId }

  function send(socket, payload) {
    if (socket.readyState === WebSocket.OPEN) {
      socket.send(JSON.stringify(payload));
    }
  }

  function broadcast(payload) {
    for (const socket of wss.clients) {
      send(socket, payload);
    }
  }

  async function markUserOnline(userId) {
    const now = new Date();
    await User.findByIdAndUpdate(userId, { status: 'online', lastSeenAt: now });
    broadcast({ type: 'presence', userId, status: 'online', lastSeenAt: now });
  }

  async function markUserOffline(userId) {
    const now = new Date();
    await User.findByIdAndUpdate(userId, { status: 'offline', lastSeenAt: now });
    broadcast({ type: 'presence', userId, status: 'offline', lastSeenAt: now });
  }

  async function deliverPendingMessages(userId, socket) {
    const conversations = await Conversation.find({ participants: userId }).select('_id participants');
    const conversationIds = conversations.map((c) => c._id);
    if (conversationIds.length === 0) return;

    const pending = await Message.find({
      conversationId: { $in: conversationIds },
      senderId: { $ne: userId },
      status: { $in: ['sent'] }
    }).sort({ createdAt: 1 });

    if (!pending.length) return;

    const now = new Date();
    for (const msg of pending) {
      send(socket, { type: 'newMessage', message: serializeMessage(msg) });
      msg.status = 'delivered';
      msg.deliveredAt = now;
      await msg.save();
      notifySenderStatus(msg.senderId, msg._id, 'delivered', now);
    }
  }

  function notifySenderStatus(senderId, messageId, status, at) {
    const senderSocket = clientsByUser.get(String(senderId));
    if (senderSocket) {
      send(senderSocket, { type: 'messageStatus', messageId, status, at });
    }
  }

  async function handleSendMessage(socket, payload, userId) {
    const { conversationId, content, tempId, type = 'text', mediaUrl } = payload;
    if (!conversationId || !content) {
      send(socket, { type: 'error', message: 'conversationId and content are required' });
      return;
    }

    const conversation = await Conversation.findById(conversationId);
    if (!conversation || !conversation.participants.map(String).includes(userId)) {
      send(socket, { type: 'error', message: 'Conversation not found or unauthorized' });
      return;
    }

    const message = await Message.create({
      conversationId,
      senderId: userId,
      content,
      type,
      mediaUrl,
      status: 'sent'
    });

    conversation.lastMessageAt = new Date();
    await conversation.save();

    send(socket, {
      type: 'messageSent',
      tempId,
      message: serializeMessage(message)
    });

    for (const participantId of conversation.participants.map(String)) {
      if (participantId === userId) continue;
      const recipientSocket = clientsByUser.get(participantId);
      if (recipientSocket) {
        send(recipientSocket, { type: 'newMessage', message: serializeMessage(message) });
        const now = new Date();
        await Message.findByIdAndUpdate(message._id, { status: 'delivered', deliveredAt: now });
        notifySenderStatus(userId, message._id, 'delivered', now);
      }
    }
  }

  async function handleMarkRead(payload, userId) {
    const { messageId } = payload;
    if (!messageId) return;
    const message = await Message.findById(messageId);
    if (!message) return;

    const conversation = await Conversation.findById(message.conversationId);
    if (!conversation || !conversation.participants.map(String).includes(userId)) return;

    if (message.status !== 'read') {
      const now = new Date();
      message.status = 'read';
      message.readAt = now;
      await message.save();
      notifySenderStatus(message.senderId, message._id, 'read', now);
    }
  }

  wss.on('connection', (socket) => {
    socket.isAlive = true;
    socket.on('pong', () => {
      socket.isAlive = true;
    });

    socket.on('message', async (raw) => {
      let payload;
      try {
        payload = JSON.parse(raw);
      } catch (err) {
        send(socket, { type: 'error', message: 'Invalid JSON' });
        return;
      }

      const meta = socketMeta.get(socket);
      if (payload.type === 'auth') {
        const token = payload.token;
        if (!token) {
          send(socket, { type: 'error', message: 'token is required for auth' });
          return;
        }
        try {
          const decoded = jwt.verify(token, jwtSecret);
          const userId = String(decoded.sub);
          socketMeta.set(socket, { userId });
          clientsByUser.set(String(userId), socket);
          await markUserOnline(userId);
          send(socket, { type: 'authConfirmed', userId });
          await deliverPendingMessages(String(userId), socket);
        } catch (err) {
          send(socket, { type: 'error', message: 'Invalid token' });
        }
        return;
      }

      if (!meta || !meta.userId) {
        send(socket, { type: 'error', message: 'Authenticate first' });
        return;
      }

      const userId = String(meta.userId);
      if (payload.type === 'sendMessage') {
        await handleSendMessage(socket, payload, userId);
      } else if (payload.type === 'markRead') {
        await handleMarkRead(payload, userId);
      } else if (payload.type === 'typing') {
        const { conversationId, isTyping } = payload;
        if (conversationId != null) {
          const conversation = await Conversation.findById(conversationId);
          if (conversation && conversation.participants.map(String).includes(userId)) {
            for (const participantId of conversation.participants.map(String)) {
              if (participantId === userId) continue;
              const peer = clientsByUser.get(participantId);
              if (peer) {
                send(peer, { type: 'typing', conversationId, from: userId, isTyping: !!isTyping });
              }
            }
          }
        }
      } else {
        send(socket, { type: 'error', message: 'Unknown event type' });
      }
    });

    socket.on('close', () => {
      const meta = socketMeta.get(socket);
      if (meta && meta.userId && clientsByUser.get(String(meta.userId)) === socket) {
        clientsByUser.delete(String(meta.userId));
        markUserOffline(String(meta.userId));
      }
    });
  });

  const interval = setInterval(() => {
    for (const socket of wss.clients) {
      if (socket.isAlive === false) {
        socket.terminate();
        continue;
      }
      socket.isAlive = false;
      socket.ping();
    }
  }, PING_INTERVAL_MS);

  wss.on('close', () => clearInterval(interval));
}

function serializeMessage(msg) {
  return {
    id: String(msg._id),
    conversationId: String(msg.conversationId),
    senderId: String(msg.senderId),
    content: msg.content,
    type: msg.type,
    mediaUrl: msg.mediaUrl,
    status: msg.status,
    createdAt: msg.createdAt,
    deliveredAt: msg.deliveredAt,
    readAt: msg.readAt
  };
}

module.exports = { attachWebSocket };

