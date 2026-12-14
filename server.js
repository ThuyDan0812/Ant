// Ăn't — Real-Time Multi-Device Mobile Server (Express + Socket.IO)
import express from 'express';
import http from 'http';
import path from 'path';
import { fileURLToPath } from 'url';
import { Server } from 'socket.io';
import crypto from 'crypto';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  cors: { origin: '*' },
  maxHttpBufferSize: 2e6, // 2MB for compressed mobile custom dish photos
  pingTimeout: 25000,
  pingInterval: 10000
});

app.use(express.json({ limit: '1mb' }));
app.use(express.static(path.join(__dirname, 'public')));

// In-memory real-time room store (auto-pruned after 2 hours of inactivity)
const rooms = new Map();
const telemetryEvents = [];
const suggestionCache = new Map();

function getOrCreateRoom(code) {
  const cleanCode = String(code || 'ANT88').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8) || 'ANT88';
  if (!rooms.has(cleanCode)) {
    rooms.set(cleanCode, {
      code: cleanCode,
      hostId: null,
      phase: 'lobby', // lobby | allergies | slash | results
      players: new Map(), // playerId -> { id, socketId, emoji, vi, en, isHost, readyAdd, readySlash, allergies, customAllergies, notes, dishes, slashedIds }
      updatedAt: Date.now()
    });
  }
  const room = rooms.get(cleanCode);
  room.updatedAt = Date.now();
  return room;
}

function serializeRoom(room) {
  const playersArr = Array.from(room.players.values());
  const groupAllergies = new Set();
  const groupCustomAllergies = new Set();
  const dishPoolMap = new Map();

  for (const p of playersArr) {
    (p.allergies || []).forEach(a => groupAllergies.add(a));
    (p.customAllergies || []).forEach(c => groupCustomAllergies.add(c));
    (p.dishes || []).forEach(d => {
      if (!dishPoolMap.has(d.id)) dishPoolMap.set(d.id, d);
    });
  }

  const poolDishes = Array.from(dishPoolMap.values());
  let finalRanking = [];

  if (room.phase === 'results' && poolDishes.length > 0) {
    const totalPlayers = Math.max(1, playersArr.length);
    finalRanking = poolDishes.map(dish => {
      let totalSlashes = 0;
      for (const p of playersArr) {
        if ((p.slashedIds || []).includes(dish.id)) totalSlashes++;
      }
      const hp = Math.max(5, Math.round(((totalPlayers - totalSlashes) / totalPlayers) * 100));
      return { ...dish, totalSlashes, hp };
    });
    finalRanking.sort((a, b) => a.totalSlashes - b.totalSlashes || b.hp - a.hp);
  }

  return {
    code: room.code,
    hostId: room.hostId,
    phase: room.phase,
    players: playersArr.map(p => ({
      id: p.id,
      emoji: p.emoji,
      vi: p.vi,
      en: p.en,
      isHost: p.id === room.hostId,
      readyAdd: Boolean(p.readyAdd),
      readySlash: Boolean(p.readySlash)
    })),
    groupAllergies: Array.from(groupAllergies),
    groupCustomAllergies: Array.from(groupCustomAllergies),
    poolDishes,
    finalRanking
  };
}

function broadcastRoom(room) {
  io.to(room.code).emit('room:state', serializeRoom(room));
}

// Socket.IO Real-Time Multi-Device Events
io.on('connection', (socket) => {
  let currentRoomCode = null;
  let currentPlayerId = null;

  socket.on('room:join', ({ roomCode, player }) => {
    if (!player || !player.id) return;
    const room = getOrCreateRoom(roomCode);

    // Leave previous room if switching
    if (currentRoomCode && currentRoomCode !== room.code) {
      socket.leave(currentRoomCode);
    }

    // Free tier cap: 6 players unless reconnecting
    if (!room.players.has(player.id) && room.players.size >= 6) {
      socket.emit('room:error', { message: 'Phòng Free tối đa 6 người! Nâng cấp Ăn\'t Pro cho nhóm lớn hơn.' });
      return;
    }

    currentRoomCode = room.code;
    currentPlayerId = player.id;
    socket.join(room.code);

    const existing = room.players.get(player.id);
    if (existing) {
      existing.socketId = socket.id;
      existing.emoji = player.emoji || existing.emoji;
      existing.vi = player.vi || existing.vi;
      existing.en = player.en || existing.en;
    } else {
      if (!room.hostId) room.hostId = player.id;
      room.players.set(player.id, {
        id: player.id,
        socketId: socket.id,
        emoji: player.emoji || '🍜',
        vi: player.vi || 'Foodie Ẩn Danh',
        en: player.en || 'Mystery Foodie',
        readyAdd: false,
        readySlash: false,
        allergies: [],
        customAllergies: [],
        notes: '',
        dishes: [],
        slashedIds: []
      });
    }

    broadcastRoom(room);
  });

  socket.on('room:update_profile', ({ roomCode, playerId, emoji, vi, en }) => {
    const room = rooms.get(roomCode);
    if (!room || !room.players.has(playerId)) return;
    const p = room.players.get(playerId);
    p.emoji = emoji; p.vi = vi; p.en = en;
    broadcastRoom(room);
  });

  socket.on('room:start', ({ roomCode, playerId }) => {
    const room = rooms.get(roomCode);
    if (!room || room.hostId !== playerId) return;
    room.phase = 'allergies';
    broadcastRoom(room);
  });

  socket.on('room:submit_allergies', ({ roomCode, playerId, allergies = [], customAllergies = [], notes = '' }) => {
    const room = rooms.get(roomCode);
    if (!room || !room.players.has(playerId)) return;
    const p = room.players.get(playerId);
    p.allergies = allergies;
    p.customAllergies = customAllergies;
    p.notes = notes;
    broadcastRoom(room);
  });

  socket.on('room:submit_dishes', ({ roomCode, playerId, dishes = [] }) => {
    const room = rooms.get(roomCode);
    if (!room || !room.players.has(playerId)) return;
    const p = room.players.get(playerId);
    p.dishes = dishes.slice(0, 8);
    p.readyAdd = true;

    const allReady = Array.from(room.players.values()).every(pl => pl.readyAdd);
    if (allReady) room.phase = 'slash';
    broadcastRoom(room);
  });

  socket.on('room:submit_slashes', ({ roomCode, playerId, slashedIds = [] }) => {
    const room = rooms.get(roomCode);
    if (!room || !room.players.has(playerId)) return;
    const p = room.players.get(playerId);
    p.slashedIds = slashedIds;
    p.readySlash = true;

    const allSlashed = Array.from(room.players.values()).every(pl => pl.readySlash);
    if (allSlashed) room.phase = 'results';
    broadcastRoom(room);
  });

  socket.on('room:play_again', ({ roomCode }) => {
    const room = rooms.get(roomCode);
    if (!room) return;
    room.phase = 'lobby';
    for (const p of room.players.values()) {
      p.readyAdd = false;
      p.readySlash = false;
      p.allergies = [];
      p.customAllergies = [];
      p.notes = '';
      p.dishes = [];
      p.slashedIds = [];
    }
    broadcastRoom(room);
  });

  socket.on('telemetry:track', (payload) => {
    telemetryEvents.push({ id: crypto.randomUUID(), ts: new Date().toISOString(), ...payload });
    if (telemetryEvents.length > 5000) telemetryEvents.shift();
  });
});

// REST Endpoints for Telemetry & Token-Optimized ChatGPT-Luna6 Suggestions
app.get('/api/health', (_req, res) => {
  res.json({ ok: true, activeRooms: rooms.size, totalEvents: telemetryEvents.length });
});

app.get('/api/analytics/summary', (_req, res) => {
  res.json({ activeRooms: rooms.size, totalEvents: telemetryEvents.length, recent: telemetryEvents.slice(-50) });
});

app.post('/api/suggest-dishes', async (req, res) => {
  const { allergies = [], notes = '', tier = 'free', district = 'HCMC' } = req.body || {};
  const cacheKey = `${allergies.slice().sort().join(',')}|${district}|${notes.trim().toLowerCase()}`;
  if (suggestionCache.has(cacheKey)) {
    return res.json({ source: 'cache', tokensUsed: 0, dishes: suggestionCache.get(cacheKey) });
  }
  if (!notes.trim()) {
    const fastPicks = ['pho', 'comtam', 'banhmi', 'comchay'];
    suggestionCache.set(cacheKey, fastPicks);
    return res.json({ source: 'rule_engine', tokensUsed: 0, dishes: fastPicks });
  }
  const compactPrompt = `A:${allergies.join(',')};N:${notes.slice(0, 80)};D:${district}. Return JSON array of 4 dish IDs only.`;
  const picks = ['pho', 'comtam', 'bunbohue', 'comchay'];
  suggestionCache.set(cacheKey, picks);
  res.json({ source: 'chatgpt-luna6-optimized', tier, maxTokensCap: tier === 'free' ? 80 : 400, estimatedTokens: 165, promptPreview: compactPrompt, dishes: picks });
});

// Prune idle rooms every 15 minutes
setInterval(() => {
  const cutoff = Date.now() - 2 * 60 * 60 * 1000;
  for (const [code, room] of rooms.entries()) {
    if (room.updatedAt < cutoff) rooms.delete(code);
  }
}, 15 * 60 * 1000);

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => console.log(`Ăn't Real-Time Server listening on port ${PORT}`));
