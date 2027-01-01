(() => {
  const PB_NET = {
    isHost: false,
    myId: '',
    hostConn: null,
    conns: [],
    players: [],     // [{ peerId, name, charKey, isHost }]
    schedule: [],    // [{ p1Char, p2Char, p1PeerId, p2PeerId }]
    matchIndex: 0,
    moves: {},       // { [matchIndex]: { [peerId]: skillIdx } }
    standings: {},
    paused: false,
    statusText: '未連線'
  };

  function setStatus(msg, isPause = false) {
    PB_NET.paused = isPause;
    PB_NET.statusText = msg;
    let bar = document.getElementById('pbNetBar');
    if (!bar) {
      bar = document.createElement('div');
      bar.id = 'pbNetBar';
      bar.style.cssText = 'position:sticky;top:0;z-index:9999;padding:8px 12px;font-size:13px;font-weight:700;text-align:center;color:#fff;background:#1e293b;';
      document.body.prepend(bar);
    }
    bar.textContent = msg;
    bar.style.background = isPause ? '#b45309' : '#0f172a';
  }

  function lockSkills(locked, label) {
    document.querySelectorAll('button').forEach(btn => {
      const t = (btn.textContent || '').trim();
      if (/ATK|DEF|SPE|✊|🖐️|✌️|出招|攻擊|防禦|速度/.test(t)) {
        btn.disabled = locked;
        btn.style.opacity = locked ? '0.45' : '1';
        btn.style.pointerEvents = locked ? 'none' : 'auto';
      }
    });
    if (label) setStatus(label, PB_NET.paused);
  }

  function sendAll(data) {
    PB_NET.conns.forEach(c => { if (c && c.open) c.send(data); });
  }

  function sendHost(data) {
    if (PB_NET.hostConn && PB_NET.hostConn.open) PB_NET.hostConn.send(data);
  }

  // 房主用：自動將已連線玩家分配做 p1PeerId / p2PeerId
  function buildSchedule(roster, laps) {
    const seats = PB_NET.players.length ? PB_NET.players.map(p => p.peerId) : [PB_NET.myId || 'HOST'];
    const list = [];
    for (let lap = 0; lap < (laps || 1); lap++) {
      for (let i = 0; i < roster.length; i++) {
        for (let j = i + 1; j < roster.length; j++) {
          const p1PeerId = seats[list.length % seats.length];
          const p2PeerId = seats[(list.length + 1) % seats.length] || p1PeerId;
          list.push({ p1Char: roster[i], p2Char: roster[j], p1PeerId, p2PeerId });
        }
      }
    }
    return list;
  }

  function beat(a, b) {
    // ATK(0) > SPE(2), DEF(1) > ATK(0), SPE(2) > DEF(1)
    if (a === b) return 'draw';
    if ((a === 0 && b === 2) || (a === 1 && b === 0) || (a === 2 && b === 1)) return 'p1';
    return 'p2';
  }

  function applyScore(s, p1, p2, res) {
    s[p1] = (s[p1] || 0);
    s[p2] = (s[p2] || 0);
    if (res === 'p1') s[p1] += 3;
    else if (res === 'p2') s[p2] += 3;
    else { s[p1] += 1; s[p2] += 1; }
  }

  function broadcastMatch() {
    const m = PB_NET.schedule[PB_NET.matchIndex];
    if (!m) {
      const done = { type: 'DONE', standings: PB_NET.standings };
      sendAll(done);
      onMsg(done);
      return;
    }
    const onlineIds = new Set([PB_NET.myId, ...PB_NET.conns.filter(c => c.open).map(c => c.peer)]);
    if (!onlineIds.has(m.p1PeerId) || !onlineIds.has(m.p2PeerId)) {
      const pause = { type: 'PAUSE', reason: '對手斷線，已暫停計分' };
      sendAll(pause);
      onMsg(pause);
      return;
    }
    const pkt = { type: 'MATCH', matchIndex: PB_NET.matchIndex, match: m, standings: PB_NET.standings };
    sendAll(pkt);
    onMsg(pkt);
  }

  function hostTakeMove(fromId, matchIndex, skillIdx) {
    if (!PB_NET.isHost || PB_NET.paused || matchIndex !== PB_NET.matchIndex) return;
    const m = PB_NET.schedule[matchIndex];
    if (!m) return;
    PB_NET.moves[matchIndex] = PB_NET.moves[matchIndex] || {};
    if (PB_NET.moves[matchIndex][fromId] !== undefined) return;
    PB_NET.moves[matchIndex][fromId] = skillIdx;

    const a = PB_NET.moves[matchIndex][m.p1PeerId];
    const b = PB_NET.moves[matchIndex][m.p2PeerId];
    if (a === undefined || b === undefined) return;

    const res = beat(a, b);
    applyScore(PB_NET.standings, m.p1Char, m.p2Char, res);
    const nextIdx = matchIndex + 1;
    const pkt = {
      type: 'RESULT',
      matchIndex,
      match: m,
      a, b, res,
      standings: PB_NET.standings,
      nextIdx
    };
    sendAll(pkt);
    onMsg(pkt);
    PB_NET.matchIndex = nextIdx;
    if (nextIdx < PB_NET.schedule.length) {
      setTimeout(broadcastMatch, 900);
    } else {
      const done = { type: 'DONE', standings: PB_NET.standings };
      sendAll(done);
      onMsg(done);
    }
  }

  function onMsg(msg) {
    if (!msg || !msg.type) return;
    if (msg.type === 'START') {
      PB_NET.schedule = msg.schedule;
      PB_NET.standings = msg.standings;
      PB_NET.matchIndex = 0;
      PB_NET.moves = {};
      window.standings = msg.standings;
      broadcastMatch();
    } else if (msg.type === 'MATCH') {
      PB_NET.matchIndex = msg.matchIndex;
      PB_NET.schedule[msg.matchIndex] = msg.match;
      PB_NET.standings = msg.standings;
      window.standings = msg.standings;
      const m = msg.match;
      const mine = (PB_NET.myId === m.p1PeerId || PB_NET.myId === m.p2PeerId);
      lockSkills(!mine, mine ? `第 ${msg.matchIndex + 1} 場：請出招` : '觀戰中：等緊參賽雙方出招…');
    } else if (msg.type === 'MOVE') {
      if (PB_NET.isHost) hostTakeMove(msg.fromId, msg.matchIndex, msg.skillIdx);
    } else if (msg.type === 'RESULT') {
      PB_NET.standings = msg.standings;
      window.standings = msg.standings;
      if (typeof window.renderStandings === 'function') window.renderStandings(msg.standings);
      lockSkills(true, `第 ${msg.matchIndex + 1} 場結算完成（積分已同步）`);
    } else if (msg.type === 'PAUSE') {
      lockSkills(true, msg.reason || '對手斷線，已暫停計分');
    } else if (msg.type === 'DONE') {
      PB_NET.standings = msg.standings;
      window.standings = msg.standings;
      if (typeof window.renderStandings === 'function') window.renderStandings(msg.standings);
      lockSkills(true, '賽程完結，最終積分已同步');
    }
  }

  // 掛接現有 Peer 實例（唔使改舊連線碼）
  const hookTimer = setInterval(() => {
    const peer = window.peer;
    if (!peer || !peer.id) return;
    clearInterval(hookTimer);
    PB_NET.myId = peer.id;

    peer.on('connection', conn => {
      PB_NET.isHost = true;
      PB_NET.conns.push(conn);
      conn.on('data', d => onMsg(d));
      conn.on('close', () => {
        const pause = { type: 'PAUSE', reason: '對手斷線，已暫停計分' };
        sendAll(pause);
        onMsg(pause);
      });
    });

    if (window.conn && window.conn.open) {
      PB_NET.hostConn = window.conn;
      window.conn.on('data', d => onMsg(d));
      window.conn.on('close', () => onMsg({ type: 'PAUSE', reason: '與房主斷線，已暫停計分' }));
    }
  }, 400);

  // 對外簡化 API
  window.PB_NET = {
    state: PB_NET,
    hostStart(roster, laps = 1) {
      PB_NET.isHost = true;
      const standings = {};
      roster.forEach(k => standings[k] = 0);
      const pkt = { type: 'START', schedule: buildSchedule(roster, laps), standings };
      sendAll(pkt);
      onMsg(pkt);
    },
    pickSkill(skillIdx) {
      if (PB_NET.paused) return;
      lockSkills(true, '等緊對手出招…');
      const pkt = { type: 'MOVE', fromId: PB_NET.myId, matchIndex: PB_NET.matchIndex, skillIdx };
      if (PB_NET.isHost) hostTakeMove(PB_NET.myId, PB_NET.matchIndex, skillIdx);
      else sendHost(pkt);
    }
  };
})();
