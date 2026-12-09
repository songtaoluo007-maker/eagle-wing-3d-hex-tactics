// Zero-Latency Web Audio Engine (Pre-decoded AudioBuffers -> <2ms frame-accurate sync)
// 100% Real Recorded CC0 / Public Domain Foley SFX + Local Breeze-TTS-2.cpp Neural Chinese Voices

const SFX_PATHS = {
  ui_click:          './assets/sfx/curated/ui_click.mp3',
  unsheathe:         './assets/sfx/curated/unsheathe.mp3',
  sword_slash1:      './assets/sfx/curated/sword_slash1.mp3',
  sword_slash2:      './assets/sfx/curated/sword_slash2.mp3',
  sword_heavy:       './assets/sfx/curated/sword_heavy.mp3',
  bow_shoot:         './assets/sfx/curated/bow_shoot.mp3',
  armor_shatter:     './assets/sfx/curated/armor_shatter.mp3',
  shield_impact:     './assets/sfx/curated/shield_impact.mp3',
  armor_clank:       './assets/sfx/curated/armor_clank.mp3',
  hit_thud:          './assets/sfx/curated/hit_thud.mp3',
  body_slam:         './assets/sfx/curated/body_slam.mp3',
  unit_hit_enemy:    './assets/sfx/curated/unit_hit_enemy.mp3',
  unit_death_enemy:  './assets/sfx/curated/unit_death_enemy.mp3',
  unit_hit_hero:     './assets/sfx/curated/unit_hit_hero.mp3',
  spell_impact:      './assets/sfx/curated/spell_impact.mp3',
  ult_slowmo_impact: './assets/sfx/curated/ult_slowmo_impact.mp3',

  // Redesigned Stride & Warhorse Audio (CC0 / Public Domain)
  step_light_1:      './assets/sfx/curated/step_light_1.mp3',
  step_light_2:      './assets/sfx/curated/step_light_2.mp3',
  step_light_3:      './assets/sfx/curated/step_light_3.mp3',
  step_boot_1:       './assets/sfx/curated/step_boot_1.mp3',
  step_boot_2:       './assets/sfx/curated/step_boot_2.mp3',
  step_boot_3:       './assets/sfx/curated/step_boot_3.mp3',
  step_heavy_1:      './assets/sfx/curated/step_heavy_1.mp3',
  step_heavy_2:      './assets/sfx/curated/step_heavy_2.mp3',
  step_heavy_3:      './assets/sfx/curated/step_heavy_3.mp3',
  horse_hoof_1:      './assets/sfx/curated/horse_hoof_1.mp3',
  horse_hoof_2:      './assets/sfx/curated/horse_hoof_2.mp3',
  horse_hoof_3:      './assets/sfx/curated/horse_hoof_3.mp3',
  horse_gallop:      './assets/sfx/curated/horse_gallop.mp3',
  horse_neigh:       './assets/sfx/curated/horse_neigh.mp3',

  // Original Medieval Campaign Orchestral Score & Settlement Fanfares
  bgm_battle:        './assets/sfx/curated/bgm_battle_original.mp3',
  victory_fanfare:   './assets/sfx/curated/victory_fanfare.mp3',
  defeat_fanfare:    './assets/sfx/curated/defeat_fanfare.mp3'
};

const VOICE_PATHS = {
  achen_select:  './assets/voices/achen_select.mp3',
  achen_charge:  './assets/voices/achen_charge.mp3',
  achen_leap:    './assets/voices/achen_leap.mp3',
  achen_ult:     './assets/voices/achen_ult.mp3',
  achen_kill:    './assets/voices/achen_kill.mp3',
  ryan_select:   './assets/voices/ryan_select.mp3',
  ryan_assist:   './assets/voices/ryan_assist.mp3',
  ryan_ult:      './assets/voices/ryan_ult.mp3',
  ryan_kill:     './assets/voices/ryan_kill.mp3',
  aileen_select: './assets/voices/aileen_select.mp3',
  aileen_assist: './assets/voices/aileen_assist.mp3',
  aileen_kill:   './assets/voices/aileen_kill.mp3'
};

export const PORTRAIT_PATHS = {
  achen:  './assets/portrait_achen_256.jpg',
  ryan:   './assets/portrait_ryan_256.jpg',
  aileen: './assets/portrait_aileen_256.jpg'
};

export class AudioEngine {
  constructor() {
    this.enabled = true;
    this.bgmEnabled = true;
    this.bgmPlaying = false;
    this.bgmWantStart = true;
    this.bgmSource = null;
    this.bgmGain = null;
    this.bgmBaseVol = 0.48;
    this.settleSource = null;
    this.settleGain = null;
    this.bgmDuckTimer = null;
    this.activeVoice = null;
    this.voiceBannerTimer = null;
    this.ctx = null;
    this.buffers = new Map();
    this.rawArrays = new Map();
    this.stepCursor = 0;
    this._prefetchAll();

    // Auto-unlock Web Audio Context & fade in original medieval battle BGM on first user gesture
    const unlockOnce = () => {
      this.unlock();
      window.removeEventListener('pointerdown', unlockOnce);
      window.removeEventListener('keydown', unlockOnce);
    };
    window.addEventListener('pointerdown', unlockOnce, { passive: true });
    window.addEventListener('keydown', unlockOnce, { passive: true });

    // Pause / resume audio automatically when browser tab goes to background!
    document.addEventListener('visibilitychange', () => {
      if (!this.ctx) return;
      if (document.hidden) {
        if (this.ctx.state === 'running') this.ctx.suspend().catch(() => {});
        if (this.activeVoice && !this.activeVoice.paused) this.activeVoice.pause();
      } else {
        if (this.ctx.state === 'suspended') this.ctx.resume().catch(() => {});
      }
    });
  }

  async _prefetchAll() {
    await Promise.all(
      Object.entries(SFX_PATHS).map(async ([k, url]) => {
        try {
          const res = await fetch(url);
          if (!res.ok) return;
          const arr = await res.arrayBuffer();
          this.rawArrays.set(k, arr);
          if (this.ctx) {
            const decoded = await this.ctx.decodeAudioData(arr.slice(0));
            this.buffers.set(k, decoded);
            if (k === 'bgm_battle' && this.bgmEnabled && this.bgmWantStart && !this.bgmPlaying) {
              this.startBgm();
            }
          }
        } catch {}
      })
    );
  }

  unlock() {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    if (!this.ctx) {
      this.ctx = new AC();
      for (const [k, arr] of this.rawArrays.entries()) {
        if (!this.buffers.has(k)) {
          this.ctx.decodeAudioData(arr.slice(0)).then((buf) => {
            this.buffers.set(k, buf);
            if (k === 'bgm_battle' && this.bgmEnabled && this.bgmWantStart && !this.bgmPlaying) {
              this.startBgm();
            }
          }).catch(() => {});
        }
      }
    }
    if (this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }
    if (this.bgmEnabled && this.bgmWantStart && !this.bgmPlaying && this.buffers.has('bgm_battle')) {
      this.startBgm();
    }
  }

  startBgm(fadeSec = 0.85) {
    this.bgmWantStart = true;
    if (!this.bgmEnabled || !this.ctx || !this.buffers.has('bgm_battle')) return;
    if (this.bgmPlaying) return;
    try {
      if (this.ctx.state === 'suspended') this.ctx.resume().catch(() => {});
      const src = this.ctx.createBufferSource();
      src.buffer = this.buffers.get('bgm_battle');
      src.loop = true;
      const gain = this.ctx.createGain();
      const now = this.ctx.currentTime;
      gain.gain.setValueAtTime(0.001, now);
      gain.gain.linearRampToValueAtTime(this.bgmBaseVol, now + fadeSec);
      src.connect(gain);
      gain.connect(this.ctx.destination);
      src.start(now);
      this.bgmSource = src;
      this.bgmGain = gain;
      this.bgmPlaying = true;
    } catch {}
  }

  stopBgm(fadeSec = 0.45) {
    this.bgmWantStart = false;
    if (!this.bgmPlaying || !this.bgmSource || !this.bgmGain || !this.ctx) return;
    const src = this.bgmSource;
    const gain = this.bgmGain;
    this.bgmSource = null;
    this.bgmGain = null;
    this.bgmPlaying = false;
    try {
      const now = this.ctx.currentTime;
      gain.gain.cancelScheduledValues(now);
      gain.gain.setValueAtTime(gain.gain.value, now);
      gain.gain.linearRampToValueAtTime(0.0001, now + fadeSec);
      setTimeout(() => { try { src.stop(); } catch {} }, Math.round(fadeSec * 1000) + 60);
    } catch {}
  }

  setBgmEnabled(v) {
    this.bgmEnabled = v;
    if (v) {
      this.unlock();
      this.startBgm(0.6);
    } else {
      this.stopBgm(0.35);
      this.stopSettlementMusic(0.35);
    }
  }

  // Smoothly duck background music during character voice lines & cut-ins so dialogue stays crystal clear!
  duckBgm(durationMs = 2600, duckVol = 0.14) {
    if (!this.bgmPlaying || !this.bgmGain || !this.ctx) return;
    try {
      const now = this.ctx.currentTime;
      this.bgmGain.gain.cancelScheduledValues(now);
      this.bgmGain.gain.setValueAtTime(this.bgmGain.gain.value, now);
      this.bgmGain.gain.linearRampToValueAtTime(duckVol, now + 0.14);
      clearTimeout(this.bgmDuckTimer);
      this.bgmDuckTimer = setTimeout(() => {
        if (!this.bgmPlaying || !this.bgmGain || !this.ctx) return;
        const t = this.ctx.currentTime;
        this.bgmGain.gain.cancelScheduledValues(t);
        this.bgmGain.gain.setValueAtTime(this.bgmGain.gain.value, t);
        this.bgmGain.gain.linearRampToValueAtTime(this.bgmBaseVol, t + 0.55);
      }, durationMs);
    } catch {}
  }

  // Suspend BGM cleanly while a full-screen CG cutscene plays, then restore!
  setCutsceneAudioHold(active) {
    if (!this.bgmGain || !this.ctx || !this.bgmPlaying) return;
    try {
      const now = this.ctx.currentTime;
      this.bgmGain.gain.cancelScheduledValues(now);
      this.bgmGain.gain.setValueAtTime(this.bgmGain.gain.value, now);
      this.bgmGain.gain.linearRampToValueAtTime(active ? 0.0001 : this.bgmBaseVol, now + 0.35);
    } catch {}
  }

  stopSettlementMusic(fadeSec = 0.35) {
    if (!this.settleSource || !this.settleGain || !this.ctx) return;
    const src = this.settleSource;
    const gain = this.settleGain;
    this.settleSource = null;
    this.settleGain = null;
    try {
      const now = this.ctx.currentTime;
      gain.gain.cancelScheduledValues(now);
      gain.gain.setValueAtTime(gain.gain.value, now);
      gain.gain.linearRampToValueAtTime(0.0001, now + fadeSec);
      setTimeout(() => { try { src.stop(); } catch {} }, Math.round(fadeSec * 1000) + 60);
    } catch {}
  }

  _playSettlementScore(key, { loop = true, vol = 0.68, delaySec = 0.14 } = {}) {
    this.stopBgm(0.35);
    this.stopSettlementMusic(0.15);
    if (!this.bgmEnabled && !this.enabled) return;
    if (this.ctx && this.buffers.has(key)) {
      try {
        if (this.ctx.state === 'suspended') this.ctx.resume().catch(() => {});
        const src = this.ctx.createBufferSource();
        src.buffer = this.buffers.get(key);
        src.loop = loop;
        const gain = this.ctx.createGain();
        const startT = this.ctx.currentTime + delaySec;
        gain.gain.setValueAtTime(0.001, startT);
        gain.gain.linearRampToValueAtTime(vol, startT + 0.18);
        src.connect(gain);
        gain.connect(this.ctx.destination);
        src.start(startT);
        this.settleSource = src;
        this.settleGain = gain;
        return;
      } catch {}
    }
    this.playSfx(key, { volume: vol, delaySec });
  }

  playVictoryFanfare() {
    this._playSettlementScore('victory_fanfare', { loop: true, vol: 0.72, delaySec: 0.12 });
  }

  playDefeatFanfare() {
    this._playSettlementScore('defeat_fanfare', { loop: false, vol: 0.65, delaySec: 0.16 });
  }

  setEnabled(v) {
    this.enabled = v;
    if (!v && this.activeVoice) {
      this.activeVoice.pause();
      this.activeVoice = null;
    }
  }

  playSfx(key, { volume = 0.85, playbackRate = 1.0, delaySec = 0 } = {}) {
    if (!this.enabled) return;
    const clampedVol = Math.min(1.4, Math.max(0, volume));

    // Preferred path: Zero-latency pre-decoded Web Audio BufferSource!
    if (this.ctx && this.buffers.has(key)) {
      try {
        if (this.ctx.state === 'suspended') this.ctx.resume().catch(() => {});
        const src = this.ctx.createBufferSource();
        src.buffer = this.buffers.get(key);
        src.playbackRate.value = playbackRate;
        const gain = this.ctx.createGain();
        gain.gain.value = clampedVol;
        src.connect(gain);
        gain.connect(this.ctx.destination);
        src.start(this.ctx.currentTime + Math.max(0, delaySec));
        return;
      } catch {}
    }

    // Fallback before AudioContext unlock completes
    const url = SFX_PATHS[key];
    if (!url) return;
    const fire = () => {
      try {
        const audio = new Audio(url);
        audio.volume = Math.min(1, clampedVol);
        audio.playbackRate = playbackRate;
        audio.play().catch(() => {});
      } catch {}
    };
    if (delaySec > 0) setTimeout(fire, Math.round(delaySec * 1000));
    else fire();
  }

  // Class-appropriate, non-repetitive stride footstep / horse hoof audio!
  playFootstep(unitClass, { heavyBoost = 1.0 } = {}) {
    if (!this.enabled) return;
    this.stepCursor = (this.stepCursor + 1) % 3;
    const idx = this.stepCursor + 1;
    const rate = 0.93 + Math.random() * 0.14;

    if (unitClass === 'cavalry') {
      this.playSfx(`horse_hoof_${idx}`, { volume: 0.62 * heavyBoost, playbackRate: rate });
    } else if (unitClass === 'shieldbearer' || unitClass === 'enemy_shield') {
      this.playSfx(`step_heavy_${idx}`, { volume: 0.48 * heavyBoost, playbackRate: rate });
    } else if (unitClass === 'enemy_axe') {
      this.playSfx(`step_boot_${idx}`, { volume: 0.44 * heavyBoost, playbackRate: rate });
    } else {
      // Archer, Skeleton Archer, Skeleton Mage -> light agile dirt/grass footsteps
      this.playSfx(`step_light_${idx}`, { volume: 0.40 * heavyBoost, playbackRate: rate });
    }
  }

  playHorseNeigh({ volume = 0.62, playbackRate = 1.0 } = {}) {
    this.playSfx('horse_neigh', { volume, playbackRate });
  }

  playKillVoice(unitId) {
    const map = {
      achen:  ['achen_kill',  '阿晨 · 鹰翼破阵骑', '不堪一击！下一个是谁？'],
      ryan:   ['ryan_kill',   '雷恩 · 王室重盾卫', '在王室盾墙面前，一切皆为虚妄！'],
      aileen: ['aileen_kill', '艾琳 · 高地弓手',   '正中要害，尘埃落定。']
    };
    const entry = map[unitId];
    if (entry) this.playVoice(entry[0], unitId, entry[1], entry[2]);
  }

  playUnitHit(targetUnit, isLethal = false, { delaySec = 0 } = {}) {
    if (!this.enabled) return;
    if (targetUnit && targetUnit.team === 'enemy') {
      if (isLethal) {
        this.playSfx('unit_death_enemy', { volume: 0.96, delaySec });
      } else {
        this.playSfx('unit_hit_enemy', {
          volume: 0.92,
          playbackRate: 0.94 + Math.random() * 0.12,
          delaySec
        });
      }
    } else {
      this.playSfx('unit_hit_hero', {
        volume: 0.92,
        playbackRate: 0.95 + Math.random() * 0.1,
        delaySec
      });
    }
  }

  playArmorBreakImpact({ slowMo = false } = {}) {
    if (slowMo) {
      this.playSfx('ult_slowmo_impact', { volume: 1.0, playbackRate: 1.0 });
      this.playSfx('armor_shatter', { volume: 0.85, playbackRate: 0.92, delaySec: 0.04 });
    } else {
      this.playSfx('shield_impact', { volume: 0.92, playbackRate: 0.96 });
      this.playSfx('armor_shatter', { volume: 0.88, playbackRate: 1.0, delaySec: 0.03 });
      this.playSfx('armor_clank', { volume: 0.70, playbackRate: 1.05, delaySec: 0.075 });
    }
  }

  playVoice(voiceKey, charId, speakerLabel, quoteText) {
    const banner = document.getElementById('voice-banner');
    if (banner) {
      document.getElementById('voice-portrait').src = PORTRAIT_PATHS[charId] || PORTRAIT_PATHS.achen;
      document.getElementById('voice-speaker-name').textContent = speakerLabel;
      document.getElementById('voice-quote').textContent = `“${quoteText}”`;
      banner.classList.add('visible');
      clearTimeout(this.voiceBannerTimer);
      this.voiceBannerTimer = setTimeout(() => banner.classList.remove('visible'), 3200);
    }

    if (!this.enabled) return;
    const url = VOICE_PATHS[voiceKey];
    if (!url) return;
    try {
      this.duckBgm(2800, 0.14);
      if (this.activeVoice) {
        this.activeVoice.pause();
        this.activeVoice.currentTime = 0;
      }
      const audio = new Audio(url);
      audio.volume = 0.96;
      this.activeVoice = audio;
      audio.play().catch(() => {});
    } catch {}
  }
}
