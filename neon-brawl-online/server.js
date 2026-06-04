const express = require('express');
const http = require('http');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const { Server } = require('socket.io');

const PORT = process.env.PORT || 3000;
const SECRET = process.env.SESSION_SECRET || 'change-this-secret-before-production-neon-brawl';
const DB_FILE = path.join(__dirname, 'db', 'users.json');

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  cors: { origin: '*' },
  pingInterval: 10000,
  pingTimeout: 20000
});

app.use(express.json({ limit: '1mb' }));
app.use(express.static(path.join(__dirname, 'public')));

const ensureDb = () => {
  if (!fs.existsSync(path.dirname(DB_FILE))) fs.mkdirSync(path.dirname(DB_FILE), { recursive: true });
  if (!fs.existsSync(DB_FILE)) fs.writeFileSync(DB_FILE, JSON.stringify({ users: [] }, null, 2));
};

const readDb = () => {
  ensureDb();
  try { return JSON.parse(fs.readFileSync(DB_FILE, 'utf8')); }
  catch { return { users: [] }; }
};

let db = readDb();
let saveTimer = null;
const saveDb = () => {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    fs.writeFileSync(DB_FILE, JSON.stringify(db, null, 2));
  }, 150);
};

const normName = (name) => String(name || '').trim().toLowerCase();
const publicUser = (u) => ({
  id: u.id,
  username: u.username,
  createdAt: u.createdAt,
  friends: u.friends || [],
  friendRequests: u.friendRequests || [],
  stats: u.stats || defaultStats(),
});

const defaultStats = () => ({
  level: 1,
  xp: 0,
  gold: 0,
  kills: 0,
  wins: 0,
  bossKills: 0,
  inventory: { potions: 3, shards: 0 },
  gear: { weapon: 'Espada oxidada', armor: 'Campera de aprendiz' },
  unlockedSkills: ['slash', 'auraBolt'],
  unlockedItems: ['potion']
});

function hashPassword(password, salt = crypto.randomBytes(16).toString('hex')) {
  const hash = crypto.scryptSync(String(password), salt, 64).toString('hex');
  return { salt, hash };
}

function verifyPassword(password, salt, hash) {
  try {
    const h = crypto.scryptSync(String(password), salt, 64);
    const b = Buffer.from(hash, 'hex');
    return b.length === h.length && crypto.timingSafeEqual(b, h);
  } catch { return false; }
}

function signToken(userId) {
  const exp = Date.now() + 1000 * 60 * 60 * 24 * 14;
  const payload = `${userId}.${exp}`;
  const sig = crypto.createHmac('sha256', SECRET).update(payload).digest('base64url');
  return Buffer.from(`${payload}.${sig}`).toString('base64url');
}

function readToken(token) {
  try {
    const raw = Buffer.from(String(token || ''), 'base64url').toString('utf8');
    const [userId, exp, sig] = raw.split('.');
    if (!userId || !exp || !sig) return null;
    if (Number(exp) < Date.now()) return null;
    const payload = `${userId}.${exp}`;
    const expected = crypto.createHmac('sha256', SECRET).update(payload).digest('base64url');
    if (sig !== expected) return null;
    const user = db.users.find(u => u.id === userId);
    return user || null;
  } catch { return null; }
}

function authReq(req, res, next) {
  const token = (req.headers.authorization || '').replace(/^Bearer\s+/i, '');
  const user = readToken(token);
  if (!user) return res.status(401).json({ error: 'No autorizado. Volvé a iniciar sesión.' });
  req.user = user;
  next();
}

function usernameTaken(username) {
  const n = normName(username);
  return db.users.some(u => normName(u.username) === n);
}

app.get('/api/health', (_req, res) => res.json({ ok: true, playersOnline: onlineUsers.size, rooms: rooms.size }));

app.post('/api/register', (req, res) => {
  const username = String(req.body.username || '').trim().replace(/\s+/g, '_').slice(0, 18);
  const password = String(req.body.password || '');
  if (!/^[a-zA-Z0-9_]{3,18}$/.test(username)) return res.status(400).json({ error: 'Usuario: 3 a 18 caracteres, letras, números o guion bajo.' });
  if (password.length < 4) return res.status(400).json({ error: 'La contraseña debe tener mínimo 4 caracteres.' });
  if (usernameTaken(username)) return res.status(409).json({ error: 'Ese usuario ya existe.' });
  const { salt, hash } = hashPassword(password);
  const user = {
    id: crypto.randomUUID(), username, passSalt: salt, passHash: hash,
    friends: [], friendRequests: [], createdAt: new Date().toISOString(), stats: defaultStats()
  };
  db.users.push(user);
  saveDb();
  res.json({ token: signToken(user.id), user: publicUser(user) });
});

app.post('/api/login', (req, res) => {
  const username = String(req.body.username || '').trim();
  const password = String(req.body.password || '');
  const user = db.users.find(u => normName(u.username) === normName(username));
  if (!user || !verifyPassword(password, user.passSalt, user.passHash)) return res.status(401).json({ error: 'Usuario o contraseña incorrectos.' });
  res.json({ token: signToken(user.id), user: publicUser(user) });
});

app.get('/api/me', authReq, (req, res) => res.json({ user: hydrateSocial(req.user) }));

app.get('/api/leaderboard', (_req, res) => {
  const rows = [...db.users]
    .map(u => ({ username: u.username, level: u.stats?.level || 1, xp: u.stats?.xp || 0, gold: u.stats?.gold || 0, kills: u.stats?.kills || 0, bossKills: u.stats?.bossKills || 0, online: onlineUsers.has(u.id) }))
    .sort((a, b) => (b.level - a.level) || (b.xp - a.xp) || (b.kills - a.kills) || (b.gold - a.gold))
    .slice(0, 30);
  res.json({ leaderboard: rows });
});

app.post('/api/friends/request', authReq, (req, res) => {
  const targetName = String(req.body.username || '').trim();
  const target = db.users.find(u => normName(u.username) === normName(targetName));
  if (!target) return res.status(404).json({ error: 'No encontré ese usuario.' });
  if (target.id === req.user.id) return res.status(400).json({ error: 'No podés agregarte a vos mismo.' });
  req.user.friends ||= [];
  target.friendRequests ||= [];
  if (req.user.friends.includes(target.id)) return res.status(409).json({ error: 'Ya son amigos.' });
  if (!target.friendRequests.includes(req.user.id)) target.friendRequests.push(req.user.id);
  saveDb();
  emitSocial(target.id);
  emitSocial(req.user.id);
  res.json({ ok: true, message: `Solicitud enviada a ${target.username}.` });
});

app.post('/api/friends/accept', authReq, (req, res) => {
  const fromId = String(req.body.userId || '');
  const from = db.users.find(u => u.id === fromId);
  if (!from) return res.status(404).json({ error: 'Solicitud inválida.' });
  req.user.friendRequests = (req.user.friendRequests || []).filter(id => id !== fromId);
  req.user.friends ||= [];
  from.friends ||= [];
  if (!req.user.friends.includes(from.id)) req.user.friends.push(from.id);
  if (!from.friends.includes(req.user.id)) from.friends.push(req.user.id);
  saveDb();
  emitSocial(req.user.id);
  emitSocial(from.id);
  res.json({ ok: true });
});

app.post('/api/friends/remove', authReq, (req, res) => {
  const id = String(req.body.userId || '');
  const other = db.users.find(u => u.id === id);
  req.user.friends = (req.user.friends || []).filter(x => x !== id);
  if (other) other.friends = (other.friends || []).filter(x => x !== req.user.id);
  saveDb();
  emitSocial(req.user.id);
  if (other) emitSocial(other.id);
  res.json({ ok: true });
});

function hydrateSocial(user) {
  const friendIds = user.friends || [];
  const requestIds = user.friendRequests || [];
  return {
    ...publicUser(user),
    friends: friendIds.map(id => {
      const f = db.users.find(u => u.id === id);
      return f ? { id: f.id, username: f.username, level: f.stats?.level || 1, online: onlineUsers.has(f.id) } : null;
    }).filter(Boolean),
    friendRequests: requestIds.map(id => {
      const f = db.users.find(u => u.id === id);
      return f ? { id: f.id, username: f.username, level: f.stats?.level || 1, online: onlineUsers.has(f.id) } : null;
    }).filter(Boolean)
  };
}

const onlineUsers = new Map(); // userId -> Set<socketId>
const rooms = new Map();
let nextRoomNumber = 1;

function emitSocial(userId) {
  const user = db.users.find(u => u.id === userId);
  const sockets = onlineUsers.get(userId);
  if (!user || !sockets) return;
  for (const sid of sockets) io.to(sid).emit('social:update', hydrateSocial(user));
}

function broadcastFriendsPresence(userId) {
  const user = db.users.find(u => u.id === userId);
  if (!user) return;
  emitSocial(user.id);
  for (const fid of user.friends || []) emitSocial(fid);
}

function levelThreshold(level) { return Math.floor(95 + level * 85 + Math.pow(level, 1.45) * 22); }
function gearAttack(gear) { return gear?.weapon === 'Katana de neón' ? 10 : gear?.weapon === 'Martillo solar' ? 14 : 4; }
function gearDefense(gear) { return gear?.armor === 'Armadura cristal' ? 7 : gear?.armor === 'Buzo táctico' ? 4 : 1; }
function rand(min, max) { return Math.random() * (max - min) + min; }
function dist(a, b) { return Math.hypot(a.x - b.x, a.y - b.y); }
function clamp(v, min, max) { return Math.max(min, Math.min(max, v)); }

function listRooms() {
  return [...rooms.values()].map(r => ({
    id: r.id, name: r.name, players: r.players.size, maxPlayers: r.maxPlayers, wave: r.wave,
    hasPassword: !!r.password, pvp: r.pvp, bossAlive: !!r.boss
  }));
}

function makeRoom({ name, password, maxPlayers, pvp }) {
  const id = 'arena-' + nextRoomNumber++;
  const room = {
    id,
    name: String(name || `Arena ${nextRoomNumber}`).trim().slice(0, 28),
    password: String(password || ''),
    maxPlayers: clamp(Number(maxPlayers || 6), 2, 10),
    pvp: Boolean(pvp),
    width: 2800,
    height: 1800,
    players: new Map(),
    inputs: new Map(),
    enemies: [],
    projectiles: [],
    items: [],
    particles: [],
    wave: 1,
    boss: null,
    seed: Math.floor(Math.random() * 999999),
    lastSpawn: 0,
    lastChest: 0,
    createdAt: Date.now(),
    chat: []
  };
  rooms.set(id, room);
  return room;
}

function makePlayer(socket, user) {
  const stats = user.stats || defaultStats();
  const level = stats.level || 1;
  return {
    sid: socket.id,
    id: user.id,
    username: user.username,
    x: rand(380, 720),
    y: rand(360, 620),
    vx: 0,
    vy: 0,
    dir: 1,
    level,
    xp: stats.xp || 0,
    gold: stats.gold || 0,
    hp: 120 + level * 18,
    maxHp: 120 + level * 18,
    energy: 100,
    maxEnergy: 100,
    attack: 11 + level * 2 + gearAttack(stats.gear),
    defense: gearDefense(stats.gear),
    speed: 265 + Math.min(level * 4, 55),
    potions: stats.inventory?.potions ?? 3,
    cooldowns: { attack: 0, skill: 0, dash: 0, hit: 0, potion: 0 },
    alive: true,
    score: 0,
    aura: Math.random() * Math.PI * 2,
  };
}

function makeEnemy(room, type = 'goblin') {
  const edge = Math.floor(rand(0, 4));
  const pos = [
    { x: rand(120, room.width - 120), y: 100 },
    { x: rand(120, room.width - 120), y: room.height - 100 },
    { x: 100, y: rand(120, room.height - 120) },
    { x: room.width - 100, y: rand(120, room.height - 120) }
  ][edge];
  const wave = room.wave;
  const table = {
    goblin: { hp: 45 + wave * 13, speed: 95 + wave * 3, dmg: 9 + wave * 2, radius: 24, color: '#73ff9c', xp: 18 + wave * 4, gold: 5 + wave },
    brute: { hp: 95 + wave * 20, speed: 72, dmg: 17 + wave * 3, radius: 32, color: '#ffb86b', xp: 34 + wave * 6, gold: 9 + wave * 2 },
    wraith: { hp: 55 + wave * 15, speed: 150, dmg: 12 + wave * 2, radius: 21, color: '#b38cff', xp: 26 + wave * 5, gold: 7 + wave }
  };
  const t = table[type] || table.goblin;
  return { id: crypto.randomUUID(), type, x: pos.x, y: pos.y, hp: t.hp, maxHp: t.hp, speed: t.speed, dmg: t.dmg, radius: t.radius, xp: t.xp, gold: t.gold, attackCd: 0, stun: 0, color: t.color };
}

function makeBoss(room) {
  return { id: 'boss-' + crypto.randomUUID(), type: 'Rey del Pixel Oscuro', x: room.width / 2, y: room.height / 2, hp: 900 + room.wave * 180, maxHp: 900 + room.wave * 180, radius: 74, speed: 88, dmg: 24 + room.wave * 4, attackCd: 0, phase: 1, skillCd: 5, rage: 0 };
}

function addItem(room, x, y, kind = 'gold', amount = 1) {
  room.items.push({ id: crypto.randomUUID(), kind, amount, x: clamp(x + rand(-38, 38), 60, room.width - 60), y: clamp(y + rand(-38, 38), 60, room.height - 60), ttl: 45 });
}

function addXp(player, user, amount) {
  player.xp += amount;
  user.stats ||= defaultStats();
  user.stats.xp = Math.max(user.stats.xp || 0, player.xp);
  let leveled = false;
  while (player.xp >= levelThreshold(player.level)) {
    player.xp -= levelThreshold(player.level);
    player.level += 1;
    player.maxHp += 18;
    player.hp = player.maxHp;
    player.attack += 2;
    player.speed += 3;
    user.stats.level = Math.max(user.stats.level || 1, player.level);
    user.stats.xp = player.xp;
    leveled = true;
    if (player.level === 3 && !user.stats.unlockedItems.includes('Katana de neón')) user.stats.unlockedItems.push('Katana de neón');
    if (player.level === 5 && !user.stats.unlockedSkills.includes('nova')) user.stats.unlockedSkills.push('nova');
    if (player.level === 7 && !user.stats.unlockedItems.includes('Armadura cristal')) user.stats.unlockedItems.push('Armadura cristal');
  }
  if (leveled) return true;
  return false;
}

function award(player, room, xp, gold, killType = 'enemy') {
  const user = db.users.find(u => u.id === player.id);
  if (!user) return;
  const leveled = addXp(player, user, xp);
  player.gold += gold;
  player.score += xp + gold;
  user.stats ||= defaultStats();
  user.stats.gold = Math.max(user.stats.gold || 0, player.gold);
  user.stats.kills = (user.stats.kills || 0) + 1;
  if (killType === 'boss') user.stats.bossKills = (user.stats.bossKills || 0) + 1;
  if (leveled) io.to(room.id).emit('game:event', { type: 'levelup', username: player.username, level: player.level });
  saveDb();
}

function respawnPlayer(p, room) {
  p.alive = true;
  p.hp = Math.max(45, Math.floor(p.maxHp * 0.62));
  p.x = rand(300, 800);
  p.y = rand(300, 700);
  p.cooldowns.hit = 1.8;
  io.to(room.id).emit('game:event', { type: 'respawn', username: p.username });
}

io.use((socket, next) => {
  const token = socket.handshake.auth?.token || socket.handshake.headers?.authorization;
  const user = readToken(String(token || '').replace(/^Bearer\s+/i, ''));
  if (!user) return next(new Error('No autorizado'));
  socket.user = user;
  next();
});

io.on('connection', socket => {
  const user = socket.user;
  if (!onlineUsers.has(user.id)) onlineUsers.set(user.id, new Set());
  onlineUsers.get(user.id).add(socket.id);
  socket.emit('rooms:list', listRooms());
  socket.emit('social:update', hydrateSocial(user));
  io.emit('rooms:list', listRooms());
  broadcastFriendsPresence(user.id);

  socket.on('rooms:refresh', () => socket.emit('rooms:list', listRooms()));

  socket.on('room:create', (payload = {}, cb) => {
    leaveCurrentRoom(socket);
    const room = makeRoom(payload);
    joinRoom(socket, room);
    cb?.({ ok: true, room: summarizeRoom(room) });
    io.emit('rooms:list', listRooms());
  });

  socket.on('room:join', ({ roomId, password } = {}, cb) => {
    const room = rooms.get(String(roomId || ''));
    if (!room) return cb?.({ ok: false, error: 'La sala no existe.' });
    if (room.password && room.password !== String(password || '')) return cb?.({ ok: false, error: 'Contraseña incorrecta.' });
    if (room.players.size >= room.maxPlayers) return cb?.({ ok: false, error: 'La sala está llena.' });
    leaveCurrentRoom(socket);
    joinRoom(socket, room);
    cb?.({ ok: true, room: summarizeRoom(room) });
    io.emit('rooms:list', listRooms());
  });

  socket.on('room:leave', () => leaveCurrentRoom(socket));

  socket.on('player:input', input => {
    const room = getSocketRoom(socket);
    if (!room) return;
    room.inputs.set(socket.id, sanitizeInput(input));
  });

  socket.on('player:usePotion', () => {
    const room = getSocketRoom(socket);
    const p = room?.players.get(socket.id);
    if (!p || !p.alive || p.cooldowns.potion > 0 || p.potions <= 0) return;
    p.potions -= 1;
    p.hp = Math.min(p.maxHp, p.hp + 65 + p.level * 6);
    p.cooldowns.potion = 1.5;
    const u = db.users.find(x => x.id === p.id);
    if (u) { u.stats.inventory.potions = p.potions; saveDb(); }
  });

  socket.on('game:spawnBoss', () => {
    const room = getSocketRoom(socket);
    if (!room || room.boss) return;
    room.boss = makeBoss(room);
    io.to(room.id).emit('game:event', { type: 'boss', text: '¡Apareció el Rey del Pixel Oscuro!' });
  });

  socket.on('chat:send', text => {
    const room = getSocketRoom(socket);
    if (!room) return;
    const msg = { username: user.username, text: String(text || '').slice(0, 160), at: Date.now() };
    if (!msg.text.trim()) return;
    room.chat.push(msg);
    room.chat = room.chat.slice(-30);
    io.to(room.id).emit('chat:message', msg);
  });

  socket.on('disconnect', () => {
    leaveCurrentRoom(socket, true);
    const set = onlineUsers.get(user.id);
    if (set) {
      set.delete(socket.id);
      if (!set.size) onlineUsers.delete(user.id);
    }
    broadcastFriendsPresence(user.id);
    io.emit('rooms:list', listRooms());
  });
});

function sanitizeInput(input = {}) {
  return {
    up: !!input.up, down: !!input.down, left: !!input.left, right: !!input.right,
    attack: !!input.attack, skill: !!input.skill, dash: !!input.dash, interact: !!input.interact,
    aimX: Number(input.aimX || 0), aimY: Number(input.aimY || 0)
  };
}

function summarizeRoom(room) {
  return { id: room.id, name: room.name, width: room.width, height: room.height, seed: room.seed, pvp: room.pvp, maxPlayers: room.maxPlayers };
}

function joinRoom(socket, room) {
  socket.join(room.id);
  socket.data.roomId = room.id;
  const p = makePlayer(socket, socket.user);
  room.players.set(socket.id, p);
  room.inputs.set(socket.id, sanitizeInput());
  socket.emit('room:joined', { room: summarizeRoom(room), playerId: socket.user.id, chat: room.chat });
  io.to(room.id).emit('game:event', { type: 'join', username: socket.user.username });
}

function getSocketRoom(socket) {
  const id = socket.data.roomId;
  return id ? rooms.get(id) : null;
}

function leaveCurrentRoom(socket, silent = false) {
  const room = getSocketRoom(socket);
  if (!room) return;
  const p = room.players.get(socket.id);
  room.players.delete(socket.id);
  room.inputs.delete(socket.id);
  socket.leave(room.id);
  socket.data.roomId = null;
  if (!silent && p) io.to(room.id).emit('game:event', { type: 'leave', username: p.username });
  if (!room.players.size) rooms.delete(room.id);
  io.emit('rooms:list', listRooms());
}

function nearestAlivePlayer(room, entity) {
  let best = null, bestD = Infinity;
  for (const p of room.players.values()) {
    if (!p.alive) continue;
    const d = dist(p, entity);
    if (d < bestD) { best = p; bestD = d; }
  }
  return { p: best, d: bestD };
}

function attackCircle(room, attacker, x, y, radius, dmg, source = 'player') {
  if (source === 'player') {
    for (const e of room.enemies) {
      if (dist(e, { x, y }) <= radius + e.radius) {
        e.hp -= dmg;
        e.stun = 0.16;
      }
    }
    if (room.boss && dist(room.boss, { x, y }) <= radius + room.boss.radius) room.boss.hp -= dmg;
    if (room.pvp) {
      for (const p of room.players.values()) {
        if (p.id === attacker.id || !p.alive || p.cooldowns.hit > 0) continue;
        if (dist(p, { x, y }) <= radius + 20) {
          p.hp -= Math.max(4, dmg - p.defense);
          p.cooldowns.hit = 0.45;
          if (p.hp <= 0) {
            p.alive = false;
            setTimeout(() => respawnPlayer(p, room), 2800);
          }
        }
      }
    }
  } else {
    for (const p of room.players.values()) {
      if (!p.alive || p.cooldowns.hit > 0) continue;
      if (dist(p, { x, y }) <= radius + 22) {
        p.hp -= Math.max(2, dmg - p.defense);
        p.cooldowns.hit = 0.55;
        if (p.hp <= 0) {
          p.alive = false;
          io.to(room.id).emit('game:event', { type: 'ko', username: p.username });
          setTimeout(() => rooms.has(room.id) && room.players.has(p.sid) && respawnPlayer(p, room), 3100);
        }
      }
    }
  }
}

function updateRoom(room, dt) {
  const now = Date.now() / 1000;
  if (!room.players.size) return;

  if (room.enemies.length < Math.min(7 + room.wave * 2, 28) && now - room.lastSpawn > Math.max(0.45, 1.8 - room.wave * 0.05)) {
    room.lastSpawn = now;
    const roll = Math.random();
    const type = roll > 0.83 ? 'brute' : roll > 0.62 ? 'wraith' : 'goblin';
    room.enemies.push(makeEnemy(room, type));
  }
  if (now - room.lastChest > 28) {
    room.lastChest = now;
    addItem(room, rand(180, room.width - 180), rand(180, room.height - 180), 'chest', 1);
  }
  if (!room.boss && room.wave >= 3 && room.wave % 3 === 0 && room.enemies.length > 14 && Math.random() < 0.0025) {
    room.boss = makeBoss(room);
    io.to(room.id).emit('game:event', { type: 'boss', text: '¡El jefe entró a la arena!' });
  }

  for (const p of room.players.values()) {
    const input = room.inputs.get(p.sid) || sanitizeInput();
    Object.keys(p.cooldowns).forEach(k => p.cooldowns[k] = Math.max(0, p.cooldowns[k] - dt));
    p.energy = Math.min(p.maxEnergy, p.energy + 18 * dt);
    p.aura += dt;
    if (!p.alive) continue;

    let mx = (input.right ? 1 : 0) - (input.left ? 1 : 0);
    let my = (input.down ? 1 : 0) - (input.up ? 1 : 0);
    const len = Math.hypot(mx, my) || 1;
    mx /= len; my /= len;
    let speed = p.speed;
    if (input.dash && p.cooldowns.dash <= 0 && p.energy >= 25) {
      speed *= 3.1;
      p.energy -= 25;
      p.cooldowns.dash = 1.05;
      room.particles.push({ x: p.x, y: p.y, kind: 'dash', ttl: 0.45 });
    }
    p.x = clamp(p.x + mx * speed * dt, 45, room.width - 45);
    p.y = clamp(p.y + my * speed * dt, 45, room.height - 45);
    if (mx !== 0) p.dir = mx > 0 ? 1 : -1;

    if (input.attack && p.cooldowns.attack <= 0) {
      const ax = p.x + p.dir * 42;
      attackCircle(room, p, ax, p.y, 55, p.attack + rand(-2, 3), 'player');
      p.cooldowns.attack = 0.38;
      room.particles.push({ x: ax, y: p.y, kind: 'slash', ttl: 0.22, dir: p.dir });
    }

    if (input.skill && p.cooldowns.skill <= 0 && p.energy >= 36) {
      const dx = input.aimX || p.dir;
      const dy = input.aimY || 0;
      const l = Math.hypot(dx, dy) || 1;
      const lvlBonus = p.level >= 5 ? 1.35 : 1;
      room.projectiles.push({ id: crypto.randomUUID(), owner: p.id, x: p.x, y: p.y, vx: dx / l * 540, vy: dy / l * 540, ttl: 1.25, dmg: (p.attack * 1.45 + 12) * lvlBonus, radius: 18, kind: p.level >= 5 ? 'nova' : 'bolt' });
      p.energy -= 36;
      p.cooldowns.skill = p.level >= 5 ? 1.8 : 2.3;
    }

    if (input.interact) {
      for (const it of room.items) {
        if (it.kind === 'chest' && dist(p, it) < 70) {
          it.kind = 'opened';
          addItem(room, it.x, it.y, 'gold', 18 + room.wave * 4);
          addItem(room, it.x, it.y, 'potion', 1);
          if (Math.random() < 0.22) addItem(room, it.x, it.y, 'shard', 1);
        }
      }
    }
  }

  // Projectiles
  for (const pr of room.projectiles) {
    pr.x += pr.vx * dt;
    pr.y += pr.vy * dt;
    pr.ttl -= dt;
    if (!pr.hostile) {
      for (const e of room.enemies) {
        if (e.hp > 0 && dist(e, pr) < e.radius + pr.radius) {
          e.hp -= pr.dmg;
          pr.ttl = 0;
          room.particles.push({ x: pr.x, y: pr.y, kind: 'impact', ttl: 0.3 });
        }
      }
      if (room.boss && dist(room.boss, pr) < room.boss.radius + pr.radius) {
        room.boss.hp -= pr.dmg;
        pr.ttl = 0;
        room.particles.push({ x: pr.x, y: pr.y, kind: 'impact', ttl: 0.3 });
      }
    }
  }
  room.projectiles = room.projectiles.filter(pr => pr.ttl > 0 && pr.x > 0 && pr.y > 0 && pr.x < room.width && pr.y < room.height);

  // Enemies
  for (const e of room.enemies) {
    e.attackCd = Math.max(0, e.attackCd - dt);
    e.stun = Math.max(0, e.stun - dt);
    if (e.stun > 0) continue;
    const { p, d } = nearestAlivePlayer(room, e);
    if (!p) continue;
    const dx = p.x - e.x, dy = p.y - e.y, l = Math.hypot(dx, dy) || 1;
    if (d > e.radius + 34) {
      e.x += dx / l * e.speed * dt;
      e.y += dy / l * e.speed * dt;
    } else if (e.attackCd <= 0) {
      attackCircle(room, e, p.x, p.y, 34, e.dmg, 'enemy');
      e.attackCd = 0.85;
    }
  }

  const deadEnemies = room.enemies.filter(e => e.hp <= 0);
  if (deadEnemies.length) {
    for (const e of deadEnemies) {
      const killer = [...room.players.values()].filter(p => p.alive).sort((a,b) => dist(a,e) - dist(b,e))[0];
      if (killer) award(killer, room, e.xp, e.gold, 'enemy');
      addItem(room, e.x, e.y, Math.random() < 0.32 ? 'potion' : 'gold', e.gold);
      if (Math.random() < 0.12) addItem(room, e.x, e.y, 'shard', 1);
      room.particles.push({ x: e.x, y: e.y, kind: 'smoke', ttl: 0.5 });
    }
    room.enemies = room.enemies.filter(e => e.hp > 0);
    if (deadEnemies.length >= 2 || Math.random() < 0.25) room.wave += deadEnemies.length > 3 ? 1 : 0;
  }

  // Boss
  if (room.boss) {
    const b = room.boss;
    b.attackCd = Math.max(0, b.attackCd - dt);
    b.skillCd = Math.max(0, b.skillCd - dt);
    b.phase = b.hp < b.maxHp * 0.45 ? 2 : 1;
    const { p, d } = nearestAlivePlayer(room, b);
    if (p) {
      const dx = p.x - b.x, dy = p.y - b.y, l = Math.hypot(dx, dy) || 1;
      if (d > b.radius + 45) {
        b.x += dx / l * b.speed * (b.phase === 2 ? 1.35 : 1) * dt;
        b.y += dy / l * b.speed * (b.phase === 2 ? 1.35 : 1) * dt;
      } else if (b.attackCd <= 0) {
        attackCircle(room, b, p.x, p.y, 74, b.dmg, 'enemy');
        b.attackCd = b.phase === 2 ? 0.68 : 0.95;
        room.particles.push({ x: p.x, y: p.y, kind: 'bossHit', ttl: 0.35 });
      }
      if (b.skillCd <= 0) {
        const count = b.phase === 2 ? 12 : 8;
        for (let i = 0; i < count; i++) {
          const a = (Math.PI * 2 / count) * i + Math.random() * 0.12;
          room.projectiles.push({ id: crypto.randomUUID(), owner: b.id, x: b.x, y: b.y, vx: Math.cos(a) * 420, vy: Math.sin(a) * 420, ttl: 1.65, dmg: b.dmg * 0.9, radius: 20, kind: 'bossBolt', hostile: true });
        }
        b.skillCd = b.phase === 2 ? 3.2 : 4.6;
      }
    }
    // hostile boss projectiles damage players
    for (const pr of room.projectiles.filter(x => x.hostile)) {
      for (const p2 of room.players.values()) {
        if (!p2.alive || p2.cooldowns.hit > 0) continue;
        if (dist(p2, pr) < pr.radius + 22) {
          p2.hp -= Math.max(4, pr.dmg - p2.defense);
          p2.cooldowns.hit = 0.45;
          pr.ttl = 0;
          if (p2.hp <= 0) {
            p2.alive = false;
            io.to(room.id).emit('game:event', { type: 'ko', username: p2.username });
            setTimeout(() => rooms.has(room.id) && room.players.has(p2.sid) && respawnPlayer(p2, room), 3200);
          }
        }
      }
    }
    if (b.hp <= 0) {
      const alive = [...room.players.values()].filter(p => p.alive);
      for (const p of alive) award(p, room, 160 + room.wave * 30, 80 + room.wave * 15, 'boss');
      for (let i = 0; i < 18; i++) addItem(room, b.x, b.y, i % 4 === 0 ? 'potion' : i % 5 === 0 ? 'shard' : 'gold', 20);
      io.to(room.id).emit('game:event', { type: 'bossDead', text: '¡Jefe derrotado! Recompensa para todos.' });
      room.boss = null;
      room.wave += 2;
    }
  }

  // Items pickup and decay
  for (const item of room.items) {
    item.ttl -= dt;
    if (item.kind === 'opened') item.ttl = Math.min(item.ttl, 0.25);
    if (['gold', 'potion', 'shard'].includes(item.kind)) {
      for (const p of room.players.values()) {
        if (!p.alive || dist(p, item) > 48) continue;
        const u = db.users.find(x => x.id === p.id);
        if (item.kind === 'gold') { p.gold += item.amount; if (u) u.stats.gold = Math.max(u.stats.gold || 0, p.gold); }
        if (item.kind === 'potion') { p.potions += 1; if (u) u.stats.inventory.potions = p.potions; }
        if (item.kind === 'shard') { if (u) u.stats.inventory.shards = (u.stats.inventory.shards || 0) + 1; }
        item.ttl = 0;
        saveDb();
        break;
      }
    }
  }
  room.items = room.items.filter(it => it.ttl > 0);
  room.particles = room.particles.map(x => ({ ...x, ttl: x.ttl - dt })).filter(x => x.ttl > 0);

  const state = {
    t: Date.now(), room: { id: room.id, name: room.name, width: room.width, height: room.height, wave: room.wave, pvp: room.pvp },
    players: [...room.players.values()].map(p => ({ id: p.id, username: p.username, x: p.x, y: p.y, dir: p.dir, hp: p.hp, maxHp: p.maxHp, energy: p.energy, maxEnergy: p.maxEnergy, level: p.level, xp: p.xp, gold: p.gold, potions: p.potions, cooldowns: p.cooldowns, alive: p.alive, score: p.score, aura: p.aura })),
    enemies: room.enemies.map(e => ({ id: e.id, type: e.type, x: e.x, y: e.y, hp: e.hp, maxHp: e.maxHp, radius: e.radius, color: e.color })),
    boss: room.boss ? { id: room.boss.id, type: room.boss.type, x: room.boss.x, y: room.boss.y, hp: room.boss.hp, maxHp: room.boss.maxHp, radius: room.boss.radius, phase: room.boss.phase } : null,
    projectiles: room.projectiles.map(pr => ({ id: pr.id, x: pr.x, y: pr.y, radius: pr.radius, kind: pr.kind, hostile: !!pr.hostile })),
    items: room.items.map(it => ({ id: it.id, kind: it.kind, amount: it.amount, x: it.x, y: it.y })),
    particles: room.particles,
    leaderboard: [...room.players.values()].sort((a, b) => b.score - a.score).slice(0, 8).map(p => ({ username: p.username, score: Math.floor(p.score), level: p.level, hp: Math.max(0, Math.floor(p.hp)) }))
  };
  io.to(room.id).emit('game:state', state);
}

setInterval(() => {
  const dt = 1 / 20;
  for (const room of rooms.values()) updateRoom(room, dt);
}, 50);

server.listen(PORT, () => {
  console.log(`Neon Brawl Online corriendo en http://localhost:${PORT}`);
});
