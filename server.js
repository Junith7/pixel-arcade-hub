// Pixel Arcade Hub — Zero-Dependency HTTP + WebSocket Server (Render.com & Termux)
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PORT = process.env.PORT || 3000;
const PUBLIC_DIR = path.join(__dirname, 'public');

const rooms = new Map();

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
    header = Buffer.alloc(2);
    header[0] = 0x81;
    header[1] = len;
  } else if (len < 65536) {
    header = Buffer.alloc(4);
    header[0] = 0x81;
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x81;
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(len), 2);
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
      seats
    });
  }
}

function leaveCurrentRoom(client) {
  const room = client.room;
  if (!room) return;
  room.clients.delete(client.seat);
  client.room = null;

  // Check if any human remains
  const humans = Array.from(room.clients.values()).filter(c => !c.isBot);
  if (humans.length === 0) {
    rooms.delete(room.code);
  } else {
    if (room.hostSeat === client.seat) {
      room.hostSeat = humans.sort((a, b) => a.seat - b.seat)[0].seat;
    }
    sendRoomUpdate(room);
  }
}

function handleClientMessage(client, raw) {
  let msg;
  try { msg = JSON.parse(raw); } catch (_) { return; }

  if (msg.type === 'CREATE') {
    leaveCurrentRoom(client);
    const code = makeRoomCode();
    const game = msg.game === 'snake' ? 'snake' : 'ludo';
    const room = { code, game, hostSeat: 0, started: false, clients: new Map() };
    client.seat = 0;
    client.nick = String(msg.nick || 'PLAYER').slice(0, 12);
    client.isBot = false;
    client.room = room;
    room.clients.set(0, client);
    rooms.set(code, room);
    sendRoomUpdate(room);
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
    if (room.started) { sendJSON(client, { type: 'ERROR', message: 'Match already started!' }); return; }
    if (room.clients.size >= 4) { sendJSON(client, { type: 'ERROR', message: 'Room is full (4/4).' }); return; }

    leaveCurrentRoom(client);
    let seat = 0;
    while (room.clients.has(seat)) seat++;
    client.seat = seat;
    client.nick = String(msg.nick || 'PLAYER').slice(0, 12);
    client.isBot = false;
    client.room = room;
    room.clients.set(seat, client);
    sendRoomUpdate(room);
    return;
  }

  const room = client.room;
  if (!room) return;

  if (msg.type === 'ADD_BOT') {
    if (client.seat !== room.hostSeat || room.started) return;
    if (room.clients.size >= 4) { sendJSON(client, { type: 'ERROR', message: 'Room already has 4 players!' }); return; }
    let seat = 0;
    while (room.clients.has(seat)) seat++;
    room.clients.set(seat, { seat, nick: `BOT-${seat + 1}`, isBot: true, socket: null, room });
    sendRoomUpdate(room);
    return;
  }

  if (msg.type === 'START_GAME') {
    if (client.seat !== room.hostSeat) return;
    if (room.clients.size < 2) { sendJSON(client, { type: 'ERROR', message: 'Need at least 2 players (or add a Bot)!' }); return; }
    room.started = true;
    broadcastRoom(room, { type: 'START_GAME', seats: getRoomSeats(room) });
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
  }
}

const ROUTES = {
  '/': 'index.html',
  '/index.html': 'index.html',
  '/ludo': 'ludo.html',
  '/ludo.html': 'ludo.html',
  '/snake': 'snake.html',
  '/snake.html': 'snake.html'
};

const server = http.createServer((req, res) => {
  const cleanUrl = (req.url || '/').split('?')[0];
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

  socket.on('close', () => leaveCurrentRoom(client));
  socket.on('error', () => leaveCurrentRoom(client));
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`\n♛ Pixel Arcade Hub running on http://localhost:${PORT}`);
});
