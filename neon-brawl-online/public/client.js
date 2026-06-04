const $ = (id) => document.getElementById(id);
const state = {
  token: localStorage.getItem('nb_token') || '',
  user: null,
  socket: null,
  room: null,
  game: null,
  playerId: null,
  keys: {},
  mouse: { x: 0, y: 0, down: false, right: false },
  camera: { x: 0, y: 0, shake: 0 },
  quality: localStorage.getItem('nb_quality') || 'medium',
  particles: localStorage.getItem('nb_particles') !== 'false',
  shake: localStorage.getItem('nb_shake') !== 'false',
  lastInputSent: 0,
  audioCtx: null,
  ambient: null,
};

const screens = {
  auth: $('authScreen'),
  lobby: $('lobbyScreen'),
  game: $('gameScreen'),
};

function showScreen(name) {
  Object.values(screens).forEach(x => x.classList.remove('active'));
  screens[name].classList.add('active');
}

async function api(path, method = 'GET', body) {
  const res = await fetch(path, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(state.token ? { Authorization: 'Bearer ' + state.token } : {})
    },
    body: body ? JSON.stringify(body) : undefined
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || 'Error de conexión');
  return data;
}

function setAuthMsg(text, good = false) {
  $('authMsg').textContent = text || '';
  $('authMsg').style.color = good ? 'var(--good)' : 'var(--warn)';
}

async function login(username, password) {
  const data = await api('/api/login', 'POST', { username, password });
  finishAuth(data);
}

async function register(username, password) {
  const data = await api('/api/register', 'POST', { username, password });
  finishAuth(data);
}

function finishAuth(data) {
  state.token = data.token;
  state.user = data.user;
  localStorage.setItem('nb_token', state.token);
  connectSocket();
  renderLobbyUser();
  showScreen('lobby');
  refreshLeaderboard();
}

async function boot() {
  $('graphicsQuality').value = state.quality;
  $('particlesToggle').checked = state.particles;
  $('shakeToggle').checked = state.shake;
  if (state.token) {
    try {
      const data = await api('/api/me');
      state.user = data.user;
      connectSocket();
      renderLobbyUser();
      showScreen('lobby');
      refreshLeaderboard();
    } catch {
      localStorage.removeItem('nb_token');
      state.token = '';
      showScreen('auth');
    }
  } else showScreen('auth');
  resizeCanvas();
  requestAnimationFrame(draw);
}

function connectSocket() {
  if (state.socket) state.socket.disconnect();
  state.socket = io({ auth: { token: state.token } });
  state.socket.on('connect_error', (e) => toast(e.message || 'No se pudo conectar'));
  state.socket.on('rooms:list', renderRooms);
  state.socket.on('social:update', user => { state.user = user; renderLobbyUser(); renderSocial(); });
  state.socket.on('room:joined', ({ room, playerId, chat }) => {
    state.room = room;
    state.playerId = playerId;
    state.game = null;
    $('chatBox').innerHTML = '';
    (chat || []).forEach(addChat);
    showScreen('game');
    playAmbient();
  });
  state.socket.on('game:state', gs => { state.game = gs; updateHud(); });
  state.socket.on('game:event', handleEvent);
  state.socket.on('chat:message', addChat);
}

function disconnect() {
  state.socket?.disconnect();
  state.socket = null;
  state.token = '';
  state.user = null;
  localStorage.removeItem('nb_token');
  showScreen('auth');
}

function renderLobbyUser() {
  if (!state.user) return;
  $('welcomeTitle').textContent = `Bienvenido, ${state.user.username}`;
  const st = state.user.stats || {};
  $('profileStats').innerHTML = [
    ['Nivel', st.level || 1], ['XP', st.xp || 0], ['Oro', st.gold || 0],
    ['Kills', st.kills || 0], ['Jefes', st.bossKills || 0], ['Pociones', st.inventory?.potions ?? 0],
    ['Arma', st.gear?.weapon || 'Espada oxidada']
  ].map(([a,b]) => `<div class="statRow"><span>${a}</span><b>${b}</b></div>`).join('');
  renderSocial();
}

function renderSocial() {
  if (!state.user) return;
  const req = state.user.friendRequests || [];
  $('friendRequests').innerHTML = req.length ? '<b>Solicitudes</b>' + req.map(f => `
    <div class="listItem"><div><strong>${escapeHtml(f.username)}</strong><small>Nivel ${f.level} · ${f.online ? '<span class="online">online</span>' : '<span class="offline">offline</span>'}</small></div><button class="ghost" onclick="acceptFriend('${f.id}')">Aceptar</button></div>`).join('') : '';
  const friends = state.user.friends || [];
  $('friendsList').innerHTML = friends.length ? friends.map(f => `
    <div class="listItem"><div><strong>${escapeHtml(f.username)}</strong><small>Nivel ${f.level} · ${f.online ? '<span class="online">online</span>' : '<span class="offline">offline</span>'}</small></div><span class="pill">amigo</span></div>`).join('') : '<small class="offline">Todavía no agregaste amigos.</small>';
}

window.acceptFriend = async (id) => {
  try { await api('/api/friends/accept', 'POST', { userId: id }); toast('Amigo aceptado'); }
  catch(e) { toast(e.message); }
};

function renderRooms(rooms) {
  const box = $('roomsList');
  if (!rooms.length) {
    box.innerHTML = '<small class="offline">No hay salas. Creá una y pasales el link a tus amigos.</small>';
    return;
  }
  box.innerHTML = rooms.map(r => `
    <div class="listItem">
      <div>
        <strong>${escapeHtml(r.name)}</strong>
        <small>${r.players}/${r.maxPlayers} jugadores · Oleada ${r.wave} · ${r.pvp ? 'PvP' : 'Coop'} ${r.bossAlive ? '· JEFE' : ''}</small>
      </div>
      <button onclick="joinRoomPrompt('${r.id}', ${r.hasPassword ? 'true' : 'false'})">Entrar</button>
    </div>`).join('');
}

window.joinRoomPrompt = (roomId, hasPassword) => {
  const password = hasPassword ? prompt('Contraseña de la sala:') : '';
  state.socket.emit('room:join', { roomId, password }, (res) => {
    if (!res?.ok) toast(res?.error || 'No se pudo entrar');
  });
};

async function refreshLeaderboard() {
  try {
    const data = await api('/api/leaderboard');
    $('leaderboard').innerHTML = data.leaderboard.map((u, i) => `
      <div class="listItem"><div><strong>#${i+1} ${escapeHtml(u.username)}</strong><small>Nivel ${u.level} · XP ${u.xp} · Kills ${u.kills} · Jefes ${u.bossKills}</small></div><span class="pill ${u.online ? 'online' : ''}">${u.online ? 'online' : 'offline'}</span></div>`).join('');
  } catch(e) {}
}

function createRoom(quick = false) {
  const payload = quick ? { name: `Sala de ${state.user.username}`, maxPlayers: 6, pvp: true } : {
    name: $('roomName').value || `Sala de ${state.user.username}`,
    password: $('roomPass').value,
    maxPlayers: $('maxPlayers').value,
    pvp: $('pvpToggle').checked
  };
  state.socket.emit('room:create', payload, (res) => {
    if (!res?.ok) toast(res?.error || 'No se pudo crear sala');
  });
}

function escapeHtml(str) {
  return String(str).replace(/[&<>'"]/g, c => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', "'":'&#39;', '"':'&quot;' }[c]));
}

function handleEvent(ev) {
  const text = ev.text || ({
    join: `${ev.username} entró a la arena`,
    leave: `${ev.username} salió`,
    levelup: `${ev.username} subió a nivel ${ev.level}`,
    ko: `${ev.username} fue noqueado`,
    respawn: `${ev.username} volvió al combate`,
    bossDead: '¡Jefe derrotado!'
  }[ev.type] || 'Evento');
  toast(text);
  if (state.shake && ['boss','bossDead','ko'].includes(ev.type)) state.camera.shake = 18;
  beep(ev.type === 'levelup' ? 660 : ev.type === 'boss' ? 110 : 330, .045);
}

function toast(text) {
  const t = document.createElement('div');
  t.className = 'toast';
  t.textContent = text;
  $('eventFeed').appendChild(t);
  setTimeout(() => t.remove(), 3300);
}

function addChat(msg) {
  const div = document.createElement('div');
  div.className = 'chatMsg';
  div.innerHTML = `<b>${escapeHtml(msg.username)}:</b> ${escapeHtml(msg.text)}`;
  $('chatBox').appendChild(div);
  $('chatBox').scrollTop = $('chatBox').scrollHeight;
}

function sendChat() {
  const input = $('chatInput');
  const text = input.value.trim();
  if (!text) return;
  state.socket.emit('chat:send', text);
  input.value = '';
}

const canvas = $('gameCanvas');
const ctx = canvas.getContext('2d');
function resizeCanvas() {
  canvas.width = Math.floor(innerWidth * devicePixelRatio);
  canvas.height = Math.floor(innerHeight * devicePixelRatio);
  ctx.setTransform(devicePixelRatio,0,0,devicePixelRatio,0,0);
}
addEventListener('resize', resizeCanvas);

function currentPlayer() {
  return state.game?.players?.find(p => p.id === state.playerId);
}

function sendInput() {
  if (!state.socket || !state.room || !state.game) return;
  const now = performance.now();
  if (now - state.lastInputSent < 33) return;
  state.lastInputSent = now;
  const p = currentPlayer();
  let aimX = 1, aimY = 0;
  if (p) {
    const cx = innerWidth/2, cy = innerHeight/2;
    aimX = state.mouse.x - cx;
    aimY = state.mouse.y - cy;
    if (Math.hypot(aimX, aimY) < 10) { aimX = p.dir || 1; aimY = 0; }
  }
  state.socket.emit('player:input', {
    up: state.keys.KeyW || state.keys.ArrowUp,
    down: state.keys.KeyS || state.keys.ArrowDown,
    left: state.keys.KeyA || state.keys.ArrowLeft,
    right: state.keys.KeyD || state.keys.ArrowRight,
    attack: state.keys.KeyJ || state.mouse.down,
    skill: state.keys.KeyK || state.mouse.right,
    dash: state.keys.KeyL || state.keys.ShiftLeft || state.keys.ShiftRight,
    interact: state.keys.KeyE,
    aimX, aimY
  });
}

function updateHud() {
  const p = currentPlayer();
  if (!p || !state.game) return;
  $('hudName').textContent = `${p.username} · Nivel ${p.level}`;
  $('hpBar').style.width = `${Math.max(0, p.hp / p.maxHp * 100)}%`;
  $('hpText').textContent = `${Math.max(0, Math.floor(p.hp))}/${Math.floor(p.maxHp)} HP`;
  $('energyBar').style.width = `${Math.max(0, p.energy / p.maxEnergy * 100)}%`;
  $('energyText').textContent = `${Math.floor(p.energy)} energía`;
  $('hudStats').innerHTML = `Oro ${p.gold} · Pociones ${p.potions} · Dash ${p.cooldowns.dash.toFixed(1)} · Skill ${p.cooldowns.skill.toFixed(1)}`;
  $('roomHud').innerHTML = `<b>${escapeHtml(state.game.room.name)}</b> · Oleada ${state.game.room.wave} · ${state.game.room.pvp ? 'PvP ON' : 'Coop'}`;
  $('roomRank').innerHTML = state.game.leaderboard.map((r,i)=>`<div class="rankRow"><span>#${i+1}</span><b>${escapeHtml(r.username)}</b><span>${r.score}</span></div>`).join('');
}

function draw() {
  requestAnimationFrame(draw);
  if (!screens.game.classList.contains('active') || !state.game) {
    drawIdleBackground();
    return;
  }
  sendInput();
  const p = currentPlayer();
  const w = innerWidth, h = innerHeight;
  if (p) {
    state.camera.x += (p.x - w/2 - state.camera.x) * 0.13;
    state.camera.y += (p.y - h/2 - state.camera.y) * 0.13;
  }
  let shakeX = 0, shakeY = 0;
  if (state.camera.shake > 0) {
    shakeX = (Math.random() - .5) * state.camera.shake;
    shakeY = (Math.random() - .5) * state.camera.shake;
    state.camera.shake *= .88;
    if (state.camera.shake < .3) state.camera.shake = 0;
  }
  ctx.clearRect(0,0,w,h);
  ctx.save();
  ctx.translate(-state.camera.x + shakeX, -state.camera.y + shakeY);
  drawMap(state.game.room.width, state.game.room.height);
  drawItems(state.game.items);
  drawProjectiles(state.game.projectiles);
  drawEnemies(state.game.enemies);
  if (state.game.boss) drawBoss(state.game.boss);
  drawPlayers(state.game.players);
  if (state.particles) drawParticles(state.game.particles);
  ctx.restore();
  drawMinimap();
  drawCooldowns();
}

function drawIdleBackground() {
  const w = innerWidth, h = innerHeight;
  ctx.clearRect(0,0,w,h);
  const g = ctx.createRadialGradient(w*.5,h*.45,50,w*.5,h*.5,w*.8);
  g.addColorStop(0,'rgba(85,231,255,.16)'); g.addColorStop(.45,'rgba(255,90,219,.07)'); g.addColorStop(1,'rgba(4,6,16,1)');
  ctx.fillStyle = g; ctx.fillRect(0,0,w,h);
}

function drawMap(width, height) {
  const q = state.quality;
  const grd = ctx.createLinearGradient(0,0,width,height);
  grd.addColorStop(0,'#0b1430'); grd.addColorStop(.55,'#161737'); grd.addColorStop(1,'#09111f');
  ctx.fillStyle = grd; ctx.fillRect(0,0,width,height);
  ctx.strokeStyle = 'rgba(85,231,255,.08)';
  ctx.lineWidth = 1;
  const grid = q === 'low' ? 160 : 96;
  for (let x=0; x<width; x+=grid) { ctx.beginPath(); ctx.moveTo(x,0); ctx.lineTo(x,height); ctx.stroke(); }
  for (let y=0; y<height; y+=grid) { ctx.beginPath(); ctx.moveTo(0,y); ctx.lineTo(width,y); ctx.stroke(); }
  // arena borders
  ctx.strokeStyle = 'rgba(85,231,255,.35)'; ctx.lineWidth = 8; ctx.strokeRect(22,22,width-44,height-44);
  ctx.strokeStyle = 'rgba(255,90,219,.18)'; ctx.lineWidth = 2; ctx.strokeRect(58,58,width-116,height-116);
  if (q !== 'low') {
    const lamps = [[180,180],[width-180,180],[180,height-180],[width-180,height-180],[width/2,120],[width/2,height-120]];
    for (const [x,y] of lamps) {
      const glow = ctx.createRadialGradient(x,y,5,x,y,190);
      glow.addColorStop(0,'rgba(85,231,255,.23)'); glow.addColorStop(1,'rgba(85,231,255,0)');
      ctx.fillStyle = glow; ctx.fillRect(x-200,y-200,400,400);
      ctx.fillStyle = '#62f1ff'; roundRect(x-11,y-11,22,22,7,true);
    }
  }
  // central rune
  ctx.save(); ctx.translate(width/2,height/2); ctx.rotate(performance.now()/9000);
  ctx.strokeStyle='rgba(255,90,219,.22)'; ctx.lineWidth=5;
  for(let r=140;r<330;r+=58){ctx.beginPath();ctx.arc(0,0,r,0,Math.PI*2);ctx.stroke();}
  for(let i=0;i<8;i++){ctx.rotate(Math.PI/4);ctx.beginPath();ctx.moveTo(80,0);ctx.lineTo(360,0);ctx.stroke();}
  ctx.restore();
}

function drawPlayers(players) {
  for (const p of players) {
    ctx.save(); ctx.translate(p.x,p.y);
    if (!p.alive) ctx.globalAlpha=.38;
    const isMe = p.id === state.playerId;
    const glow = ctx.createRadialGradient(0,0,5,0,0,52);
    glow.addColorStop(0,isMe?'rgba(85,231,255,.45)':'rgba(255,90,219,.33)'); glow.addColorStop(1,'rgba(0,0,0,0)');
    ctx.fillStyle=glow; ctx.fillRect(-60,-60,120,120);
    ctx.fillStyle = isMe ? '#58edff' : '#ff72df';
    ctx.beginPath(); ctx.arc(0,0,22,0,Math.PI*2); ctx.fill();
    ctx.fillStyle = '#07111d'; ctx.beginPath(); ctx.arc(p.dir*7,-5,4,0,Math.PI*2); ctx.fill();
    ctx.strokeStyle='rgba(255,255,255,.85)'; ctx.lineWidth=5; ctx.beginPath(); ctx.moveTo(p.dir*14,8); ctx.lineTo(p.dir*37,12); ctx.stroke();
    ctx.restore();
    drawHealthBar(p.x-32,p.y-48,64,7,p.hp,p.maxHp);
    drawName(p.username + ' Nv.' + p.level, p.x, p.y-59, p.id === state.playerId ? '#55e7ff' : '#fff');
  }
}

function drawEnemies(enemies) {
  for (const e of enemies) {
    ctx.save(); ctx.translate(e.x,e.y);
    ctx.fillStyle=e.color || '#73ff9c';
    ctx.shadowColor=e.color || '#73ff9c'; ctx.shadowBlur=14;
    if (e.type === 'brute') { roundRect(-e.radius,-e.radius,e.radius*2,e.radius*2,10,true); }
    else if (e.type === 'wraith') { ctx.beginPath(); ctx.moveTo(0,-e.radius); ctx.lineTo(e.radius,e.radius*.7); ctx.lineTo(-e.radius,e.radius*.7); ctx.closePath(); ctx.fill(); }
    else { ctx.beginPath(); ctx.arc(0,0,e.radius,0,Math.PI*2); ctx.fill(); }
    ctx.shadowBlur=0; ctx.fillStyle='#061018'; ctx.beginPath(); ctx.arc(-7,-4,3,0,Math.PI*2); ctx.arc(7,-4,3,0,Math.PI*2); ctx.fill();
    ctx.restore();
    drawHealthBar(e.x-e.radius,e.y-e.radius-14,e.radius*2,5,e.hp,e.maxHp);
  }
}

function drawBoss(b) {
  ctx.save(); ctx.translate(b.x,b.y);
  const pulse = 1 + Math.sin(performance.now()/140)*.04;
  ctx.scale(pulse,pulse);
  const glow = ctx.createRadialGradient(0,0,20,0,0,170);
  glow.addColorStop(0,'rgba(255,57,96,.36)'); glow.addColorStop(1,'rgba(255,57,96,0)'); ctx.fillStyle=glow; ctx.fillRect(-190,-190,380,380);
  ctx.fillStyle = b.phase === 2 ? '#ff335e' : '#8d6bff';
  ctx.shadowColor = ctx.fillStyle; ctx.shadowBlur=32;
  ctx.beginPath();
  for(let i=0;i<10;i++){const a=i*Math.PI*2/10; const r=i%2?b.radius*.82:b.radius*1.18; ctx.lineTo(Math.cos(a)*r,Math.sin(a)*r);}
  ctx.closePath(); ctx.fill();
  ctx.shadowBlur=0; ctx.fillStyle='#fff'; ctx.beginPath(); ctx.arc(-22,-12,7,0,Math.PI*2); ctx.arc(22,-12,7,0,Math.PI*2); ctx.fill();
  ctx.restore();
  drawHealthBar(b.x-110,b.y-b.radius-36,220,12,b.hp,b.maxHp,'#ff335e');
  drawName(b.type + ' · Fase ' + b.phase,b.x,b.y-b.radius-52,'#ffb3c4');
}

function drawItems(items) {
  for (const it of items) {
    ctx.save(); ctx.translate(it.x,it.y);
    const bob = Math.sin(performance.now()/220 + it.x)*4;
    ctx.translate(0,bob);
    if (it.kind === 'gold') { ctx.fillStyle='#ffd166'; ctx.beginPath(); ctx.arc(0,0,11,0,Math.PI*2); ctx.fill(); ctx.fillStyle='#5a3a00'; ctx.fillText('$',-4,5); }
    if (it.kind === 'potion') { ctx.fillStyle='#ff5577'; roundRect(-9,-12,18,24,6,true); ctx.fillStyle='#fff'; ctx.fillRect(-4,-17,8,6); }
    if (it.kind === 'shard') { ctx.fillStyle='#55e7ff'; ctx.beginPath(); ctx.moveTo(0,-15); ctx.lineTo(12,0); ctx.lineTo(0,15); ctx.lineTo(-12,0); ctx.closePath(); ctx.fill(); }
    if (it.kind === 'chest') { ctx.fillStyle='#8b5a2b'; roundRect(-18,-12,36,24,5,true); ctx.strokeStyle='#ffd166'; ctx.strokeRect(-18,-3,36,9); }
    ctx.restore();
  }
}

function drawProjectiles(projectiles) {
  for (const pr of projectiles) {
    ctx.save(); ctx.translate(pr.x,pr.y);
    const c = pr.hostile ? '#ff335e' : pr.kind === 'nova' ? '#ff5adb' : '#55e7ff';
    const glow = ctx.createRadialGradient(0,0,0,0,0,pr.radius*2.5);
    glow.addColorStop(0,c); glow.addColorStop(1,'rgba(0,0,0,0)');
    ctx.fillStyle=glow; ctx.fillRect(-pr.radius*3,-pr.radius*3,pr.radius*6,pr.radius*6);
    ctx.fillStyle=c; ctx.beginPath(); ctx.arc(0,0,pr.radius,0,Math.PI*2); ctx.fill();
    ctx.restore();
  }
}

function drawParticles(particles) {
  if (state.quality === 'low') return;
  for (const pt of particles) {
    ctx.save(); ctx.globalAlpha = Math.max(0, Math.min(1, pt.ttl*2)); ctx.translate(pt.x,pt.y);
    if (pt.kind === 'slash') { ctx.strokeStyle='#fff'; ctx.lineWidth=5; ctx.beginPath(); ctx.arc(0,0,42,-.8,.8); ctx.stroke(); }
    else if (pt.kind === 'dash') { ctx.strokeStyle='rgba(85,231,255,.55)'; ctx.lineWidth=3; for(let i=0;i<5;i++){ctx.beginPath();ctx.arc(0,0,18+i*8,0,Math.PI*2);ctx.stroke();} }
    else { ctx.fillStyle=pt.kind==='bossHit'?'#ff5577':'#55e7ff'; ctx.beginPath(); ctx.arc(0,0,32*(pt.ttl+.1),0,Math.PI*2); ctx.fill(); }
    ctx.restore();
  }
}

function drawHealthBar(x,y,w,h,val,max,color='#6cff9a') {
  ctx.fillStyle='rgba(0,0,0,.55)'; roundRect(x,y,w,h,h/2,true);
  ctx.fillStyle=color; roundRect(x,y,Math.max(0,w*(val/max)),h,h/2,true);
  ctx.strokeStyle='rgba(255,255,255,.2)'; ctx.strokeRect(x,y,w,h);
}
function drawName(text,x,y,color='#fff') { ctx.font='12px Segoe UI, Arial'; ctx.textAlign='center'; ctx.fillStyle='rgba(0,0,0,.55)'; ctx.fillText(text,x+1,y+1); ctx.fillStyle=color; ctx.fillText(text,x,y); }
function roundRect(x,y,w,h,r,fill){ctx.beginPath();ctx.moveTo(x+r,y);ctx.arcTo(x+w,y,x+w,y+h,r);ctx.arcTo(x+w,y+h,x,y+h,r);ctx.arcTo(x,y+h,x,y,r);ctx.arcTo(x,y,x+w,y,r); if(fill)ctx.fill();else ctx.stroke();}

function drawMinimap() {
  if (!state.game || state.quality === 'low') return;
  const mw=170,mh=110,x=18,y=innerHeight-mh-18;
  ctx.save(); ctx.fillStyle='rgba(7,11,26,.65)'; roundRect(x,y,mw,mh,14,true); ctx.strokeStyle='rgba(85,231,255,.25)'; ctx.stroke();
  const sx=mw/state.game.room.width, sy=mh/state.game.room.height;
  for(const e of state.game.enemies){ctx.fillStyle='#73ff9c'; ctx.fillRect(x+e.x*sx-1,y+e.y*sy-1,3,3)}
  if(state.game.boss){ctx.fillStyle='#ff335e'; ctx.fillRect(x+state.game.boss.x*sx-3,y+state.game.boss.y*sy-3,6,6)}
  for(const p of state.game.players){ctx.fillStyle=p.id===state.playerId?'#55e7ff':'#ff5adb'; ctx.fillRect(x+p.x*sx-2,y+p.y*sy-2,4,4)}
  ctx.restore();
}

function drawCooldowns(){
  const p=currentPlayer(); if(!p) return;
  const boxes=[['J',p.cooldowns.attack,.38],['K',p.cooldowns.skill,2.3],['L',p.cooldowns.dash,1.05],['R',p.cooldowns.potion,1.5]];
  const size=48,gap=10,start=innerWidth/2-(boxes.length*(size+gap)-gap)/2;
  boxes.forEach(([key,cd,max],i)=>{const x=start+i*(size+gap),y=innerHeight-74; ctx.fillStyle='rgba(7,11,26,.72)'; roundRect(x,y,size,size,13,true); ctx.strokeStyle='rgba(85,231,255,.25)'; ctx.stroke(); ctx.fillStyle='#fff'; ctx.font='bold 18px Segoe UI'; ctx.textAlign='center'; ctx.fillText(key,x+size/2,y+30); if(cd>0){ctx.fillStyle='rgba(255,85,119,.55)'; const h=size*Math.min(1,cd/max); roundRect(x,y+size-h,size,h,13,true); ctx.fillStyle='#fff'; ctx.font='12px Segoe UI'; ctx.fillText(cd.toFixed(1),x+size/2,y+18)}})
}

function playAmbient() {
  const vol = Number($('ambientVolume').value) / 100;
  if (vol <= 0) return;
  if (!state.audioCtx) state.audioCtx = new (window.AudioContext || window.webkitAudioContext)();
  if (state.ambient) return;
  const ctxA = state.audioCtx;
  const osc = ctxA.createOscillator();
  const gain = ctxA.createGain();
  osc.type='sine'; osc.frequency.value=74; gain.gain.value=vol*.03; osc.connect(gain); gain.connect(ctxA.destination); osc.start();
  state.ambient={osc,gain};
}
function setAmbientVolume(){ if(state.ambient) state.ambient.gain.gain.value=Number($('ambientVolume').value)/100*.03; }
function beep(freq=440,dur=.05){
  try{ if(!state.audioCtx) return; const o=state.audioCtx.createOscillator(); const g=state.audioCtx.createGain(); o.frequency.value=freq; o.type='square'; g.gain.value=.025; o.connect(g); g.connect(state.audioCtx.destination); o.start(); g.gain.exponentialRampToValueAtTime(.0001,state.audioCtx.currentTime+dur); o.stop(state.audioCtx.currentTime+dur); }catch{}
}

// Events UI
$('loginForm').addEventListener('submit', async e => { e.preventDefault(); try { await login($('loginUser').value, $('loginPass').value); } catch(err) { setAuthMsg(err.message); } });
$('registerForm').addEventListener('submit', async e => { e.preventDefault(); try { await register($('regUser').value, $('regPass').value); } catch(err) { setAuthMsg(err.message); } });
$('logoutBtn').addEventListener('click', disconnect);
$('refreshBtn').addEventListener('click', () => { state.socket?.emit('rooms:refresh'); refreshLeaderboard(); });
$('createRoomBtn').addEventListener('click', () => createRoom(false));
$('quickRoomBtn').addEventListener('click', () => createRoom(true));
$('addFriendBtn').addEventListener('click', async () => { try { const r=await api('/api/friends/request','POST',{username:$('friendName').value}); toast(r.message || 'Solicitud enviada'); $('friendName').value=''; } catch(e){ toast(e.message); } });
$('leaveGameBtn').addEventListener('click', () => { state.socket?.emit('room:leave'); state.room=null; state.game=null; showScreen('lobby'); refreshLeaderboard(); });
$('spawnBossBtn').addEventListener('click', () => state.socket?.emit('game:spawnBoss'));
$('fullscreenBtn').addEventListener('click', () => document.documentElement.requestFullscreen?.());
$('sendChatBtn').addEventListener('click', sendChat);
$('chatInput').addEventListener('keydown', e => { if (e.key === 'Enter') sendChat(); });
$('graphicsQuality').addEventListener('change', e => { state.quality=e.target.value; localStorage.setItem('nb_quality',state.quality); });
$('particlesToggle').addEventListener('change', e => { state.particles=e.target.checked; localStorage.setItem('nb_particles',state.particles); });
$('shakeToggle').addEventListener('change', e => { state.shake=e.target.checked; localStorage.setItem('nb_shake',state.shake); });
$('ambientVolume').addEventListener('input', setAmbientVolume);

addEventListener('keydown', e => {
  if (['Space','ArrowUp','ArrowDown','ArrowLeft','ArrowRight'].includes(e.code)) e.preventDefault();
  state.keys[e.code]=true;
  if (e.code === 'KeyR') state.socket?.emit('player:usePotion');
  if (e.code === 'Enter' && screens.game.classList.contains('active')) $('chatInput').focus();
});
addEventListener('keyup', e => state.keys[e.code]=false);
canvas.addEventListener('mousemove', e => { state.mouse.x=e.clientX; state.mouse.y=e.clientY; });
canvas.addEventListener('mousedown', e => { if(e.button===0) state.mouse.down=true; if(e.button===2) state.mouse.right=true; state.audioCtx ||= new (window.AudioContext || window.webkitAudioContext)(); });
addEventListener('mouseup', e => { if(e.button===0) state.mouse.down=false; if(e.button===2) state.mouse.right=false; });
canvas.addEventListener('contextmenu', e => e.preventDefault());

boot();
