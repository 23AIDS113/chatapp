const mongoose = require('mongoose');

const messageSchema = new mongoose.Schema(
  {
    conversationId: { type: mongoose.Schema.Types.ObjectId, ref: 'Conversation', index: true, required: true },
    senderId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', index: true, required: true },
    type: { type: String, enum: ['text', 'media'], default: 'text' },
    content: { type: String, required: true },
    mediaUrl: { type: String },
    status: {
      type: String,
      enum: ['sent', 'delivered', 'read'],
      default: 'sent',
      index: true
    },
    deliveredAt: { type: Date },
    readAt: { type: Date }
  },
  { timestamps: true }
);

module.exports = mongoose.model('Message', messageSchema);

