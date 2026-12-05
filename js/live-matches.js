/**
 * StumpScore — Live Firestore Scorecard Viewer & Real-Time App Ticker
 * Enables anyone to watch a shared match scorecard in any mobile/desktop browser
 * without installing the StumpScore app, and streams current app matches into
 * the top status marquee ticker.
 */

(function () {
  const FIRESTORE_BASE =
    'https://firestore.googleapis.com/v1/projects/cricketscorer-23ee9/databases/(default)/documents';
  const RTDB_BASE = 'https://cricketscorer-23ee9-default-rtdb.firebaseio.com';

  let activeMatchId = null;
  let activeViewerTab = 'scorecard'; // 'scorecard' | 'commentary'
  let activeInningsTab = null; // 1 | 2 | null (auto)
  let matchPollTimer = null;
  let tickerPollTimer = null;
  let cachedTickerMatches = [];
  let currentMatchData = null;

  /* --------------------------------------------------------------------------
     Helpers: Firestore Typed JSON Decoder & Formatting
     -------------------------------------------------------------------------- */
  function escapeHtml(str) {
    if (str === null || str === undefined) return '';
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function decodeFsValue(val) {
    if (!val || typeof val !== 'object') return null;
    if ('nullValue' in val) return null;
    if ('stringValue' in val) return val.stringValue;
    if ('booleanValue' in val) return Boolean(val.booleanValue);
    if ('integerValue' in val) return Number(val.integerValue);
    if ('doubleValue' in val) return Number(val.doubleValue);
    if ('timestampValue' in val) return val.timestampValue;
    if ('arrayValue' in val) {
      const values = val.arrayValue && Array.isArray(val.arrayValue.values)
        ? val.arrayValue.values
        : [];
      return values.map(decodeFsValue);
    }
    if ('mapValue' in val) {
      const fields = (val.mapValue && val.mapValue.fields) || {};
      const out = {};
      for (const k of Object.keys(fields)) {
        out[k] = decodeFsValue(fields[k]);
      }
      return out;
    }
    return null;
  }

  function decodeFsDocument(doc) {
    if (!doc || !doc.fields) return null;
    const out = {};
    for (const k of Object.keys(doc.fields)) {
      out[k] = decodeFsValue(doc.fields[k]);
    }
    const idFromName = doc.name ? doc.name.split('/').pop() : '';
    const meta = out.meta || {};
    out.id = meta.matchId || out.id || idFromName;
    return out;
  }

  function formatOvers(balls) {
    const b = Math.max(0, Number(balls) || 0);
    return `${Math.floor(b / 6)}.${b % 6}`;
  }

  function calcRunRate(runs, balls) {
    const b = Number(balls) || 0;
    if (b <= 0) return '0.00';
    return ((Number(runs) || 0) / (b / 6)).toFixed(2);
  }

  function calcStrikeRate(runs, balls) {
    const b = Number(balls) || 0;
    if (b <= 0) return '0.0';
    return (((Number(runs) || 0) / b) * 100).toFixed(1);
  }

  function normalizeBallList(rawBalls) {
    if (!rawBalls) return [];
    const arr = Array.isArray(rawBalls) ? rawBalls : Object.values(rawBalls);
    return arr
      .filter(b => b && typeof b === 'object')
      .sort((a, b) => (Number(a.timestamp) || 0) - (Number(b.timestamp) || 0));
  }

  function formatBallLabel(b) {
    if (!b) return '•';
    const r = Number(b.runs || 0);
    if (b.isWicket) return r > 0 ? `${r}+W` : 'W';
    if (b.extraType === 'wide') return r > 0 ? `${r}Wd` : 'Wd';
    if (b.extraType === 'noball') return r > 0 ? `${r}Nb` : 'Nb';
    if (b.extraType === 'bye') return `${r}B`;
    if (b.extraType === 'legbye') return `${r}LB`;
    if (b.extraType === 'penalty') return '+5P';
    return r === 0 ? '•' : String(r);
  }

  function ballBadgeClass(b) {
    if (!b) return '';
    if (b.isWicket) return 'wicket';
    if (b.extraType === 'wide') return 'extra';
    if (b.extraType === 'noball') return 'noball';
    if (b.extraType === 'bye' || b.extraType === 'legbye' || b.extraType === 'penalty') return 'extra';
    if (Number(b.runs) === 4) return 'four';
    if (Number(b.runs) === 6) return 'six';
    return '';
  }

  /* --------------------------------------------------------------------------
     Data Fetchers (Cloud Firestore Primary + RTDB Secondary Fallback)
     -------------------------------------------------------------------------- */
  async function fetchMatchById(matchId) {
    const cleanId = String(matchId || '').replace(/[^a-zA-Z0-9_-]/g, '');
    if (!cleanId) return null;

    // 1. Primary: Cloud Firestore REST API
    try {
      const fsUrl = `${FIRESTORE_BASE}/matches_history/${encodeURIComponent(cleanId)}`;
      const res = await fetch(fsUrl, { cache: 'no-store' });
      if (res.ok) {
        const doc = await res.json();
        const decoded = decodeFsDocument(doc);
        if (decoded) return decoded;
      }
    } catch (_) {}

    // 2. Fallback: Firebase Realtime Database
    try {
      const rtdbUrl = `${RTDB_BASE}/matches/${encodeURIComponent(cleanId)}.json`;
      const res = await fetch(rtdbUrl, { cache: 'no-store' });
      if (res.ok) {
        const raw = await res.json();
        if (raw && typeof raw === 'object') {
          raw.id = (raw.meta && raw.meta.matchId) || raw.id || cleanId;
          return raw;
        }
      }
    } catch (_) {}

    return null;
  }

  async function fetchRecentAppMatches(limit = 20) {
    // Use Firestore :runQuery ordered by meta.createdAt DESC with projection (fast payload)
    try {
      const queryUrl = `${FIRESTORE_BASE}:runQuery`;
      const body = {
        structuredQuery: {
          from: [{ collectionId: 'matches_history' }],
          orderBy: [{ field: { fieldPath: 'meta.createdAt' }, direction: 'DESCENDING' }],
          limit,
          select: {
            fields: [
              { fieldPath: 'meta.matchId' },
              { fieldPath: 'meta.teamA' },
              { fieldPath: 'meta.teamB' },
              { fieldPath: 'meta.oversLimit' },
              { fieldPath: 'meta.status' },
              { fieldPath: 'meta.createdAt' },
              { fieldPath: 'meta.currentInnings' },
              { fieldPath: 'meta.result' },
              { fieldPath: 'innings1.battingTeam' },
              { fieldPath: 'innings1.totalRuns' },
              { fieldPath: 'innings1.wickets' },
              { fieldPath: 'innings1.ballsBowled' },
              { fieldPath: 'innings2.battingTeam' },
              { fieldPath: 'innings2.totalRuns' },
              { fieldPath: 'innings2.wickets' },
              { fieldPath: 'innings2.ballsBowled' }
            ]
          }
        }
      };

      const res = await fetch(queryUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        cache: 'no-store'
      });

      if (res.ok) {
        const rows = await res.json();
        if (Array.isArray(rows)) {
          const parsed = rows
            .map(r => (r && r.document ? decodeFsDocument(r.document) : null))
            .filter(Boolean);
          if (parsed.length > 0) return parsed;
        }
      }
    } catch (_) {}

    // Fallback: GET masked collection list
    try {
      const maskParams = [
        'meta.matchId',
        'meta.teamA',
        'meta.teamB',
        'meta.oversLimit',
        'meta.status',
        'meta.createdAt',
        'meta.currentInnings',
        'meta.result',
        'innings1.battingTeam',
        'innings1.totalRuns',
        'innings1.wickets',
        'innings1.ballsBowled',
        'innings2.battingTeam',
        'innings2.totalRuns',
        'innings2.wickets',
        'innings2.ballsBowled'
      ]
        .map(f => `mask.fieldPaths=${encodeURIComponent(f)}`)
        .join('&');
      const res = await fetch(`${FIRESTORE_BASE}/matches_history?pageSize=${limit}&${maskParams}`, {
        cache: 'no-store'
      });
      if (res.ok) {
        const data = await res.json();
        const docs = Array.isArray(data.documents) ? data.documents : [];
        return docs.map(decodeFsDocument).filter(Boolean);
      }
    } catch (_) {}

    return [];
  }

  /* --------------------------------------------------------------------------
     Top Live Match Ticker (Real Matches Running in App)
     -------------------------------------------------------------------------- */
  function prioritizeMatches(matches) {
    return [...matches].sort((a, b) => {
      const ma = a.meta || {};
      const mb = b.meta || {};
      const statusRank = s => (s === 'live' ? 0 : s === 'upcoming' ? 1 : 2);
      const rA = statusRank(ma.status);
      const rB = statusRank(mb.status);
      if (rA !== rB) return rA - rB;

      // Prefer matches with balls already bowled inside live status
      const activeA = ((a.innings1?.ballsBowled || 0) + (a.innings2?.ballsBowled || 0)) > 0 ? 0 : 1;
      const activeB = ((b.innings1?.ballsBowled || 0) + (b.innings2?.ballsBowled || 0)) > 0 ? 0 : 1;
      if (activeA !== activeB) return activeA - activeB;

      return (Number(mb.createdAt) || 0) - (Number(ma.createdAt) || 0);
    });
  }

  function renderTickerItems(matches) {
    const trackEl = document.getElementById('live-ticker-track') || document.querySelector('.ticker-track');
    if (!trackEl) return;

    const sorted = prioritizeMatches(matches);
    const liveMatches = sorted.filter(m => (m.meta?.status || 'live') === 'live');
    const displayList = (liveMatches.length > 0 ? liveMatches : sorted).slice(0, 8);

    if (displayList.length === 0) {
      const emptyItem = `<div class="ticker-item"><span class="ticker-pill">LIVE FEED</span> No active match running right now — Start a match in <strong>StumpScore App</strong> to broadcast scores live here</div>`;
      trackEl.innerHTML = emptyItem + emptyItem;
      return;
    }

    const buildHtmlForMatch = m => {
      const meta = m.meta || {};
      const teamA = meta.teamA || 'Team A';
      const teamB = meta.teamB || 'Team B';
      const oversLimit = meta.oversLimit || 20;
      const status = meta.status || 'live';
      const innNum = Number(meta.currentInnings || 1);
      const inn1 = m.innings1 || {};
      const inn2 = m.innings2 || {};
      const curInn = innNum === 2 ? inn2 : inn1;
      const runs = Number(curInn.totalRuns || 0);
      const wkts = Number(curInn.wickets || 0);
      const balls = Number(curInn.ballsBowled || 0);
      const batTeam = curInn.battingTeam || teamA;

      let pillClass = 'ticker-pill';
      let pillText = 'LIVE NOW';
      let detail = '';

      if (status === 'completed') {
        pillClass = 'ticker-pill ticker-pill-final';
        pillText = 'FINAL';
        detail = meta.result
          ? escapeHtml(meta.result)
          : `${escapeHtml(inn1.battingTeam || teamA)} ${Number(inn1.totalRuns || 0)}/${Number(inn1.wickets || 0)}`;
      } else if (status === 'upcoming') {
        pillClass = 'ticker-pill ticker-pill-upcoming';
        pillText = 'UPCOMING';
        detail = `${oversLimit} Overs Match`;
      } else {
        const crr = balls > 0 ? ` • CRR ${calcRunRate(runs, balls)}` : '';
        detail = `${escapeHtml(batTeam)} <strong>${runs}/${wkts}</strong> (${formatOvers(balls)}/${oversLimit} ov)${crr}`;
      }

      const idAttr = escapeHtml(m.id);
      return `<a href="?matchId=${idAttr}#live-score" class="ticker-item ticker-match-link" data-match-id="${idAttr}" title="Click to watch live scorecard"><span class="${pillClass}">${pillText}</span> <strong>${escapeHtml(teamA)} vs ${escapeHtml(teamB)}</strong> — ${detail} <span class="ticker-watch-cta">Watch Live ↗</span></a>`;
    };

    const itemsHtml = displayList.map(buildHtmlForMatch).join('');
    // Duplicate track content so the CSS -50% infinite marquee loops seamlessly
    trackEl.innerHTML = itemsHtml + itemsHtml;

    // Intercept clicks to open the instant web viewer smoothly without a full reload
    trackEl.querySelectorAll('.ticker-match-link').forEach(link => {
      link.addEventListener('click', e => {
        const id = link.getAttribute('data-match-id');
        if (id) {
          e.preventDefault();
          openLiveMatchViewer(id, true);
        }
      });
    });
  }

  async function refreshTicker() {
    const matches = await fetchRecentAppMatches(18);
    if (matches.length > 0 || cachedTickerMatches.length === 0) {
      cachedTickerMatches = matches;
      renderTickerItems(matches);
    }
  }

  /* --------------------------------------------------------------------------
     Dedicated Zero-Install Live Match Scorecard Viewer (#live-score)
     -------------------------------------------------------------------------- */
  function openLiveMatchViewer(matchId, scrollIntoView = true) {
    const cleanId = String(matchId || '').replace(/[^a-zA-Z0-9_-]/g, '');
    if (!cleanId) return;

    activeMatchId = cleanId;
    activeInningsTab = null;

    // Update browser URL cleanly without reload so users can re-share from browser bar
    try {
      const nextUrl = `${window.location.pathname}?matchId=${encodeURIComponent(cleanId)}#live-score`;
      window.history.replaceState({ matchId: cleanId }, '', nextUrl);
    } catch (_) {}

    const section = document.getElementById('live-score');
    if (section) {
      section.style.display = 'block';
      section.classList.add('is-active');
      if (scrollIntoView) {
        setTimeout(() => {
          section.scrollIntoView({ behavior: 'smooth', block: 'start' });
        }, 60);
      }
    }

    renderViewerLoading(cleanId);
    pollActiveMatch();

    if (matchPollTimer) clearInterval(matchPollTimer);
    matchPollTimer = setInterval(pollActiveMatch, 3500);
  }

  function closeLiveMatchViewer() {
    activeMatchId = null;
    if (matchPollTimer) {
      clearInterval(matchPollTimer);
      matchPollTimer = null;
    }
    const section = document.getElementById('live-score');
    if (section) {
      section.style.display = 'none';
      section.classList.remove('is-active');
    }
    try {
      window.history.replaceState({}, '', window.location.pathname);
    } catch (_) {}
  }

  async function pollActiveMatch() {
    if (!activeMatchId) return;
    const match = await fetchMatchById(activeMatchId);
    if (!match) {
      renderViewerNotFound(activeMatchId);
      return;
    }
    currentMatchData = match;
    renderFullScorecard(match);
  }

  function renderViewerLoading(matchId) {
    const body = document.getElementById('live-viewer-body');
    if (!body) return;
    body.innerHTML = `
      <div class="live-viewer-loading">
        <div class="live-spinner"></div>
        <h4>Loading Live Match Scorecard...</h4>
        <p>Connecting directly to StumpScore Cloud (ID: <code>${escapeHtml(matchId)}</code>). No app download required.</p>
      </div>
    `;
  }

  function renderViewerNotFound(matchId) {
    const body = document.getElementById('live-viewer-body');
    if (!body) return;
    body.innerHTML = `
      <div class="live-viewer-empty">
        <div style="font-size: 2.2rem; margin-bottom: 8px;">📡</div>
        <h4>Waiting for Match Broadcast</h4>
        <p>Match <code>${escapeHtml(matchId)}</code> hasn't synced from the scorer's device yet or may have been deleted. Make sure the scorer has an active internet connection — this page updates automatically.</p>
        <div class="d-flex justify-content-center gap-2 flex-wrap mt-3">
          <button type="button" class="btn btn-primary-android btn-sm" id="lv-retry-btn">🔄 Check Again</button>
          <button type="button" class="btn btn-outline-ios btn-sm" id="lv-dismiss-btn">Explore StumpScore Web</button>
        </div>
      </div>
    `;
    document.getElementById('lv-retry-btn')?.addEventListener('click', pollActiveMatch);
    document.getElementById('lv-dismiss-btn')?.addEventListener('click', closeLiveMatchViewer);
  }

  function renderFullScorecard(match) {
    const body = document.getElementById('live-viewer-body');
    if (!body) return;

    const meta = match.meta || {};
    const teamA = meta.teamA || match.teamA || 'Team A';
    const teamB = meta.teamB || match.teamB || 'Team B';
    const oversLimit = Number(meta.oversLimit || match.oversLimit || 20);
    const status = meta.status || match.status || 'live';
    const currentInnNum = Number(meta.currentInnings || match.currentInningsNum || 1);
    const inn1 = match.innings1 || {};
    const inn2 = match.innings2 || {};
    const curInn = currentInnNum === 2 ? inn2 : inn1;

    if (activeInningsTab === null) {
      activeInningsTab = currentInnNum === 2 && ((inn2.ballsBowled || 0) > 0 || (inn2.totalRuns || 0) > 0) ? 2 : 1;
    }

    const totalRuns = Number(curInn.totalRuns || 0);
    const wickets = Number(curInn.wickets || 0);
    const ballsBowled = Number(curInn.ballsBowled || 0);
    const crr = calcRunRate(totalRuns, ballsBowled);
    const target = currentInnNum === 2 ? Number(inn1.totalRuns || 0) + 1 : null;

    // Status Pill
    let statusBadgeHtml = '<span class="lv-status-pill is-live"><span class="lv-dot"></span> LIVE SCORECARD</span>';
    if (status === 'completed') {
      statusBadgeHtml = '<span class="lv-status-pill is-final">🏆 FINAL RESULT</span>';
    } else if (status === 'upcoming') {
      statusBadgeHtml = '<span class="lv-status-pill is-upcoming">⏳ MATCH UPCOMING</span>';
    }

    // Target / Equation
    let equationHtml = '';
    if (status === 'completed' && meta.result) {
      equationHtml = `<div class="lv-result-banner">🏆 ${escapeHtml(meta.result)}</div>`;
    } else if (currentInnNum === 2 && target) {
      const reqRuns = Math.max(0, target - totalRuns);
      const remBalls = Math.max(0, oversLimit * 6 - ballsBowled);
      const rrr = remBalls > 0 ? ((reqRuns / remBalls) * 6).toFixed(2) : '—';
      equationHtml = `
        <div class="lv-equation-banner">
          <span>🎯 Target: <strong>${target}</strong></span>
          <span>•</span>
          <span><strong>${escapeHtml(curInn.battingTeam || teamB)}</strong> need <strong>${reqRuns}</strong> runs in <strong>${remBalls}</strong> balls</span>
          <span>•</span>
          <span>RRR: <strong>${rrr}</strong></span>
        </div>
      `;
    }

    // Striker / Non-striker / Bowler / Current Over
    const batsmen = Array.isArray(curInn.batsmen) ? curInn.batsmen : Object.values(curInn.batsmen || {});
    const bowlers = Array.isArray(curInn.bowlers) ? curInn.bowlers : Object.values(curInn.bowlers || {});
    const striker = batsmen.find(b => b && b.name === curInn.strikerId) || batsmen.find(b => b && !b.isOut);
    const nonStriker = batsmen.find(b => b && b.name === curInn.nonStrikerId) || batsmen.find(b => b && !b.isOut && b !== striker);
    const curBowler = bowlers.find(bw => bw && bw.name === curInn.currentBowlerId) || bowlers[bowlers.length - 1];

    const allCurBalls = normalizeBallList(curInn.balls);
    const activeOverNum = Math.floor(ballsBowled / 6);
    const thisOverBalls = allCurBalls.filter(b => Number(b.over) === activeOverNum);
    const recentBalls = thisOverBalls.length > 0 ? thisOverBalls : allCurBalls.slice(-6);

    const creaseHtml = status !== 'completed' ? `
      <div class="lv-crease-grid">
        <div class="lv-crease-card">
          <div class="lv-crease-title">🏏 At The Crease</div>
          ${striker ? `
            <div class="lv-batter-row is-striker">
              <span class="lv-batter-name">${escapeHtml(striker.name)} <span class="lv-star">*</span></span>
              <span class="lv-batter-figs"><strong>${Number(striker.runs || 0)}</strong> (${Number(striker.ballsFaced || 0)}) <small>4s:${Number(striker.fours || 0)} 6s:${Number(striker.sixes || 0)}</small></span>
            </div>` : '<div class="lv-muted">Opening batters awaiting crease</div>'}
          ${nonStriker ? `
            <div class="lv-batter-row">
              <span class="lv-batter-name">${escapeHtml(nonStriker.name)}</span>
              <span class="lv-batter-figs"><strong>${Number(nonStriker.runs || 0)}</strong> (${Number(nonStriker.ballsFaced || 0)}) <small>4s:${Number(nonStriker.fours || 0)} 6s:${Number(nonStriker.sixes || 0)}</small></span>
            </div>` : ''}
        </div>

        <div class="lv-crease-card">
          <div class="lv-crease-title">🎯 Current Bowler &amp; Over</div>
          ${curBowler ? `
            <div class="lv-batter-row">
              <span class="lv-batter-name">${escapeHtml(curBowler.name)}</span>
              <span class="lv-batter-figs"><strong>${Number(curBowler.wicketsTaken || 0)}-${Number(curBowler.runsConceded || 0)}</strong> <small>(${formatOvers(curBowler.ballsBowled)} ov)</small></span>
            </div>` : '<div class="lv-muted">Bowler to be selected</div>'}
          <div class="lv-over-balls">
            <span class="lv-over-label">This Over:</span>
            ${recentBalls.length > 0
              ? recentBalls.map(b => `<span class="mockup-ball ${ballBadgeClass(b)}">${escapeHtml(formatBallLabel(b))}</span>`).join('')
              : '<span class="lv-muted">No balls bowled yet</span>'}
          </div>
        </div>
      </div>
    ` : '';

    // Detailed Tab Content
    const selectedInn = activeInningsTab === 2 ? inn2 : inn1;
    const tabContentHtml = activeViewerTab === 'commentary'
      ? renderCommentaryFeed(inn1, inn2)
      : renderInningsTables(selectedInn, meta);

    const inn2HasData = (Number(inn2.ballsBowled || 0) > 0 || Number(inn2.totalRuns || 0) > 0 || currentInnNum === 2);

    body.innerHTML = `
      <div class="lv-header-row">
        <div>
          <div class="d-flex align-items-center gap-2 flex-wrap mb-1">
            ${statusBadgeHtml}
            <span class="lv-format-pill">${oversLimit} Overs</span>
            <span class="lv-no-app-pill">🌐 Web Scorecard • No App Required</span>
          </div>
          <h3 class="lv-match-title">${escapeHtml(teamA)} <span class="vs-sep">vs</span> ${escapeHtml(teamB)}</h3>
          ${meta.tossWinner ? `<div class="lv-toss-line">🪙 ${escapeHtml(meta.tossWinner)} won the toss and opted to ${escapeHtml(meta.optedTo || 'bat')}</div>` : ''}
        </div>
        <div class="lv-header-actions">
          <button type="button" class="btn-lv-action" id="lv-copy-btn" title="Copy watch link">📋 Copy Link</button>
          <button type="button" class="btn-lv-action" id="lv-refresh-btn" title="Refresh now">🔄 Refresh</button>
          <button type="button" class="btn-lv-close" id="lv-close-btn" title="Back to main page">✕</button>
        </div>
      </div>

      <div class="lv-hero-scorebox">
        <div class="lv-score-left">
          <div class="lv-batting-team-name">${escapeHtml(curInn.battingTeam || teamA)}</div>
          <div class="lv-big-score">${totalRuns}<span class="lv-slash">/</span>${wickets} <span class="lv-overs">(${formatOvers(ballsBowled)} / ${oversLimit} ov)</span></div>
          <div class="lv-rates-row">
            <span>⚡ CRR: <strong>${crr}</strong></span>
            ${currentInnNum === 2 ? `<span>•</span><span>1st Inn (${escapeHtml(inn1.battingTeam || teamA)}): <strong>${Number(inn1.totalRuns || 0)}/${Number(inn1.wickets || 0)}</strong> (${formatOvers(inn1.ballsBowled)} ov)</span>` : ''}
          </div>
        </div>
        <div class="lv-score-right">
          <div class="lv-live-pulse-text">Auto-updating live every 3s</div>
        </div>
      </div>

      ${equationHtml}
      ${creaseHtml}

      <div class="lv-tabs-bar">
        <button type="button" class="lv-tab-btn ${activeViewerTab === 'scorecard' && activeInningsTab === 1 ? 'is-active' : ''}" data-lv-tab="inn1">
          1st Inn: ${escapeHtml(inn1.battingTeam || teamA)} (${Number(inn1.totalRuns || 0)}/${Number(inn1.wickets || 0)})
        </button>
        ${inn2HasData ? `
          <button type="button" class="lv-tab-btn ${activeViewerTab === 'scorecard' && activeInningsTab === 2 ? 'is-active' : ''}" data-lv-tab="inn2">
            2nd Inn: ${escapeHtml(inn2.battingTeam || teamB)} (${Number(inn2.totalRuns || 0)}/${Number(inn2.wickets || 0)})
          </button>
        ` : ''}
        <button type="button" class="lv-tab-btn ${activeViewerTab === 'commentary' ? 'is-active' : ''}" data-lv-tab="comm">
          🎙️ Ball-by-Ball
        </button>
      </div>

      <div class="lv-tab-panel">
        ${tabContentHtml}
      </div>

      <div class="lv-viewer-footer">
        <span>📱 Watching directly in browser — no app install needed</span>
        <a href="#install" class="lv-download-link" id="lv-get-app-link">Want to score your own match? Get StumpScore App →</a>
      </div>
    `;

    // Attach listeners
    document.getElementById('lv-close-btn')?.addEventListener('click', closeLiveMatchViewer);
    document.getElementById('lv-refresh-btn')?.addEventListener('click', () => {
      pollActiveMatch();
      if (window.showStumpToast) window.showStumpToast('🔄 Scorecard refreshed!');
    });
    document.getElementById('lv-copy-btn')?.addEventListener('click', () => {
      const url = window.location.href;
      navigator.clipboard?.writeText(url).then(() => {
        if (window.showStumpToast) window.showStumpToast('📋 Live scorecard link copied!');
      }).catch(() => {});
    });
    document.getElementById('lv-get-app-link')?.addEventListener('click', e => {
      const installEl = document.getElementById('install');
      if (installEl) {
        e.preventDefault();
        installEl.scrollIntoView({ behavior: 'smooth' });
      }
    });

    body.querySelectorAll('[data-lv-tab]').forEach(btn => {
      btn.addEventListener('click', () => {
        const t = btn.getAttribute('data-lv-tab');
        if (t === 'inn1') {
          activeViewerTab = 'scorecard';
          activeInningsTab = 1;
        } else if (t === 'inn2') {
          activeViewerTab = 'scorecard';
          activeInningsTab = 2;
        } else if (t === 'comm') {
          activeViewerTab = 'commentary';
        }
        if (currentMatchData) renderFullScorecard(currentMatchData);
      });
    });
  }

  function renderInningsTables(inn) {
    if (!inn) return '<div class="lv-muted p-3">Innings has not started yet.</div>';

    const batsmen = Array.isArray(inn.batsmen) ? inn.batsmen : Object.values(inn.batsmen || {});
    const bowlers = Array.isArray(inn.bowlers) ? inn.bowlers : Object.values(inn.bowlers || {});
    const fowList = Array.isArray(inn.fallOfWickets) ? inn.fallOfWickets : Object.values(inn.fallOfWickets || {});

    const battedPlayers = batsmen.filter(b =>
      b && (Number(b.ballsFaced || 0) > 0 || Number(b.runs || 0) > 0 || b.isOut || b.name === inn.strikerId || b.name === inn.nonStrikerId)
    );
    const activeBowlers = bowlers.filter(bw => bw && (Number(bw.ballsBowled || 0) > 0 || Number(bw.wicketsTaken || 0) > 0 || bw.name === inn.currentBowlerId));

    const wides = Number(inn.wides || 0);
    const noBalls = Number(inn.noBalls || 0);
    const byes = Number(inn.byes || 0);
    const legByes = Number(inn.legByes || 0);
    const penaltyRuns = Number(inn.penaltyRuns || 0);
    const totalExtras = wides + noBalls + byes + legByes + penaltyRuns;

    const batRows = battedPlayers.length > 0
      ? battedPlayers.map(b => {
          const isOnStrike = b.name === inn.strikerId && !b.isOut;
          const dismissal = b.isOut ? (b.dismissalInfo || 'out') : 'not out';
          return `
            <tr class="${!b.isOut ? 'is-not-out' : ''}">
              <td>
                <div class="lv-player-cell">
                  <span class="lv-p-name">${escapeHtml(b.name)}${isOnStrike ? ' <span class="lv-star">*</span>' : ''}</span>
                  <span class="lv-p-dismissal">${escapeHtml(dismissal)}</span>
                </div>
              </td>
              <td class="num strong">${Number(b.runs || 0)}</td>
              <td class="num">${Number(b.ballsFaced || 0)}</td>
              <td class="num">${Number(b.fours || 0)}</td>
              <td class="num">${Number(b.sixes || 0)}</td>
              <td class="num">${calcStrikeRate(b.runs, b.ballsFaced)}</td>
            </tr>
          `;
        }).join('')
      : '<tr><td colspan="6" class="lv-muted text-center py-3">No batters have faced a delivery yet.</td></tr>';

    const bowlRows = activeBowlers.length > 0
      ? activeBowlers.map(bw => `
          <tr>
            <td><span class="lv-p-name">${escapeHtml(bw.name)}</span></td>
            <td class="num">${formatOvers(bw.ballsBowled)}</td>
            <td class="num">${Number(bw.maidenOvers || 0)}</td>
            <td class="num">${Number(bw.runsConceded || 0)}</td>
            <td class="num strong">${Number(bw.wicketsTaken || 0)}</td>
            <td class="num">${calcRunRate(bw.runsConceded, bw.ballsBowled)}</td>
          </tr>
        `).join('')
      : '<tr><td colspan="6" class="lv-muted text-center py-3">No overs bowled yet.</td></tr>';

    const fowHtml = fowList.length > 0
      ? `
        <div class="lv-fow-box">
          <div class="lv-subhead">Fall of Wickets</div>
          <div class="lv-fow-chips">
            ${fowList.map(f => `<span class="lv-fow-chip">${Number(f.score || 0)}-${Number(f.wicketNumber || 0)} (${escapeHtml(f.batsmanOut)}, ${escapeHtml(f.over || '')} ov)</span>`).join('')}
          </div>
        </div>
      `
      : '';

    return `
      <div class="lv-table-section">
        <div class="lv-subhead">Batting — ${escapeHtml(inn.battingTeam || '')}</div>
        <div class="table-responsive">
          <table class="lv-score-table">
            <thead>
              <tr>
                <th>Batter</th>
                <th class="num">R</th>
                <th class="num">B</th>
                <th class="num">4s</th>
                <th class="num">6s</th>
                <th class="num">SR</th>
              </tr>
            </thead>
            <tbody>${batRows}</tbody>
          </table>
        </div>
        <div class="lv-extras-bar">
          <span>Extras: <strong>${totalExtras}</strong> (wd ${wides}, nb ${noBalls}, b ${byes}, lb ${legByes}${penaltyRuns > 0 ? `, pen ${penaltyRuns}` : ''})</span>
          <span>Total: <strong>${Number(inn.totalRuns || 0)}/${Number(inn.wickets || 0)}</strong> (${formatOvers(inn.ballsBowled)} ov)</span>
        </div>
      </div>

      ${fowHtml}

      <div class="lv-table-section mt-3">
        <div class="lv-subhead">Bowling — ${escapeHtml(inn.bowlingTeam || '')}</div>
        <div class="table-responsive">
          <table class="lv-score-table">
            <thead>
              <tr>
                <th>Bowler</th>
                <th class="num">O</th>
                <th class="num">M</th>
                <th class="num">R</th>
                <th class="num">W</th>
                <th class="num">Econ</th>
              </tr>
            </thead>
            <tbody>${bowlRows}</tbody>
          </table>
        </div>
      </div>
    `;
  }

  function renderCommentaryFeed(inn1, inn2) {
    const balls2 = normalizeBallList(inn2 && inn2.balls).map(b => ({ ...b, _inn: inn2.battingTeam || '2nd Inn' }));
    const balls1 = normalizeBallList(inn1 && inn1.balls).map(b => ({ ...b, _inn: inn1.battingTeam || '1st Inn' }));
    const combined = [...balls2.reverse(), ...balls1.reverse()].slice(0, 40);

    if (combined.length === 0) {
      return '<div class="lv-muted p-3 text-center">Ball-by-ball commentary will appear here as deliveries are bowled.</div>';
    }

    return `
      <div class="lv-comm-list">
        ${combined.map(b => {
          const ov = `${Number(b.over || 0)}.${Number(b.ballInOver || 0)}`;
          const badgeCls = ballBadgeClass(b);
          const sym = formatBallLabel(b);
          let desc = `${Number(b.runs || 0)} run${Number(b.runs) === 1 ? '' : 's'}`;
          if (b.isWicket) desc = `WICKET! ${escapeHtml(b.batsman || 'Batter')} departs`;
          else if (b.extraType === 'wide') desc = `Wide ball (+${1 + Number(b.runs || 0)} extras)`;
          else if (b.extraType === 'noball') desc = `No Ball! (+${1 + Number(b.runs || 0)} runs)`;
          else if (b.extraType === 'bye') desc = `${Number(b.runs || 0)} Bye(s)`;
          else if (b.extraType === 'legbye') desc = `${Number(b.runs || 0)} Leg Bye(s)`;
          else if (Number(b.runs) === 6) desc = `SIX! Clean strike into the stands!`;
          else if (Number(b.runs) === 4) desc = `FOUR! Cracked to the boundary!`;
          else if (Number(b.runs) === 0) desc = `Dot ball, tight delivery`;

          return `
            <div class="lv-comm-row">
              <span class="lv-comm-over">${ov}</span>
              <span class="mockup-ball ${badgeCls}">${escapeHtml(sym)}</span>
              <div class="lv-comm-text">
                <strong>${escapeHtml(b.bowler || 'Bowler')} to ${escapeHtml(b.batsman || 'Batter')}</strong>
                <span> — ${desc}</span>
                <div class="lv-comm-inn">${escapeHtml(b._inn)}</div>
              </div>
            </div>
          `;
        }).join('')}
      </div>
    `;
  }

  /* --------------------------------------------------------------------------
     Initialize on DOM Ready
     -------------------------------------------------------------------------- */
  window.openLiveMatchViewer = openLiveMatchViewer;
  window.closeLiveMatchViewer = closeLiveMatchViewer;

  document.addEventListener('DOMContentLoaded', () => {
    refreshTicker();
    if (tickerPollTimer) clearInterval(tickerPollTimer);
    tickerPollTimer = setInterval(refreshTicker, 12000);

    try {
      const params = new URLSearchParams(window.location.search);
      const matchId = params.get('matchId') || params.get('match') || params.get('live');
      if (matchId) {
        openLiveMatchViewer(matchId, true);
      }
    } catch (_) {}
  });
})();
