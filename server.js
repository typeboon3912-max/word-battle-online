const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const crypto = require('crypto');

const app = express();
const server = http.createServer(app);
const io = new Server(server, { cors: { origin: true } });
const PORT = process.env.PORT || 3000;
app.use(express.static('public'));

const QUESTIONS = [
  ['「慎重」の意味に最も近いものは？',['注意深い','すばやい','気が短い','遠慮がない'],0],
  ['「異口同音」の意味は？',['別々の場所で話すこと','多くの人が同じことを言うこと','大声で話すこと','交互に話すこと'],1],
  ['「釈然としない」の意味は？',['すっきりしない','とても楽しい','納得して安心する','急に驚く'],0],
  ['「増加」の対義語は？',['拡大','上昇','減少','成長'],2],
  ['「臨機応変」の意味として正しいものは？',['計画を変えないこと','状況に応じて適切に対応すること','人の意見に従うこと','時間をかけて準備すること'],1],
  ['「おろそかにする」の意味は？',['大切に扱う','いい加減に扱う','細かく調べる','先に延ばす'],1],
  ['「快諾」の意味は？',['喜んで引き受けること','強く断ること','迷って決められないこと','条件をつけること'],0],
  ['「前代未聞」の意味は？',['昔からよくあること','聞いたことがないほど珍しいこと','誰もが知っていること','何度も繰り返すこと'],1],
  ['「懸命」の意味は？',['いいかげん','一生けんめい','気まぐれ','消極的'],1],
  ['「悠々自適」の意味は？',['忙しく働き続けること','他人を助け続けること','世間のわずらわしさを離れ、心静かに暮らすこと','遠くへ旅をすること'],2],
  ['「抽象的」の反対に近い言葉は？',['具体的','一般的','感覚的','概念的'],0],
  ['「看過する」の意味は？',['見逃す・見過ごす','詳しく観察する','注意して知らせる','見つけ出す'],0],
  ['「踏襲」の意味は？',['新しい方法を考える','前のやり方を受け継ぐ','失敗を認める','順番を入れ替える'],1],
  ['「矛盾」の意味は？',['つじつまが合わないこと','話が長いこと','意見が一致すること','物事が複雑なこと'],0],
  ['「温故知新」の意味は？',['古いものを捨てて新しくする','昔のことを学び、そこから新しい知識を得る','新しいものだけを大切にする','経験せずに判断する'],1]
];
const rooms = new Map();
const timers = new Map();
const cleanName = s => String(s || '').trim().replace(/[<>]/g,'').slice(0,12) || '挑戦者';
const code = () => crypto.randomBytes(3).toString('hex').toUpperCase();
function publicRoom(r) {
  return { code:r.code, host:r.players[0]?.name || '対戦者', players:r.players.length, status:r.status, spectators:r.spectators.size, question:r.q + 1 };
}
function lobbyList() {
  return [...rooms.values()].filter(r => r.status !== 'finished').map(publicRoom).sort((a,b)=>a.status.localeCompare(b.status));
}
function broadcastLobby() { io.emit('lobby:list', lobbyList()); }
function publicState(r) {
  const hide = r.q >= 9 && r.status !== 'finished';
  const q = r.q < QUESTIONS.length ? QUESTIONS[r.q] : null;
  return {
    code:r.code, status:r.status, players:r.players.map(p=>({name:p.name,connected:!!io.sockets.sockets.get(p.id)})),
    scores:r.players.map(p=>hide ? null : p.score), q:r.q, total:15,
    question:q ? {text:q[0], choices:q[1]} : null,
    answers:r.players.map(p=>p.answer ? true : false),
    remainingMs:r.deadline ? Math.max(0,r.deadline-Date.now()) : null,
    winner:r.status==='finished' ? (r.players[0].score===r.players[1].score ? '引き分け！' : r.players[0].score>r.players[1].score ? r.players[0].name : r.players[1].name) : null,
    finalScores:r.status==='finished' ? r.players.map(p=>p.score) : null
  };
}
function emitRoom(r) { io.to(r.code).emit('room:state', publicState(r)); }
function clearRoomTimer(r) { const t=timers.get(r.code); if(t) clearTimeout(t); timers.delete(r.code); }
function beginQuestion(r) {
  if (r.q >= QUESTIONS.length) return finishRoom(r);
  r.status='playing'; r.startedAt=Date.now(); r.deadline=r.startedAt+10000;
  r.players.forEach(p=>p.answer=null);
  emitRoom(r); broadcastLobby();
  const t=setTimeout(()=>advanceQuestion(r),10000);
  timers.set(r.code,t);
}
function advanceQuestion(r) {
  if (!rooms.has(r.code) || r.status!=='playing') return;
  clearRoomTimer(r);
  r.q++;
  if(r.q>=QUESTIONS.length) return finishRoom(r);
  beginQuestion(r);
}
function finishRoom(r) {
  clearRoomTimer(r); r.status='finished'; r.deadline=null;
  emitRoom(r); broadcastLobby();
}
function removeSocketFromRoom(socket, room) {
  if (!room) return;
  room.spectators.delete(socket.id);
  const idx=room.players.findIndex(p=>p.id===socket.id);
  if(idx>=0) {
    room.players.splice(idx,1);
    room.players.forEach((p,i)=>{const peer=io.sockets.sockets.get(p.id);if(peer){peer.data.playerIndex=i;io.to(p.id).emit('room:identity',{playerIndex:i});}});
    if(room.status==='playing') { finishRoom(room); }
    else if(room.players.length===0 && room.spectators.size===0) { rooms.delete(room.code); }
  }
  socket.leave(room.code);
  if(rooms.has(room.code)) { emitRoom(room); }
  broadcastLobby();
}
io.on('connection', socket => {
  socket.emit('lobby:list', lobbyList());
  socket.on('lobby:refresh',()=>socket.emit('lobby:list',lobbyList()));
  socket.on('room:create', ({name}={}) => {
    if(socket.data.room) removeSocketFromRoom(socket, rooms.get(socket.data.room));
    let c; do { c=code(); } while(rooms.has(c));
    const r={code:c,players:[{id:socket.id,name:cleanName(name),score:0,answer:null}],spectators:new Set(),status:'waiting',q:0,startedAt:null,deadline:null};
    rooms.set(c,r); socket.data.room=c; socket.join(c);
    socket.data.playerIndex=0; socket.data.role='player'; socket.emit('room:created',{code:c,playerIndex:0}); emitRoom(r); broadcastLobby();
  });
  socket.on('room:join', ({code:c,name}={}) => {
    c=String(c||'').toUpperCase(); const r=rooms.get(c);
    if(!r) return socket.emit('app:error','そのルームは見つかりません。');
    if(r.status!=='waiting' || r.players.length>=2) return socket.emit('app:error','このルームは参加受付を終了しています。観戦で参加してください。');
    if(socket.data.room) removeSocketFromRoom(socket,rooms.get(socket.data.room));
    r.players.push({id:socket.id,name:cleanName(name),score:0,answer:null}); socket.data.room=c; socket.data.role='player'; socket.data.playerIndex=1; socket.join(c);
    emitRoom(r); broadcastLobby(); socket.emit('room:joined',{role:'player',code:c,playerIndex:1});
  });
  socket.on('room:watch', ({code:c}={}) => {
    c=String(c||'').toUpperCase(); const r=rooms.get(c);
    if(!r) return socket.emit('app:error','そのルームは見つかりません。');
    if(socket.data.room) removeSocketFromRoom(socket,rooms.get(socket.data.room));
    r.spectators.add(socket.id); socket.data.room=c; socket.data.role='spectator'; socket.data.playerIndex=null; socket.join(c);
    socket.emit('room:joined',{role:'spectator',code:c}); emitRoom(r); broadcastLobby();
  });
  socket.on('room:start',()=>{
    const r=rooms.get(socket.data.room);
    if(!r || r.players[0]?.id!==socket.id) return socket.emit('app:error','ルーム作成者のみ開始できます。');
    if(r.players.length!==2 || r.status!=='waiting') return socket.emit('app:error','対戦者が2人そろってから開始してください。');
    r.players.forEach(p=>p.score=0); r.q=0; beginQuestion(r);
  });
  socket.on('game:answer', ({choice}={})=>{
    const r=rooms.get(socket.data.room); if(!r || r.status!=='playing') return;
    const p=r.players.find(x=>x.id===socket.id); if(!p || p.answer) return;
    const n=Number(choice); if(!Number.isInteger(n)||n<0||n>3) return;
    const elapsed=Math.max(0,(Date.now()-r.startedAt)/1000);
    const correct=n===QUESTIONS[r.q][2];
    const points=correct ? 100+Math.max(0,Math.round((10-Math.min(elapsed,10))*2)) : 0;
    p.answer={choice:n,correct,points,elapsed}; p.score+=points;
    emitRoom(r);
    if(r.players.every(x=>x.answer)) {
      clearRoomTimer(r); const t=setTimeout(()=>advanceQuestion(r),1400); timers.set(r.code,t);
    }
  });
  socket.on('room:leave',()=>{const r=rooms.get(socket.data.room); removeSocketFromRoom(socket,r); socket.data.room=null;});
  socket.on('disconnect',()=>{const r=rooms.get(socket.data.room); removeSocketFromRoom(socket,r);});
});

server.listen(PORT,()=>console.log(`Word Battle listening on ${PORT}`));
