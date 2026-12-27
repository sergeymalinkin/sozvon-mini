'use strict';

const http = require('node:http');
const path = require('node:path');
const crypto = require('node:crypto');
const express = require('express');
const { WebSocketServer, WebSocket } = require('ws');

const PORT = Number(process.env.PORT || 8080);
const MAX_PEERS_PER_ROOM = 4;
const ROOM_ID_RE = /^[a-z0-9]{4}-[a-z0-9]{4}$/;
const MAX_NAME_LEN = 40;
const MAX_CHAT_LEN = 500;
const HEARTBEAT_MS = 25000;

const app = express();
app.disable('x-powered-by');
app.use(express.json({ limit: '16kb' }));

// Security headers suitable for WebRTC apps served over HTTPS
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(self), microphone=(self), display-capture=(self)');
  next();
});

const publicDir = path.join(__dirname, 'public');
app.use(express.static(publicDir, { maxAge: '1h', etag: true }));

/** @type {Map<string, Map<string, { id: string, name: string, ws: WebSocket, state: { mic: boolean, cam: boolean, screen: boolean }, isAlive: boolean }>>} */
const rooms = new Map();

function generateRoomId() {
  const alphabet = 'abcdefghjkmnpqrstuvwxyz23456789';
  const bytes = crypto.randomBytes(8);
  let out = '';
  for (let i = 0; i < 8; i += 1) {
    if (i === 4) out += '-';
    out += alphabet[bytes[i] % alphabet.length];
  }
  return out;
}

function normalizeRoomId(raw) {
  if (typeof raw !== 'string') return '';
  return raw.trim().toLowerCase();
}

function sanitizeText(raw, maxLen) {
  if (typeof raw !== 'string') return '';
  return raw.replace(/\s+/g, ' ').trim().slice(0, maxLen);
}

function getIceServers() {
  const servers = [
    {
      urls: [
        'stun:stun.l.google.com:19302',
        'stun:stun1.l.google.com:19302',
      ],
    },
  ];

  const turnUrl = process.env.TURN_URL;
  if (turnUrl) {
    const turn = { urls: turnUrl.split(',').map((s) => s.trim()).filter(Boolean) };
    if (process.env.TURN_USER) turn.username = process.env.TURN_USER;
    if (process.env.TURN_CRED) turn.credential = process.env.TURN_CRED;
    servers.push(turn);
  }

  return servers;
}

function sendJson(ws, payload) {
  if (ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(payload));
  }
}

function broadcast(room, payload, exceptPeerId = null) {
  const message = JSON.stringify(payload);
  for (const peer of room.values()) {
    if (peer.id !== exceptPeerId && peer.ws.readyState === WebSocket.OPEN) {
      peer.ws.send(message);
    }
  }
}

function totalPeersCount() {
  let total = 0;
  for (const room of rooms.values()) total += room.size;
  return total;
}

app.get('/api/health', (_req, res) => {
  res.json({ ok: true, rooms: rooms.size, peers: totalPeersCount() });
});

app.get('/api/config', (_req, res) => {
  res.json({
    maxPeers: MAX_PEERS_PER_ROOM,
    iceServers: getIceServers(),
  });
});

app.post('/api/rooms', (_req, res) => {
  let id = generateRoomId();
  while (rooms.has(id)) {
    id = generateRoomId();
  }
  res.status(201).json({ id, url: `/r/${id}`, maxPeers: MAX_PEERS_PER_ROOM });
});

app.get('/api/rooms/:id', (req, res) => {
  const id = normalizeRoomId(req.params.id);
  if (!ROOM_ID_RE.test(id)) {
    res.status(400).json({ error: 'Некорректный код комнаты' });
    return;
  }
  const room = rooms.get(id);
  const count = room ? room.size : 0;
  res.json({ id, exists: count > 0, count, maxPeers: MAX_PEERS_PER_ROOM });
});

// SPA routes
app.get('/r/:id', (_req, res) => {
  res.sendFile(path.join(publicDir, 'index.html'));
});

app.get('/{*splat}', (req, res, next) => {
  if (req.path.startsWith('/api/') || req.path === '/ws') {
    next();
    return;
  }
  res.sendFile(path.join(publicDir, 'index.html'));
});

const server = http.createServer(app);
const wss = new WebSocketServer({ server, path: '/ws', maxPayload: 64 * 1024 });

function leaveCurrentRoom(wsState) {
  if (!wsState.roomId || !wsState.peerId) return;
  const room = rooms.get(wsState.roomId);
  if (room) {
    room.delete(wsState.peerId);
    broadcast(room, { type: 'peer-left', peerId: wsState.peerId });
    if (room.size === 0) {
      rooms.delete(wsState.roomId);
    }
  }
  wsState.roomId = null;
  wsState.peerId = null;
}

wss.on('connection', (ws) => {
  const wsState = { roomId: null, peerId: null, isAlive: true };

  ws.on('pong', () => {
    wsState.isAlive = true;
  });

  ws.on('message', (raw) => {
    let msg;
    try {
      msg = JSON.parse(String(raw));
    } catch {
      sendJson(ws, { type: 'error', code: 'bad_json', message: 'Некорректное сообщение' });
      return;
    }

    if (!msg || typeof msg.type !== 'string') return;

    if (msg.type === 'join') {
      const roomId = normalizeRoomId(msg.roomId);
      if (!ROOM_ID_RE.test(roomId)) {
        sendJson(ws, { type: 'error', code: 'invalid_room', message: 'Некорректный код комнаты' });
        return;
      }

      if (wsState.roomId) {
        leaveCurrentRoom(wsState);
      }

      let room = rooms.get(roomId);
      if (!room) {
        room = new Map();
        rooms.set(roomId, room);
      }

      if (room.size >= MAX_PEERS_PER_ROOM) {
        sendJson(ws, {
          type: 'error',
          code: 'room_full',
          message: `В комнате уже максимум участников (${MAX_PEERS_PER_ROOM}). Создайте новую ссылку.`,
        });
        return;
      }

      const peerId = crypto.randomBytes(6).toString('hex');
      const name = sanitizeText(msg.name, MAX_NAME_LEN) || 'Гость';
      const state = {
        mic: Boolean(msg.state?.mic),
        cam: Boolean(msg.state?.cam),
        screen: false,
        recording: false,
      };

      const existingPeers = Array.from(room.values()).map((p) => ({
        id: p.id,
        name: p.name,
        state: p.state,
      }));

      room.set(peerId, { id: peerId, name, ws, state, isAlive: true });
      wsState.roomId = roomId;
      wsState.peerId = peerId;

      sendJson(ws, {
        type: 'joined',
        roomId,
        peerId,
        name,
        peers: existingPeers,
        maxPeers: MAX_PEERS_PER_ROOM,
      });

      broadcast(
        room,
        {
          type: 'peer-joined',
          peer: { id: peerId, name, state },
        },
        peerId
      );
      return;
    }

    if (!wsState.roomId || !wsState.peerId) return;
    const room = rooms.get(wsState.roomId);
    if (!room) return;
    const self = room.get(wsState.peerId);
    if (!self) return;

    if (msg.type === 'signal') {
      const targetId = typeof msg.targetId === 'string' ? msg.targetId : '';
      const target = room.get(targetId);
      if (!target) return;
      sendJson(target.ws, {
        type: 'signal',
        fromId: wsState.peerId,
        data: msg.data,
      });
      return;
    }

    if (msg.type === 'state') {
      self.state = {
        mic: Boolean(msg.state?.mic),
        cam: Boolean(msg.state?.cam),
        screen: Boolean(msg.state?.screen),
        recording: Boolean(msg.state?.recording),
      };
      broadcast(
        room,
        {
          type: 'peer-state',
          peerId: wsState.peerId,
          state: self.state,
        },
        wsState.peerId
      );
      return;
    }

    if (msg.type === 'chat') {
      const text = sanitizeText(msg.text, MAX_CHAT_LEN);
      if (!text) return;
      broadcast(room, {
        type: 'chat',
        id: crypto.randomBytes(4).toString('hex'),
        peerId: wsState.peerId,
        name: self.name,
        text,
        ts: Date.now(),
      });
      return;
    }

    if (msg.type === 'leave') {
      leaveCurrentRoom(wsState);
    }
  });

  ws.on('close', () => {
    leaveCurrentRoom(wsState);
  });

  ws.on('error', () => {
    leaveCurrentRoom(wsState);
  });

  ws._sozvonState = wsState;
});

const heartbeat = setInterval(() => {
  for (const ws of wss.clients) {
    const st = ws._sozvonState;
    if (!st) continue;
    if (!st.isAlive) {
      leaveCurrentRoom(st);
      ws.terminate();
      continue;
    }
    st.isAlive = false;
    ws.ping();
  }
}, HEARTBEAT_MS);

wss.on('close', () => clearInterval(heartbeat));

server.listen(PORT, '0.0.0.0', () => {
  console.log(`sozvon-mini listening on http://localhost:${PORT}`);
});
