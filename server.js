// Pixel Arcade Hub — Zero-Dependency HTTP + WebSocket Server (Render.com & Termux)
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PORT = process.env.PORT || 3000;
const PUBLIC_DIR = path.join(__dirname, 'public');

const rooms = new Map();
const lobbies = new Map();

function makeLobbyCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let code = '';
  for (let i = 0; i < 4; i++) code += chars[Math.floor(Math.random() * chars.length)];
  return (rooms.has(code) || lobbies.has(code)) ? makeLobbyCode() : code;
}

function broadcastLobby(lobby) {
  if (!lobby) return;
  const payload = {
    type: 'LOBBY_STATE',
    code: lobby.code,
    hostNick: lobby.hostNick,
    members: Array.from(lobby.members).filter(m => m.socket && !m.socket.destroyed).map(m => ({
      nick: m.nick,
      isHost: m === lobby.host
    })),
    chat: lobby.chat.slice(-50),
    activeGame: lobby.activeGame || null,
    activeRoomCode: lobby.activeRoomCode || null
  };
  const txt = JSON.stringify(payload);
  for (const m of lobby.members) {
    if (m.socket && !m.socket.destroyed) sendWSFrame(m.socket, txt);
  }
}

function leaveLobby(client) {
  const lobby = client.lobby;
  if (!lobby) return;
  lobby.members.delete(client);
  client.lobby = null;
  const alive = Array.from(lobby.members).filter(m => m.socket && !m.socket.destroyed);
  if (alive.length === 0) {
    lobby.host = null;
    if (lobby.cleanupTimer) clearTimeout(lobby.cleanupTimer);
    lobby.cleanupTimer = setTimeout(() => lobbies.delete(lobby.code), 10 * 60 * 1000);
  } else {
    if (lobby.host === client) {
      lobby.host = alive[0];
      lobby.hostNick = alive[0].nick;
    }
    broadcastLobby(lobby);
  }
}

function makeRoomCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let code = '';
  for (let i = 0; i < 4; i++) code += chars[Math.floor(Math.random() * chars.length)];
  return rooms.has(code) ? makeRoomCode() : code;
}

function sendWSFrame(socket, text) {
  if (!socket || socket.destroyed) return;
  const payload = Buffer.from(text, 'utf8');
  const len = payload.length;
  let header;
  if (len < 126) {
    header = Buffer.alloc(2); header[0] = 0x81; header[1] = len;
  } else if (len < 65536) {
    header = Buffer.alloc(4); header[0] = 0x81; header[1] = 126; header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.alloc(10); header[0] = 0x81; header[1] = 127; header.writeBigUInt64BE(BigInt(len), 2);
  }
  socket.write(Buffer.concat([header, payload]));
}

function sendJSON(client, obj) {
  if (client && client.socket) sendWSFrame(client.socket, JSON.stringify(obj));
}

function broadcastRoom(room, obj) {
  const txt = JSON.stringify(obj);
  for (const c of room.clients.values()) {
    if (!c.isBot && c.socket) sendWSFrame(c.socket, txt);
  }
  if (room.spectators) {
    for (const s of room.spectators) {
      if (s.socket && !s.socket.destroyed) sendWSFrame(s.socket, txt);
    }
  }
}

function getSpectators(room) {
  return Array.from(room.spectators || [])
    .filter(s => s.socket && !s.socket.destroyed)
    .map(s => ({ nick: s.nick }));
}

function broadcastSpectators(room) {
  broadcastRoom(room, { type: 'SPECTATOR_LIST', spectators: getSpectators(room) });
}

function getRoomSeats(room) {
  return Array.from(room.clients.values())
    .sort((a, b) => a.seat - b.seat)
    .map(c => ({ seat: c.seat, nick: c.nick, isBot: !!c.isBot }));
}

function sendRoomUpdate(room) {
  const seats = getRoomSeats(room);
  for (const c of room.clients.values()) {
    if (c.isBot || !c.socket) continue;
    sendJSON(c, {
      type: 'ROOM_UPDATE',
      code: room.code,
      game: room.game,
      hostSeat: room.hostSeat,
      yourSeat: c.seat,
      youHost: c.seat === room.hostSeat,
      teamMode: room.teamMode,
      seats
    });
  }
}

function leaveCurrentRoom(client) {
  const room = client.room;
  if (!room) return;

  if (client.isSpectator && room.spectators) {
    room.spectators.delete(client);
    client.room = null;
    client.isSpectator = false;
    broadcastSpectators(room);
    return;
  }
  room.clients.delete(client.seat);
  client.room = null;
  const humans = Array.from(room.clients.values()).filter(c => !c.isBot);
  if (humans.length === 0) rooms.delete(room.code);
  else {
    if (room.hostSeat === client.seat) room.hostSeat = humans.sort((a, b) => a.seat - b.seat)[0].seat;
    sendRoomUpdate(room);
  }
}

function handleClientMessage(client, raw) {
  let msg;
  try { msg = JSON.parse(raw); } catch (_) { return; }

  // === PERSISTENT PARTY LOBBY HANDLERS ===
  if (msg.type === 'LOBBY_CREATE') {
    leaveLobby(client);
    const nick = String(msg.nick || 'PLAYER').slice(0, 12);
    const code = makeLobbyCode();
    const lobby = {
      code,
      host: client,
      hostNick: nick,
      members: new Set([client]),
      chat: [{ sys: true, text: `${nick} created the lobby!`, ts: Date.now() }],
      activeGame: null,
      activeRoomCode: null,
      cleanupTimer: null
    };
    client.nick = nick;
    client.lobby = lobby;
    lobbies.set(code, lobby);
    broadcastLobby(lobby);
    return;
  }

  if (msg.type === 'LOBBY_JOIN') {
    const code = String(msg.code || '').toUpperCase().trim();
    const lobby = lobbies.get(code);
    if (!lobby) { sendJSON(client, { type: 'ERROR', message: 'Lobby not found: ' + code }); return; }
    leaveLobby(client);
    if (lobby.cleanupTimer) { clearTimeout(lobby.cleanupTimer); lobby.cleanupTimer = null; }
    const nick = String(msg.nick || 'PLAYER').slice(0, 12);
    client.nick = nick;
    client.lobby = lobby;
    lobby.members.add(client);
    if (!lobby.host || lobby.hostNick === nick) {
      lobby.host = client;
      lobby.hostNick = nick;
    }
    if (!msg.silent) {
      lobby.chat.push({ sys: true, text: `${nick} joined the lobby!`, ts: Date.now() });
      if (lobby.chat.length > 60) lobby.chat.shift();
    }
    broadcastLobby(lobby);
    return;
  }

  if (msg.type === 'LOBBY_CHAT') {
    const lobby = client.lobby;
    if (!lobby) return;
    const text = String(msg.text || '').trim().slice(0, 220);
    if (!text) return;
    const entry = { nick: client.nick || 'PLAYER', text, ts: Date.now() };
    lobby.chat.push(entry);
    if (lobby.chat.length > 60) lobby.chat.shift();
    const txt = JSON.stringify({ type: 'LOBBY_CHAT_MSG', msg: entry });
    for (const m of lobby.members) {
      if (m.socket && !m.socket.destroyed) sendWSFrame(m.socket, txt);
    }
    return;
  }

  if (msg.type === 'LOBBY_LAUNCH') {
    const lobby = client.lobby;
    if (!lobby) return;
    const validGames = ['ludo', 'snake', 'bomb', 'bingo', 'tennis', 'carrom', 'memory', 'jenga', 'connect', 'snowball', 'cuppong', 'animalstack', 'pullrope', 'zombie', 'gofish', 'redlight', 'draw'];
    const game = validGames.includes(msg.game) ? msg.game : 'ludo';
    const roomCode = makeRoomCode();
    const maxPlayers = (game === 'redlight' || game === 'draw' || game === 'bingo') ? 10 : ((game === 'bomb' || game === 'memory' || game === 'jenga' || game === 'connect' || game === 'snowball' || game === 'pullrope') ? 2 : 4);
    const newRoom = {
      code: roomCode,
      game,
      maxPlayers,
      hostSeat: 0,
      started: false,
      teamMode: 'solo',
      clients: new Map(),
      bombPlates: {},
      lobbyCode: lobby.code,
      lobbyHostNick: lobby.hostNick
    };
    rooms.set(roomCode, newRoom);
    lobby.activeGame = game;
    lobby.activeRoomCode = roomCode;
    lobby.chat.push({ sys: true, text: `${client.nick} launched ${game.toUpperCase()}!`, ts: Date.now() });
    if (lobby.chat.length > 60) lobby.chat.shift();
    const txt = JSON.stringify({ type: 'LOBBY_GAME_LAUNCH', game, roomCode, lobbyCode: lobby.code, launcherNick: client.nick });
    for (const m of lobby.members) {
      if (m.socket && !m.socket.destroyed) sendWSFrame(m.socket, txt);
    }
    return;
  }

  if (msg.type === 'LOBBY_LEAVE') {
    leaveLobby(client);
    return;
  }

  if (msg.type === 'CREATE') {
    leaveCurrentRoom(client);
    const code = makeRoomCode();
    const game = ['ludo', 'snake', 'bomb', 'bingo', 'tennis', 'carrom', 'memory', 'jenga', 'connect', 'snowball', 'cuppong', 'animalstack', 'pullrope', 'zombie', 'gofish', 'redlight', 'draw'].includes(msg.game) ? msg.game : 'ludo';
    const maxPlayers = (game === 'redlight' || game === 'draw' || game === 'bingo') ? 10 : ((game === 'bomb' || game === 'memory' || game === 'jenga' || game === 'connect' || game === 'snowball' || game === 'pullrope') ? 2 : 4);
    const room = { code, game, maxPlayers, hostSeat: 0, started: false, teamMode: 'solo', clients: new Map(), bombPlates: {} };
    client.seat = 0; client.nick = String(msg.nick || 'PLAYER').slice(0, 12);
    client.isBot = false; client.room = room;
    room.clients.set(0, client);
    rooms.set(code, room);
    sendRoomUpdate(room);
    return;
  }

  if (msg.type === 'LOOKUP') {
    const code = String(msg.code || '').toUpperCase().trim();
    const room = rooms.get(code);
    if (!room) { sendJSON(client, { type: 'ERROR', message: 'Room not found: ' + code }); return; }
    sendJSON(client, { type: 'ROOM_INFO', code: room.code, game: room.game, started: room.started });
    return;
  }

  if (msg.type === 'JOIN') {
    const code = String(msg.code || '').toUpperCase().trim();
    const room = rooms.get(code);
    if (!room) { sendJSON(client, { type: 'ERROR', message: 'Room not found: ' + code }); return; }
    if (msg.game && room.game !== msg.game) {
      sendJSON(client, { type: 'ERROR', message: `Room ${code} is for ${room.game.toUpperCase()}!` });
      return;
    }
    if (msg.spectate) {
      leaveCurrentRoom(client);
      client.seat = -1;
      client.nick = String(msg.nick || 'SPECTATOR').slice(0, 12);
      client.isBot = false;
      client.isSpectator = true;
      client.room = room;
      if (!room.spectators) room.spectators = new Set();
      room.spectators.add(client);
      broadcastSpectators(room);
      if (room.started) {
        sendJSON(client, {
          type: 'SPECTATE_START',
          game: room.game,
          seats: getRoomSeats(room),
          teamMode: room.teamMode,
          rounds: room.rounds || 3,
          boardData: room.boardData || null
        });
      } else {
        sendJSON(client, {
          type: 'ROOM_UPDATE',
          code: room.code,
          game: room.game,
          hostSeat: room.hostSeat,
          yourSeat: -1,
          youHost: false,
          teamMode: room.teamMode,
          seats: getRoomSeats(room)
        });
      }
      return;
    }
    if (room.started) { sendJSON(client, { type: 'ERROR', message: 'Match already started! Use SPECTATE.' }); return; }
    if (room.clients.size >= room.maxPlayers) { sendJSON(client, { type: 'ERROR', message: `Room is full (${room.maxPlayers}/${room.maxPlayers}).` }); return; }

    leaveCurrentRoom(client);
    let seat = 0;
    while (room.clients.has(seat)) seat++;
    client.seat = seat; client.nick = String(msg.nick || 'PLAYER').slice(0, 12);
    client.isBot = false; client.room = room;
    room.clients.set(seat, client);
    if (room.lobbyHostNick && client.nick === room.lobbyHostNick) {
      room.hostSeat = seat;
    }
    sendRoomUpdate(room);
    return;
  }

  const room = client.room;
  if (!room) return;

  // === UNIVERSAL REMATCH HANDLERS ===
  if (msg.type === 'REMATCH_REQUEST') {
    const humans = Array.from(room.clients.values()).filter(c => !c.isBot);
    if (humans.length <= 1) {
      room.rematch = null;
      room.bombPlates = {};
      broadcastRoom(room, { type: 'START_GAME', seats: getRoomSeats(room), teamMode: room.teamMode, rounds: room.rounds || 3, boardData: room.boardData || null, isRematch: true });
      broadcastSpectators(room);
      return;
    }
    room.rematch = {
      requesterSeat: client.seat,
      requesterNick: client.nick || 'PLAYER',
      acceptedSeats: new Set([client.seat])
    };
    sendJSON(client, { type: 'REMATCH_WAITING', count: 1, needed: humans.length });
    humans.forEach(h => {
      if (h.seat !== client.seat && h.socket) {
        sendJSON(h, { type: 'REMATCH_OFFER', requesterNick: client.nick || 'PLAYER', requesterSeat: client.seat, needed: humans.length });
      }
    });
    return;
  }

  if (msg.type === 'REMATCH_RESPONSE') {
    if (!room.rematch) return;
    if (!msg.accept) {
      broadcastRoom(room, { type: 'REMATCH_DECLINED', byNick: client.nick || 'PLAYER' });
      room.rematch = null;
      return;
    }
    room.rematch.acceptedSeats.add(client.seat);
    const humans = Array.from(room.clients.values()).filter(c => !c.isBot);
    broadcastRoom(room, { type: 'REMATCH_PROGRESS', count: room.rematch.acceptedSeats.size, needed: humans.length, byNick: client.nick || 'PLAYER' });
    if (humans.every(h => room.rematch.acceptedSeats.has(h.seat))) {
      room.rematch = null;
      room.bombPlates = {};
      broadcastRoom(room, { type: 'START_GAME', seats: getRoomSeats(room), teamMode: room.teamMode, rounds: room.rounds || 3, boardData: room.boardData || null, isRematch: true });
      broadcastSpectators(room);
    }
    return;
  }

  if (msg.type === 'ADD_BOT') {
    if (client.seat !== room.hostSeat || room.started || room.game === 'bomb') return;
    if (room.clients.size >= room.maxPlayers) { sendJSON(client, { type: 'ERROR', message: 'Room is full!' }); return; }
    let seat = 0;
    while (room.clients.has(seat)) seat++;
    room.clients.set(seat, { seat, nick: `BOT-${seat + 1}`, isBot: true, socket: null, room });
    sendRoomUpdate(room);
    return;
  }

  if (msg.type === 'SET_MODE') {
    if (client.seat !== room.hostSeat) return;
    room.teamMode = msg.teamMode || 'solo';
    sendRoomUpdate(room);
    return;
  }

  if (msg.type === 'START_GAME') {
    if (client.seat !== room.hostSeat) return;
    if (room.clients.size < 2) { sendJSON(client, { type: 'ERROR', message: 'Need at least 2 players!' }); return; }
    room.started = true;
    room.bombPlates = {};
    if (msg.teamMode) room.teamMode = msg.teamMode;
    room.rounds = parseInt(msg.rounds, 10) || 3;
    room.boardData = msg.boardData || null;
    broadcastRoom(room, { type: 'START_GAME', seats: getRoomSeats(room), teamMode: room.teamMode, rounds: parseInt(msg.rounds, 10) || 3, boardData: msg.boardData || null });
    broadcastSpectators(room);
    return;
  }

  if (msg.type === 'PAUSE') {
    broadcastRoom(room, { type: 'PAUSE', seat: client.seat, nick: client.nick });
    return;
  }
  if (msg.type === 'RESUME') {
    broadcastRoom(room, { type: 'RESUME', seat: client.seat, nick: client.nick });
    return;
  }

  if (msg.type === 'ROLL') {
    const val = Math.max(1, Math.min(6, parseInt(msg.value, 10) || 1));
    broadcastRoom(room, { type: 'ROLL', seat: client.seat, value: val });
    return;
  }

  if (msg.type === 'MOVE') {
    const tokenId = Math.max(0, Math.min(3, parseInt(msg.tokenId, 10) || 0));
    broadcastRoom(room, { type: 'MOVE', seat: client.seat, tokenId });
    return;
  }

  // Bomb Chip Frog
  if (msg.type === 'SET_BOMBS' && room.game === 'bomb') {
    const targetSeat = 1 - client.seat;
    const arr = Array.isArray(msg.bombs) ? msg.bombs.slice(0, 3).map(n => parseInt(n, 10)) : [];
    room.bombPlates[targetSeat] = new Set(arr);
    if (room.bombPlates[0] && room.bombPlates[1]) broadcastRoom(room, { type: 'START_EATING' });
    return;
  }

  if (msg.type === 'PICK_CHIP' && room.game === 'bomb') {
    const chipIdx = Math.max(0, Math.min(11, parseInt(msg.chipIdx, 10) || 0));
    const isBomb = (room.bombPlates[client.seat] || new Set()).has(chipIdx);
    broadcastRoom(room, { type: 'CHIP_RESULT', seat: client.seat, chipIdx, isBomb });
    return;
  }

  // Pixel Bingo 25
  if (msg.type === 'CALL_NUM' && room.game === 'bingo') {
    const num = Math.max(1, Math.min(75, parseInt(msg.num, 10) || 1));
    broadcastRoom(room, { type: 'CALL_NUM', seat: client.seat, num });
    return;
  }

  if (msg.type === 'MARK_UPDATE' && room.game === 'bingo') {
    const seat = typeof msg.seat === 'number' ? msg.seat : client.seat;
    broadcastRoom(room, { type: 'MARK_UPDATE', seat, marked: Array.isArray(msg.marked) ? msg.marked.slice(0, 25) : [] });
    return;
  }

  // Tanglish Draw & Guess (8P)
  if (msg.type === 'DRAW_WORD' && room.game === 'draw') {
    broadcastRoom(room, { type: 'DRAW_WORD', word: String(msg.word || 'idli').slice(0, 32) });
    return;
  }
  if (msg.type === 'DRAW_STROKE' && room.game === 'draw') {
    broadcastRoom(room, {
      type: 'DRAW_STROKE',
      x0: Number(msg.x0) || 0, y0: Number(msg.y0) || 0,
      x1: Number(msg.x1) || 0, y1: Number(msg.y1) || 0,
      color: String(msg.color || '#000'), size: Number(msg.size) || 5
    });
    return;
  }
  if (msg.type === 'DRAW_CLEAR' && room.game === 'draw') {
    broadcastRoom(room, { type: 'DRAW_CLEAR' });
    return;
  }
  if (msg.type === 'DRAW_FILL' && room.game === 'draw') {
    broadcastRoom(room, { type: 'DRAW_FILL', x: Number(msg.x) || 0, y: Number(msg.y) || 0, color: String(msg.color || '#000') });
    return;
  }
  if (msg.type === 'DRAW_GUESS' && room.game === 'draw') {
    const s = typeof msg.seat === 'number' ? msg.seat : client.seat;
    broadcastRoom(room, { type: 'DRAW_GUESS', seat: s, guess: String(msg.guess || '').slice(0, 60) });
    return;
  }

  // Red Light Green Light (10P)
  if (msg.type === 'RL_LIGHT' && room.game === 'redlight' && client.seat === room.hostSeat) {
    broadcastRoom(room, { type: 'RL_LIGHT', light: msg.light === 'RED' ? 'RED' : 'GREEN', dur: Number(msg.dur) || 2400 });
    return;
  }
  if (msg.type === 'RL_STATE' && room.game === 'redlight') {
    broadcastRoom(room, { type: 'RL_STATE', seat: client.seat, progress: Number(msg.progress) || 0, alive: !!msg.alive, finished: !!msg.finished, running: !!msg.running });
    return;
  }
  if (msg.type === 'RL_SHOT' && room.game === 'redlight') {
    broadcastRoom(room, { type: 'RL_SHOT', targetSeat: parseInt(msg.targetSeat, 10) || 0 });
    return;
  }

  // Go Fish 52-Card Game
  if (msg.type === 'FISH_ASK' && room.game === 'gofish') {
    broadcastRoom(room, { type: 'FISH_ASK', seat: client.seat, targetSeat: parseInt(msg.targetSeat, 10) || 0, rank: String(msg.rank || 'A') });
    return;
  }

  // Old Zombie 33-Card Game
  if (msg.type === 'ZOMBIE_PICK' && room.game === 'zombie') {
    broadcastRoom(room, { type: 'ZOMBIE_PICK', seat: client.seat, cardIdx: parseInt(msg.cardIdx, 10) || 0 });
    return;
  }

  // Pixel Pull the Rope
  if (msg.type === 'ROPE_PULL' && room.game === 'pullrope') {
    broadcastRoom(room, { type: 'ROPE_PULL', seat: client.seat });
    return;
  }

  // Pixel Animal Stack
  if (msg.type === 'ANIMAL_DROP' && room.game === 'animalstack') {
    broadcastRoom(room, { type: 'ANIMAL_DROP', seat: client.seat, x: Number(msg.x)||0, angle: Number(msg.angle)||0, animalIdx: parseInt(msg.animalIdx, 10)||0 });
    return;
  }
  if (msg.type === 'ANIMAL_NEXT' && room.game === 'animalstack' && client.seat === room.hostSeat) {
    broadcastRoom(room, { type: 'ANIMAL_NEXT', nextTurn: parseInt(msg.nextTurn, 10)||0, nextAnimal: parseInt(msg.nextAnimal, 10)||0 });
    return;
  }
  if (msg.type === 'ANIMAL_OUT' && room.game === 'animalstack' && client.seat === room.hostSeat) {
    broadcastRoom(room, { type: 'ANIMAL_OUT', loserIdx: parseInt(msg.loserIdx, 10)||0 });
    return;
  }

  // Pixel Cup Pong 3D
  if (msg.type === 'CUP_THROW' && room.game === 'cuppong') {
    broadcastRoom(room, { type: 'CUP_THROW', seat: client.seat, vx: Number(msg.vx)||0, vy: Number(msg.vy)||0, vz: Number(msg.vz)||0 });
    return;
  }

  // Snowball Clash 2D
  if (msg.type === 'SNOW_THROW' && room.game === 'snowball') {
    broadcastRoom(room, { type: 'SNOW_THROW', seat: client.seat, vx: Number(msg.vx)||0, vy: Number(msg.vy)||0 });
    return;
  }

  // Cute Tile Connect
  if (msg.type === 'CONNECT_PAIR' && room.game === 'connect') {
    broadcastRoom(room, { type: 'CONNECT_PAIR', seat: client.seat, r1: msg.r1, c1: msg.c1, r2: msg.r2, c2: msg.c2, path: msg.path });
    return;
  }

  // Pixel Jenga 3D
  if (msg.type === 'JENGA_PULL' && room.game === 'jenga') {
    broadcastRoom(room, { type: 'JENGA_PULL', seat: client.seat, blockId: parseInt(msg.blockId, 10) || 0, collapse: !!msg.collapse });
    return;
  }

  // Neon Memory 30
  if (msg.type === 'MEM_FLIP' && room.game === 'memory') {
    const idx = Math.max(0, Math.min(29, parseInt(msg.idx, 10) || 0));
    broadcastRoom(room, { type: 'MEM_FLIP', seat: client.seat, idx });
    return;
  }

  // Pixel Carrom
  if (msg.type === 'CARROM_SHOT' && room.game === 'carrom') {
    broadcastRoom(room, { type: 'CARROM_SHOT', seat: client.seat, sx: Number(msg.sx)||220, sy: Number(msg.sy)||220, vx: Number(msg.vx)||0, vy: Number(msg.vy)||0 });
    return;
  }

  // Table Tennis 3D
  if (msg.type === 'TT_PADDLE' && room.game === 'tennis') {
    broadcastRoom(room, { type: 'TT_PADDLE', seat: client.seat, x: Number(msg.x) || 0 });
    return;
  }
  if (msg.type === 'TT_STATE' && room.game === 'tennis' && client.seat === room.hostSeat) {
    broadcastRoom(room, { type: 'TT_STATE', ball: msg.ball, scoreA: msg.scoreA, scoreB: msg.scoreB });
    return;
  }

  if (msg.type === 'BINGO_WIN' && room.game === 'bingo') {
    broadcastRoom(room, { type: 'BINGO_WIN', winnerName: String(msg.winnerName || 'PLAYER') });
  }
}

const ROUTES = {
  '/': 'index.html',
  '/index.html': 'index.html',
  '/ludo': 'ludo.html',
  '/ludo.html': 'ludo.html',
  '/snake': 'snake.html',
  '/snake.html': 'snake.html',
  '/bomb': 'bomb.html',
  '/bomb.html': 'bomb.html',
  '/bingo': 'bingo.html',
  '/bingo.html': 'bingo.html',
  '/tennis': 'tennis.html',
  '/tennis.html': 'tennis.html',
  '/carrom': 'carrom.html',
  '/carrom.html': 'carrom.html',
  '/memory': 'memory.html',
  '/memory.html': 'memory.html',
  '/jenga': 'jenga.html',
  '/jenga.html': 'jenga.html',
  '/connect': 'connect.html',
  '/connect.html': 'connect.html',
  '/snowball': 'snowball.html',
  '/snowball.html': 'snowball.html',
  '/cuppong': 'cuppong.html',
  '/cuppong.html': 'cuppong.html',
  '/animalstack': 'animalstack.html',
  '/animalstack.html': 'animalstack.html',
  '/pullrope': 'pullrope.html',
  '/pullrope.html': 'pullrope.html',
  '/zombie': 'zombie.html',
  '/zombie.html': 'zombie.html',
  '/gofish': 'gofish.html',
  '/gofish.html': 'gofish.html',
  '/redlight': 'redlight.html',
  '/redlight.html': 'redlight.html',
  '/draw': 'draw.html',
  '/draw.html': 'draw.html'
};

const server = http.createServer((req, res) => {
  const cleanUrl = (req.url || '/').split('?')[0];
  if (cleanUrl === '/manifest.json' || cleanUrl === '/sw.js' || cleanUrl === '/icon-192.png' || cleanUrl === '/icon-512.png') {
    const assetPath = path.join(PUBLIC_DIR, cleanUrl.slice(1));
    const ctype = cleanUrl.endsWith('.json') ? 'application/manifest+json' : (cleanUrl.endsWith('.js') ? 'application/javascript' : 'image/png');
    fs.readFile(assetPath, (err, data) => {
      if (err) { res.writeHead(404); res.end('Not found'); return; }
      res.writeHead(200, { 'Content-Type': ctype });
      res.end(data);
    });
    return;
  }
  if (cleanUrl.startsWith('/models/') && cleanUrl.endsWith('.glb') && !cleanUrl.includes('..')) {
    const modelPath = path.join(PUBLIC_DIR, cleanUrl.slice(1));
    fs.readFile(modelPath, (err, data) => {
      if (err) { res.writeHead(404); res.end('Model not found'); return; }
      res.writeHead(200, { 'Content-Type': 'model/gltf-binary', 'Cache-Control': 'public, max-age=86400' });
      res.end(data);
    });
    return;
  }
  const file = ROUTES[cleanUrl];
  if (!file) { res.writeHead(404); res.end('Not found'); return; }
  fs.readFile(path.join(PUBLIC_DIR, file), (err, data) => {
    if (err) { res.writeHead(500); res.end('Error loading ' + file); return; }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(data);
  });
});

server.on('upgrade', (req, socket) => {
  const key = req.headers['sec-websocket-key'];
  if (!key) { socket.destroy(); return; }
  const accept = crypto.createHash('sha1').update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
  socket.write(
    'HTTP/1.1 101 Switching Protocols\r\n' +
    'Upgrade: websocket\r\n' +
    'Connection: Upgrade\r\n' +
    `Sec-WebSocket-Accept: ${accept}\r\n\r\n`
  );

  const client = { socket, seat: -1, nick: 'PLAYER', isBot: false, room: null };
  let buf = Buffer.alloc(0);

  socket.on('data', (chunk) => {
    buf = Buffer.concat([buf, chunk]);
    while (buf.length >= 2) {
      const opcode = buf[0] & 0x0f;
      const masked = (buf[1] & 0x80) !== 0;
      let len = buf[1] & 0x7f;
      let offset = 2;
      if (len === 126) { if (buf.length < 4) return; len = buf.readUInt16BE(2); offset = 4; }
      else if (len === 127) { if (buf.length < 10) return; len = Number(buf.readBigUInt64BE(2)); offset = 10; }
      const total = offset + (masked ? 4 : 0) + len;
      if (buf.length < total) return;

      let payload = buf.subarray(offset + (masked ? 4 : 0), total);
      if (masked) {
        const mk = buf.subarray(offset, offset + 4);
        const out = Buffer.alloc(len);
        for (let i = 0; i < len; i++) out[i] = payload[i] ^ mk[i % 4];
        payload = out;
      }
      buf = buf.subarray(total);

      if (opcode === 0x8) { socket.end(); return; }
      if (opcode === 0x9) { socket.write(Buffer.from([0x8a, 0])); }
      else if (opcode === 0x1) handleClientMessage(client, payload.toString('utf8'));
    }
  });

  socket.on('close', () => { leaveCurrentRoom(client); leaveLobby(client); });
  socket.on('error', () => leaveCurrentRoom(client));
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`\n♛ Pixel Arcade Hub running on http://localhost:${PORT}`);
});
