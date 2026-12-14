/**
 * StumpScore — Live In-Browser Cricket Simulator with Equalizer Visualizer & Celebrations
 * Strictly Single-Tap Event Handling, Official 10-Wicket Limit, Target & Overs Enforcement
 */

if (typeof window !== 'undefined') {
  window.handleSimAction = function (action, val, event) {
    if (event) {
      if (typeof event.preventDefault === 'function') event.preventDefault();
      if (typeof event.stopPropagation === 'function') event.stopPropagation();
    }
    if (!window.cricketSimulator) {
      window.cricketSimulator = new CricketSimulator();
    }
    window.cricketSimulator.handleAction(action, val);
  };
}

class CricketSimulator {
  constructor() {
    this.battingQueue = [
      'S. Yadav',
      'H. Pandya',
      'R. Pant',
      'R. Jadeja',
      'A. Patel',
      'K. Yadav',
      'J. Bumrah',
      'M. Siraj'
    ];

    this.initialState = {
      teamA: 'India',
      teamB: 'Australia',
      totalRuns: 184,
      wickets: 4,
      maxWickets: 10,
      ballsBowled: 110, // 18.2 overs
      oversLimit: 20,
      target: 196,
      nextBatterIndex: 0,
      isFreeHit: false,
      isCompleted: false,
      resultTitle: '',
      resultDetail: '',
      striker: { name: 'V. Kohli', runs: 82, balls: 53, isStriker: true },
      nonStriker: { name: 'R. Sharma', runs: 54, balls: 32, isStriker: false },
      partnership: { runs: 68, balls: 39 },
      currentOver: ['1', '4'], // 2 legal balls bowled in 19th over (18.2 ov)
      ballHistory: []
    };

    this.state = JSON.parse(JSON.stringify(this.initialState));
    this.audioCtx = null;
    this.isBound = false;

    this.initElements();
    this.bindEvents();
    this.render();
  }

  initAudio() {
    try {
      if (!this.audioCtx) {
        const AudioContext = window.AudioContext || window.webkitAudioContext;
        if (AudioContext) {
          this.audioCtx = new AudioContext();
        }
      }
      if (this.audioCtx && this.audioCtx.state === 'suspended') {
        this.audioCtx.resume();
      }
    } catch (_) {
      this.audioCtx = null;
    }
  }

  animateSoundwaves(durationMs = 400) {
    const visualizer = document.getElementById('sim-soundwaves');
    if (visualizer) {
      visualizer.classList.add('is-active');
      clearTimeout(this.soundwaveTimer);
      this.soundwaveTimer = setTimeout(() => {
        visualizer.classList.remove('is-active');
      }, durationMs);
    }
  }

  spawnParticles(count = 12, emojis = ['✨', '🔥', '⚡', '⭐']) {
    const container = document.querySelector('.simulator-wrapper');
    if (!container || typeof document.createElement !== 'function') return;

    for (let i = 0; i < count; i++) {
      const particle = document.createElement('span');
      particle.className = 'sim-particle';
      particle.textContent = emojis[Math.floor(Math.random() * emojis.length)];

      const angle = (Math.PI * 2 * i) / count + (Math.random() - 0.5) * 0.5;
      const distance = 70 + Math.random() * 90;
      const tx = Math.cos(angle) * distance;
      const ty = Math.sin(angle) * distance - 25;

      particle.style.left = '50%';
      particle.style.top = '45%';
      particle.style.setProperty('--tx', `${tx}px`);
      particle.style.setProperty('--ty', `${ty}px`);

      container.appendChild(particle);

      setTimeout(() => {
        if (particle && particle.parentNode) {
          particle.parentNode.removeChild(particle);
        }
      }, 850);
    }
  }

  triggerCelebration(text, type = 'four') {
    if (typeof document === 'undefined' || !document.querySelector) return;
    let popup = document.getElementById('sim-celebration-popup');
    if (!popup) {
      const container = document.querySelector('.simulator-wrapper');
      if (container) {
        popup = document.createElement('div');
        popup.id = 'sim-celebration-popup';
        popup.className = 'sim-celebration-popup';
        container.appendChild(popup);
      }
    }

    if (popup) {
      popup.textContent = text;
      popup.style.borderColor =
        type === 'six'
          ? 'var(--pitch-green)'
          : type === 'wicket'
            ? 'var(--wicket-red)'
            : 'var(--electric-blue)';
      popup.classList.add('is-active');

      clearTimeout(this.celebrationTimer);
      this.celebrationTimer = setTimeout(() => {
        popup.classList.remove('is-active');
      }, 1050);
    }

    if (type === 'six') {
      this.spawnParticles(14, ['🚀', '💥', '🔥', '⚡', '6️⃣', '✨']);
    } else if (type === 'four') {
      this.spawnParticles(10, ['🔥', '🏏', '⚡', '4️⃣', '🌟']);
    } else if (type === 'wicket') {
      this.spawnParticles(12, ['🎯', '💥', '⚡', '🔴', '🧤']);
    } else {
      this.spawnParticles(6, ['✨', '⭐', '🏏']);
    }

    if (this.scoreEl) {
      this.scoreEl.style.transform = 'scale(1.12)';
      setTimeout(() => {
        if (this.scoreEl) this.scoreEl.style.transform = 'scale(1)';
      }, 200);
    }
  }

  playSound(type) {
    try {
      this.initAudio();
      if (!this.audioCtx) return;

      const now = this.audioCtx.currentTime;
      this.animateSoundwaves(type === 'six' ? 550 : type === 'four' ? 380 : 220);

      if (type === 'four') {
        const osc = this.audioCtx.createOscillator();
        const gain = this.audioCtx.createGain();
        osc.type = 'triangle';
        osc.frequency.setValueAtTime(587.33, now);
        osc.frequency.exponentialRampToValueAtTime(880, now + 0.14);
        gain.gain.setValueAtTime(0.28, now);
        gain.gain.exponentialRampToValueAtTime(0.01, now + 0.35);
        osc.connect(gain);
        gain.connect(this.audioCtx.destination);
        osc.start(now);
        osc.stop(now + 0.35);
      } else if (type === 'six') {
        [440, 554.37, 659.25, 880].forEach((freq, idx) => {
          const osc = this.audioCtx.createOscillator();
          const gain = this.audioCtx.createGain();
          osc.type = 'sawtooth';
          osc.frequency.setValueAtTime(freq, now);
          osc.frequency.exponentialRampToValueAtTime(freq * 1.4, now + 0.28);
          gain.gain.setValueAtTime(0.16 / (idx + 1), now);
          gain.gain.exponentialRampToValueAtTime(0.001, now + 0.55);
          osc.connect(gain);
          gain.connect(this.audioCtx.destination);
          osc.start(now);
          osc.stop(now + 0.55);
        });
      } else if (type === 'wicket') {
        const osc = this.audioCtx.createOscillator();
        const gain = this.audioCtx.createGain();
        osc.type = 'square';
        osc.frequency.setValueAtTime(160, now);
        osc.frequency.exponentialRampToValueAtTime(40, now + 0.22);
        gain.gain.setValueAtTime(0.35, now);
        gain.gain.exponentialRampToValueAtTime(0.01, now + 0.28);
        osc.connect(gain);
        gain.connect(this.audioCtx.destination);
        osc.start(now);
        osc.stop(now + 0.28);
      } else if (type === 'dot') {
        const osc = this.audioCtx.createOscillator();
        const gain = this.audioCtx.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(440, now);
        gain.gain.setValueAtTime(0.1, now);
        gain.gain.exponentialRampToValueAtTime(0.001, now + 0.08);
        osc.connect(gain);
        gain.connect(this.audioCtx.destination);
        osc.start(now);
        osc.stop(now + 0.08);
      } else {
        const osc = this.audioCtx.createOscillator();
        const gain = this.audioCtx.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(523.25, now);
        gain.gain.setValueAtTime(0.18, now);
        gain.gain.exponentialRampToValueAtTime(0.01, now + 0.14);
        osc.connect(gain);
        gain.connect(this.audioCtx.destination);
        osc.start(now);
        osc.stop(now + 0.14);
      }
    } catch (_) {}
  }

  initElements() {
    if (typeof document === 'undefined') return;
    this.controlsEl = document.querySelector('.sim-action-controls');
    this.scoreEl = document.getElementById('sim-score');
    this.oversEl = document.getElementById('sim-overs');
    this.crrEl = document.getElementById('sim-crr');
    this.badgeEl = document.querySelector('#demo .pulse-badge');
    this.targetTitleEl = document.querySelector('.sim-target-title');
    this.targetDetailEl = document.querySelector('.sim-target-detail');
    this.partnershipEl = document.getElementById('sim-partnership');
    this.strikerNameEl = document.getElementById('sim-striker-name');
    this.strikerScoreEl = document.getElementById('sim-striker-score');
    this.nonStrikerNameEl = document.getElementById('sim-nonstriker-name');
    this.nonStrikerScoreEl = document.getElementById('sim-nonstriker-score');
    this.overStripEl = document.getElementById('sim-over-strip');
  }

  bindEvents() {
    if (this.isBound || typeof document === 'undefined') return;
    const container = document.querySelector('.sim-action-controls');
    if (!container) return;

    this.isBound = true;
    // Single delegated click listener prevents mobile touchend+click or inline onclick double-firing
    container.addEventListener('click', (e) => {
      const btn = e.target.closest('.sim-btn[data-sim-action]');
      if (!btn || btn.disabled) return;
      e.preventDefault();
      e.stopPropagation();
      const action = btn.getAttribute('data-sim-action');
      const val = btn.getAttribute('data-sim-val');
      this.handleAction(action, val);
    });
  }

  saveSnapshot() {
    const clone = { ...this.state };
    delete clone.ballHistory;
    clone.striker = { ...this.state.striker };
    clone.nonStriker = { ...this.state.nonStriker };
    clone.partnership = { ...this.state.partnership };
    clone.currentOver = [...this.state.currentOver];
    this.state.ballHistory.push(JSON.stringify(clone));
  }

  evaluateMatchStatus() {
    const maxBalls = this.state.oversLimit * 6;
    const targetRuns = this.state.target - 1;

    if (this.state.totalRuns >= this.state.target) {
      const wktsLeft = Math.max(0, this.state.maxWickets - this.state.wickets);
      this.state.isCompleted = true;
      this.state.resultTitle = `🏆 ${this.state.teamA.toUpperCase()} WON!`;
      this.state.resultDetail = `${this.state.teamA} won by ${wktsLeft} wicket${wktsLeft === 1 ? '' : 's'}`;
      this.triggerCelebration(`🏆 ${this.state.teamA.toUpperCase()} VICTORY!`, 'six');
      return;
    }

    if (this.state.wickets >= this.state.maxWickets) {
      this.state.isCompleted = true;
      if (this.state.totalRuns === targetRuns) {
        this.state.resultTitle = '🤝 MATCH TIED!';
        this.state.resultDetail = 'All Out — Scores level!';
      } else {
        const margin = targetRuns - this.state.totalRuns;
        this.state.resultTitle = `🔴 ALL OUT (10 Wickets)`;
        this.state.resultDetail = `${this.state.teamB} won by ${margin} run${margin === 1 ? '' : 's'}`;
      }
      this.triggerCelebration('🏏 INNINGS ALL OUT (10 Wkts)', 'wicket');
      return;
    }

    if (this.state.ballsBowled >= maxBalls) {
      this.state.isCompleted = true;
      if (this.state.totalRuns === targetRuns) {
        this.state.resultTitle = '🤝 MATCH TIED!';
        this.state.resultDetail = `${this.state.oversLimit}.0 Overs Complete`;
      } else {
        const margin = targetRuns - this.state.totalRuns;
        this.state.resultTitle = `🏁 ${this.state.oversLimit}.0 OVERS COMPLETE`;
        this.state.resultDetail = `${this.state.teamB} won by ${margin} run${margin === 1 ? '' : 's'}`;
      }
      this.triggerCelebration('🏁 OVERS COMPLETED', 'four');
      return;
    }

    this.state.isCompleted = false;
    this.state.resultTitle = '';
    this.state.resultDetail = '';
  }

  handleAction(action, val) {
    if (!action) return;

    if (action === 'undo') {
      if (this.state.ballHistory && this.state.ballHistory.length > 0) {
        const lastSaved = this.state.ballHistory.pop();
        const restored = JSON.parse(lastSaved);
        this.state = {
          ...restored,
          ballHistory: this.state.ballHistory
        };
        this.playSound('dot');
        this.triggerCelebration('↩️ BALL UNDONE', 'four');
        this.render();
      }
      return;
    }

    if (action === 'reset') {
      this.state = JSON.parse(JSON.stringify(this.initialState));
      this.state.ballHistory = [];
      this.playSound('dot');
      this.triggerCelebration('🔄 MATCH RESTARTED', 'four');
      this.render();
      return;
    }

    // Block all scoring once innings/match has finished (10 wickets, 20.0 overs, or target reached)
    if (this.state.isCompleted) {
      this.triggerCelebration('Match Finished! Tap Undo or Reset', 'wicket');
      return;
    }

    if (action === 'wicket' && this.state.wickets >= this.state.maxWickets) {
      this.evaluateMatchStatus();
      this.render();
      return;
    }

    this.saveSnapshot();

    if (action === 'run') {
      const runs = parseInt(val, 10) || 0;
      const wasOverStart = this.state.ballsBowled % 6 === 0 && this.state.currentOver.length > 0;
      if (wasOverStart) {
        // Clear previous completed over extras only when a new over begins
        this.state.currentOver = [];
      }

      this.state.totalRuns += runs;
      this.state.ballsBowled += 1;
      this.state.striker.runs += runs;
      this.state.striker.balls += 1;
      this.state.partnership.runs += runs;
      this.state.partnership.balls += 1;
      this.state.isFreeHit = false;

      this.addBallToOver(runs.toString());

      if (runs === 4) {
        this.playSound('four');
        this.triggerCelebration('🔥 BOUNDARY FOUR!', 'four');
      } else if (runs === 6) {
        this.playSound('six');
        this.triggerCelebration('🚀 HUGE MAXIMUM 6!', 'six');
      } else if (runs === 0) {
        this.playSound('dot');
      } else {
        this.playSound('run');
      }

      if (runs % 2 === 1) {
        this.swapStrike();
      }

      if (this.state.ballsBowled % 6 === 0) {
        this.swapStrike();
      }
    } else if (action === 'wicket') {
      const wasOverStart = this.state.ballsBowled % 6 === 0 && this.state.currentOver.length > 0;
      if (wasOverStart) {
        this.state.currentOver = [];
      }

      const wasFreeHit = this.state.isFreeHit;
      this.state.wickets += 1;
      this.state.ballsBowled += 1;
      this.state.striker.balls += 1;
      this.state.partnership.balls += 1;
      this.state.isFreeHit = false;

      this.addBallToOver('W');
      this.playSound('wicket');

      if (this.state.wickets < this.state.maxWickets) {
        const nextName =
          this.battingQueue[this.state.nextBatterIndex] || `Batter ${this.state.wickets + 2}`;
        this.state.nextBatterIndex += 1;

        this.triggerCelebration(
          wasFreeHit ? '🏃 RUN OUT ON FREE HIT!' : '🎯 WICKET FALLEN!',
          'wicket'
        );

        this.state.striker = {
          name: nextName,
          runs: 0,
          balls: 0,
          isStriker: true
        };
        this.state.partnership = { runs: 0, balls: 0 };

        if (this.state.ballsBowled % 6 === 0) {
          this.swapStrike();
        }
      }
    } else if (action === 'wide') {
      this.state.totalRuns += 1;
      this.state.partnership.runs += 1;
      this.addBallToOver('Wd');
      this.playSound('dot');
      this.triggerCelebration('⚡ WIDE BALL (+1 Extra)', 'four');
    } else if (action === 'noball') {
      this.state.totalRuns += 1;
      this.state.partnership.runs += 1;
      this.state.isFreeHit = true;
      this.addBallToOver('Nb');
      this.playSound('four');
      this.triggerCelebration('⚡ NO BALL (+1 Extra & Free Hit!)', 'six');
    } else if (action === 'byes') {
      const runs = parseInt(val, 10) || 1;
      const wasOverStart = this.state.ballsBowled % 6 === 0 && this.state.currentOver.length > 0;
      if (wasOverStart) {
        this.state.currentOver = [];
      }

      this.state.totalRuns += runs;
      this.state.ballsBowled += 1;
      this.state.striker.balls += 1;
      this.state.partnership.runs += runs;
      this.state.partnership.balls += 1;
      this.state.isFreeHit = false;

      this.addBallToOver(`${runs}B`);
      this.playSound('run');
      this.triggerCelebration(`🏃 BYES (+${runs} Run)`, 'four');

      if (runs % 2 === 1) {
        this.swapStrike();
      }

      if (this.state.ballsBowled % 6 === 0) {
        this.swapStrike();
      }
    }

    this.evaluateMatchStatus();
    this.render();
  }

  addBallToOver(text) {
    this.state.currentOver.push(text);
    if (this.state.currentOver.length > 10) {
      this.state.currentOver = this.state.currentOver.slice(-10);
    }
  }

  swapStrike() {
    const temp = this.state.striker;
    this.state.striker = this.state.nonStriker;
    this.state.nonStriker = temp;
    this.state.striker.isStriker = true;
    this.state.nonStriker.isStriker = false;
  }

  formatOvers(balls) {
    const completedOvers = Math.floor(balls / 6);
    const remBalls = balls % 6;
    return `${completedOvers}.${remBalls}`;
  }

  render() {
    if (!this.scoreEl) {
      this.initElements();
    }
    if (!this.scoreEl) return;

    this.scoreEl.textContent = `${this.state.totalRuns}/${this.state.wickets}`;

    const oversStr = this.formatOvers(this.state.ballsBowled);
    this.oversEl.textContent = `${oversStr} / ${this.state.oversLimit} ov`;

    const decimalOvers = Math.floor(this.state.ballsBowled / 6) + (this.state.ballsBowled % 6) / 6.0;
    const crr = decimalOvers > 0 ? (this.state.totalRuns / decimalOvers).toFixed(2) : '0.00';
    this.crrEl.textContent = `CRR: ${crr}`;

    this.partnershipEl.textContent = `🤝 Stand: ${this.state.partnership.runs} (${this.state.partnership.balls}b)`;

    this.strikerNameEl.textContent = `${this.state.striker.name} 🏏`;
    this.strikerScoreEl.textContent = `${this.state.striker.runs} (${this.state.striker.balls})`;

    this.nonStrikerNameEl.textContent = this.state.nonStriker.name;
    this.nonStrikerScoreEl.textContent = `${this.state.nonStriker.runs} (${this.state.nonStriker.balls})`;

    if (this.targetTitleEl && this.targetDetailEl) {
      if (this.state.isCompleted) {
        this.targetTitleEl.textContent = this.state.resultTitle;
        this.targetDetailEl.textContent = this.state.resultDetail;
      } else {
        const reqRuns = Math.max(0, this.state.target - this.state.totalRuns);
        const remBalls = Math.max(0, this.state.oversLimit * 6 - this.state.ballsBowled);
        this.targetTitleEl.textContent = `🎯 Target: ${this.state.target}`;
        this.targetDetailEl.textContent = `Need ${reqRuns} run${reqRuns === 1 ? '' : 's'} in ${remBalls} ball${remBalls === 1 ? '' : 's'}`;
      }
    }

    if (this.badgeEl) {
      if (this.state.isCompleted) {
        this.badgeEl.textContent = '🏁 MATCH FINISHED';
      } else if (this.state.isFreeHit) {
        this.badgeEl.textContent = '🔥 FREE HIT ACTIVE';
      } else {
        this.badgeEl.textContent = '🔴 SIMULATOR ACTIVE';
      }
    }

    if (this.overStripEl) {
      this.overStripEl.innerHTML = '';
      this.state.currentOver.forEach((ball) => {
        const span = document.createElement('span');
        span.className = 'mockup-ball';
        if (ball === '4') span.classList.add('four');
        else if (ball === '6') span.classList.add('six');
        else if (ball === 'W') span.classList.add('wicket');
        else if (ball === 'Wd') span.classList.add('extra');
        else if (ball === 'Nb') span.classList.add('noball');
        else if (ball.endsWith('B') || ball === 'B') span.classList.add('byes');
        span.textContent = ball;
        this.overStripEl.appendChild(span);
      });
    }

    // Update disabled state on scoring buttons vs Undo/Reset
    if (typeof document !== 'undefined') {
      document.querySelectorAll('.sim-btn[data-sim-action]').forEach((btn) => {
        const act = btn.getAttribute('data-sim-action');
        if (act === 'reset') {
          btn.disabled = false;
        } else if (act === 'undo') {
          btn.disabled = !this.state.ballHistory || this.state.ballHistory.length === 0;
        } else {
          btn.disabled = Boolean(this.state.isCompleted);
        }
      });
    }
  }
}

if (typeof document !== 'undefined') {
  document.addEventListener('DOMContentLoaded', () => {
    if (!window.cricketSimulator) {
      window.cricketSimulator = new CricketSimulator();
    }
  });
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { CricketSimulator };
}
