import jwt from 'jsonwebtoken';
import User from '../models/User.js';
import PeerInterview from '../models/PeerInterview.js';

const parseCookieToken = (cookieHeader = '') => {
  const cookies = cookieHeader.split(';');
  for (const cookie of cookies) {
    const [name, ...rest] = cookie.trim().split('=');
    if (name === 'token') {
      return decodeURIComponent(rest.join('='));
    }
  }
  return null;
};

export default (io) => {
  // Authenticate every socket connection via JWT (auth token, Bearer header, or cookie)
  io.use(async (socket, next) => {
    try {
      let token = socket.handshake.auth?.token;

      if (!token && socket.handshake.headers?.authorization?.startsWith('Bearer ')) {
        token = socket.handshake.headers.authorization.split(' ')[1];
      }

      if (!token && socket.handshake.headers?.cookie) {
        token = parseCookieToken(socket.handshake.headers.cookie);
      }

      if (!token) {
        return next(new Error('Authentication error: No token provided'));
      }

      const secret = process.env.JWT_SECRET;
      if (!secret) {
        return next(new Error('Authentication error: Server configuration error'));
      }
      const decoded = jwt.verify(token, secret);

      const user = await User.findById(decoded.id).select('_id name');
      if (!user) {
        return next(new Error('Authentication error: User not found'));
      }

      socket.user = user;
      socket.userId = user._id.toString();
      socket.userName = user.name;
      next();
    } catch (err) {
      next(new Error('Authentication error: Invalid token'));
    }
  });

  io.on('connection', (socket) => {
    console.log(`🔌 New authenticated client connected: ${socket.id} (${socket.userId})`);

    // Join room (verified against PeerInterview participants)
    socket.on('join-room', async ({ roomId }) => {
      try {
        if (!roomId) {
          return socket.emit('room-error', { message: 'Room ID is required' });
        }

        const interview = await PeerInterview.findOne({ roomId });
        if (!interview) {
          return socket.emit('room-error', { message: 'Interview session not found' });
        }

        const isParticipant =
          interview.interviewer?.toString() === socket.userId ||
          interview.candidate?.toString() === socket.userId;

        if (!isParticipant) {
          return socket.emit('room-error', { message: 'Not authorized to join this room' });
        }

        socket.join(roomId);
        socket.roomId = roomId;

        console.log(`👤 User ${socket.userName} (${socket.userId}) joined room: ${roomId}`);

        // Notify others in room
        socket.to(roomId).emit('user-joined', {
          userId: socket.userId,
          userName: socket.userName,
          socketId: socket.id,
        });
      } catch (err) {
        socket.emit('room-error', { message: 'Failed to join room' });
      }
    });

    // Chat Message
    socket.on('send-message', ({ roomId, message }) => {
      if (!socket.roomId || socket.roomId !== roomId) return;
      // message structure: { text, senderId, senderName, timestamp }
      io.to(roomId).emit('receive-message', message);
    });

    // Typing Indicators
    socket.on('typing', ({ roomId }) => {
      if (!socket.roomId || socket.roomId !== roomId) return;
      socket.to(roomId).emit('user-typing', {
        userId: socket.userId,
        userName: socket.userName,
        isTyping: true,
      });
    });

    socket.on('stop-typing', ({ roomId }) => {
      if (!socket.roomId || socket.roomId !== roomId) return;
      socket.to(roomId).emit('user-typing', {
        userId: socket.userId,
        isTyping: false,
      });
    });

    // Interview Timer Sync
    socket.on('timer-action', ({ roomId, action, time }) => {
      if (!socket.roomId || socket.roomId !== roomId) return;
      // action: 'start' | 'pause' | 'reset'
      socket.to(roomId).emit('timer-sync', { action, time });
    });

    // Collaborative Code/Notes Sync
    socket.on('code-change', ({ roomId, code }) => {
      if (!socket.roomId || socket.roomId !== roomId) return;
      socket.to(roomId).emit('code-sync', code);
    });

    socket.on('notes-change', ({ roomId, notes }) => {
      if (!socket.roomId || socket.roomId !== roomId) return;
      socket.to(roomId).emit('notes-sync', notes);
    });

    // Disconnect
    socket.on('disconnect', () => {
      console.log(`🔌 Client disconnected: ${socket.id}`);
      if (socket.roomId) {
        socket.to(socket.roomId).emit('user-left', {
          userId: socket.userId,
          userName: socket.userName,
        });
      }
    });
  });
};
