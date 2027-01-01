(() => {
  const SYNC = {
    role: 'none',        // 'host' | 'join' | 'none'
    myId: '',
    roomMatchIdx: 0,
    moves: {},           // { [matchIdx]: { [peerId]: skillIdx } }
    standings: null,
    paused: false,
    hookedConns: new WeakSet()
  };

  function bar(text, bg = '#0f172a') {
    let el = document.getElementById('pbNetBar');
    if (!el) {
      el = document.createElement('div');
      el.id = 'pbNetBar';
      el.style.cssText = 'position:sticky;top:0;z-index:9999;padding:8px 12px;font-size:13px;font-weight:700;text-align:center;color:#fff;';
      document.body.prepend(el);
    }
    el.textContent = text;
    el.style.background = bg;
  }

  function lockSkills(locked, msg) {
    document.querySelectorAll('button').forEach(b => {
      const t = (b.textContent || '').trim();
      if (/✊|🖐️|✌️|ATK|DEF|SPE|重擊|護盾|閃電|拳/.test(t)) {
        b.disabled = locked;
        b.style.opacity = locked ? '0.45' : '1';
        b.style.pointerEvents = locked ? 'none' : 'auto';
      }
    });
    if (msg) bar(msg, SYNC.paused ? '#b45309' : '#1e293b');
  }

  function getHostConns() {
    return Array.isArray(window.hostConns) ? window.hostConns.filter(c => c && c.open) : [];
  }

  function getJoinConn() {
    return (window.conn && window.conn.open) ? window.conn : null;
  }

  function sendHost(pkt) {
    getHostConns().forEach(c => c.send(pkt));
  }

  function sendJoin(pkt) {
    const c = getJoinConn();
    if (c) c.send(pkt);
  }

  function calcOutcome(aSkill, bSkill) {
    // ATK > SPE, DEF > ATK, SPE > DEF
    if (aSkill === bSkill) return 'draw';
    if ((aSkill === 'ATK' && bSkill === 'SPE') ||
        (aSkill === 'DEF' && bSkill === 'ATK') ||
        (aSkill === 'SPE' && bSkill === 'DEF')) return 'p1';
    return 'p2';
  }

  function ensureStandings(roster) {
    const s = {};
    (roster || []).forEach(k => {
      s[k] = { played: 0, w: 0, d: 0, l: 0, pts: 0 };
    });
    return s;
  }

  function applyResultToStandings(s, p1Key, p2Key, outcome) {
    if (!s[p1Key]) s[p1Key] = { played: 0, w: 0, d: 0, l: 0, pts: 0 };
    if (!s[p2Key]) s[p2Key] = { played: 0, w: 0, d: 0, l: 0, pts: 0 };
    s[p1Key].played++;
    s[p2Key].played++;
    if (outcome === 'p1') { s[p1Key].w++; s[p1Key].pts += 3; s[p2Key].l++; }
    else if (outcome === 'p2') { s[p2Key].w++; s[p2Key].pts += 3; s[p1Key].l++; }
    else { s[p1Key].d++; s[p2Key].d++; s[p1Key].pts += 1; s[p2Key].pts += 1; }
  }

  function syncUI(standings, matchIdx) {
    window.standings = standings;
    if (typeof matchIdx === 'number') window.matchIdx = matchIdx;
    if (typeof window.renderTable === 'function') {
      try { window.renderTable('tableBody'); } catch (_) {}
    }
  }

  function hostBroadcastState(type, extra = {}) {
    const pkt = Object.assign({
      type,
      matchIdx: SYNC.roomMatchIdx,
      standings: SYNC.standings,
      paused: SYNC.paused
    }, extra);
    sendHost(pkt);
    applyPacket(pkt);
  }

  function hostReceiveMove(fromPeerId, matchIdx, skillIdx) {
    if (SYNC.role !== 'host' || SYNC.paused) return;
    const sched = window.schedule || [];
    const m = sched[matchIdx];
    if (!m) return;

    const p1Peer = m.p1PeerId || SYNC.myId;
    const p2Peer = m.p2PeerId || (getHostConns()[0] && getHostConns()[0].peer) || SYNC.myId;

    SYNC.moves[matchIdx] = SYNC.moves[matchIdx] || {};
    if (SYNC.moves[matchIdx][fromPeerId] !== undefined) return;
    SYNC.moves[matchIdx][fromPeerId] = skillIdx;

    const move1 = SYNC.moves[matchIdx][p1Peer];
    const move2 = SYNC.moves[matchIdx][p2Peer];
    if (move1 === undefined || move2 === undefined) {
      lockSkills(true, '等緊對手出招…');
      return;
    }

    const chars = window.CHARS || {};
    const t1 = chars[m.meKey]?.skills?.[move1]?.type || 'ATK';
    const t2 = chars[m.oppKey]?.skills?.[move2]?.type || 'ATK';
    const outcome = calcOutcome(t1, t2);

    applyResultToStandings(SYNC.standings, m.meKey, m.oppKey, outcome);
    const nextIdx = matchIdx + 1;

    hostBroadcastState('SYNC_RESULT', {
      matchIdx,
      nextIdx,
      move1,
      move2,
      outcome
    });

    SYNC.roomMatchIdx = nextIdx;
  }

  function applyPacket(pkt) {
    if (!pkt || !pkt.type) return;

    if (pkt.type === 'SYNC_INIT') {
      SYNC.roomMatchIdx = 0;
      SYNC.moves = {};
      SYNC.paused = false;
      SYNC.standings = pkt.standings;
      window.schedule = pkt.schedule;
      syncUI(pkt.standings, 0);
      lockSkills(false, '已同步開局（房主裁判）');
    } else if (pkt.type === 'SYNC_RESULT') {
      SYNC.standings = pkt.standings;
      SYNC.roomMatchIdx = pkt.nextIdx;
      syncUI(pkt.standings, pkt.nextIdx);
      lockSkills(false, `第 ${pkt.matchIdx + 1} 場已同步結算`);
    } else if (pkt.type === 'SYNC_PAUSE') {
      SYNC.paused = true;
      lockSkills(true, pkt.reason || '對手斷線，已暫停計分');
    } else if (pkt.type === 'SYNC_MOVE') {
      if (SYNC.role === 'host') {
        hostReceiveMove(pkt.fromPeerId, pkt.matchIdx, pkt.skillIdx);
      }
    }
  }

  function bindConn(conn, role) {
    if (!conn || SYNC.hookedConns.has(conn)) return;
    SYNC.hookedConns.add(conn);
    conn.on('data', data => {
      if (data && typeof data.type === 'string' && data.type.startsWith('SYNC_')) {
        applyPacket(data);
      }
    });
    conn.on('close', () => {
      SYNC.paused = true;
      if (role === 'host') {
        hostBroadcastState('SYNC_PAUSE', { reason: '有玩家斷線，已暫停計分' });
      } else {
        lockSkills(true, '與房主斷線，已暫停計分');
      }
    });
  }

  setInterval(() => {
    const p = window.peer;
    if (p && p.id) SYNC.myId = p.id;
    const hConns = getHostConns();
    if (hConns.length) {
      SYNC.role = 'host';
      hConns.forEach(c => bindConn(c, 'host'));
    } else if (getJoinConn()) {
      SYNC.role = 'join';
      bindConn(getJoinConn(), 'join');
    }
  }, 500);

  window.PB_SYNC = {
    hostStart(roster, schedule) {
      SYNC.role = 'host';
      const standings = ensureStandings(roster);
      hostBroadcastState('SYNC_INIT', { roster, schedule, standings });
    },
    submitSkill(skillIdx) {
      if (SYNC.paused) return;
      const idx = Number(window.matchIdx || SYNC.roomMatchIdx || 0);
      lockSkills(true, '等緊對手出招…');
      const myPeerId = SYNC.myId || (SYNC.role === 'host' ? 'HOST' : 'JOIN');
      if (SYNC.role === 'host') {
        hostReceiveMove(myPeerId, idx, skillIdx);
      } else if (SYNC.role === 'join') {
        sendJoin({ type: 'SYNC_MOVE', fromPeerId: myPeerId, matchIdx: idx, skillIdx });
      } else {
        // 未真正連線時唔死鎖，交返原本本地流程
        lockSkills(false, '未連線，本地模式');
      }
    }
  };
})();
