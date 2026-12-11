// Plug-and-Play Immersive CG Cutscene Player & Story Hook Interface
// Supports local .mp4 / .webm CG video playback with synchronized Chinese subtitles,
// automatic BGM ducking/suspension, local file hot-preview, and storyboard fallback!

const VIDEO_START_TIMEOUT_MS = 12000;

export class CutscenePlayer {
  constructor(audioEngine) {
    this.audio = audioEngine;
    this.manifest = { slots: {} };
    this.playedOnce = new Set();
    this.activeSession = null;
    this.objectUrls = new Map();

    // Cache DOM elements
    this.overlayEl = document.getElementById('cg-overlay');
    this.videoEl = document.getElementById('cg-video');
    this.storyboardEl = document.getElementById('cg-storyboard');
    this.sbImgEl = document.getElementById('cg-sb-img');
    this.chapterEl = document.getElementById('cg-chapter');
    this.subSpeakerEl = document.getElementById('cg-sub-speaker');
    this.subTextEl = document.getElementById('cg-sub-text');
    this.progressFillEl = document.getElementById('cg-progress-fill');
    this.skipBtn = document.getElementById('cg-skip-btn');

    if (this.skipBtn) {
      this.skipBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        this.skip();
      });
    }
  }

  async loadManifest(url = './assets/cg/manifest.json') {
    try {
      const res = await fetch(url, { cache: 'no-cache' });
      if (!res.ok) return this.manifest;
      const data = await res.json();
      if (data && data.slots) this.manifest = data;
    } catch (err) {
      console.warn('[CutscenePlayer] Manifest load skipped:', err?.message);
    }
    return this.manifest;
  }

  getSlot(slotId) {
    return this.manifest?.slots?.[slotId] || null;
  }

  listSlots() {
    return Object.entries(this.manifest?.slots || {}).map(([id, cfg]) => ({
      id,
      title: cfg.title || id,
      enabled: Boolean(cfg.enabled),
      type: cfg.type || 'video',
      src: cfg.src || '',
      hasLocalFile: this.objectUrls.has(id)
    }));
  }

  register(slotId, config) {
    if (!this.manifest.slots) this.manifest.slots = {};
    this.manifest.slots[slotId] = {
      title: slotId,
      enabled: true,
      type: 'video',
      skippable: true,
      playOnce: false,
      ...this.manifest.slots[slotId],
      ...config
    };
    return this.manifest.slots[slotId];
  }

  // Hot-bind a user-selected local .mp4 / .webm file directly in browser for instant CG testing!
  bindLocalVideoFile(slotId, file) {
    if (!file) return null;
    const prev = this.objectUrls.get(slotId);
    if (prev) URL.revokeObjectURL(prev);
    const blobUrl = URL.createObjectURL(file);
    this.objectUrls.set(slotId, blobUrl);
    return this.register(slotId, {
      enabled: true,
      type: 'video',
      src: blobUrl,
      localFileName: file.name
    });
  }

  isPlaying() {
    return Boolean(this.activeSession);
  }

  skip() {
    if (!this.activeSession) return;
    if (this.activeSession.skippable === false) return;
    this.activeSession.finish(true);
  }

  _setSubtitle(speaker = '', text = '') {
    if (this.subSpeakerEl) {
      this.subSpeakerEl.textContent = speaker || '';
      this.subSpeakerEl.style.display = speaker ? 'inline-block' : 'none';
    }
    if (this.subTextEl) {
      this.subTextEl.textContent = text || '';
    }
  }

  /**
   * Play a CG slot if enabled (or forced for preview).
   * Resolves cleanly even if video file doesn't exist yet (falls back to storyboard when forced, or skips silently during battle).
   */
  async play(slotId, { force = false, customConfig = null } = {}) {
    if (this.activeSession) return { played: false, skipped: false, slotId };
    const cfg = customConfig || this.getSlot(slotId);
    if (!cfg) return { played: false, skipped: false, slotId };
    if (!force && !cfg.enabled) return { played: false, skipped: false, slotId };
    if (!force && cfg.playOnce && this.playedOnce.has(slotId)) {
      return { played: false, skipped: false, slotId };
    }

    window.dispatchEvent(new CustomEvent('tactics:cutscene:start', { detail: { slotId, cfg } }));
    if (this.audio) this.audio.setCutsceneAudioHold(true);

    this.chapterEl.textContent = cfg.title || slotId;
    this.skipBtn.style.display = cfg.skippable === false ? 'none' : 'inline-flex';
    this.progressFillEl.style.width = '0%';
    this._setSubtitle('', '');

    let result = { played: false, skipped: false, slotId };

    // Try video mode ONLY when enabled or bound to a local blob URL (avoids 404 noise during storyboard preview!)
    const shouldTryVideo = (cfg.type === 'video' || !cfg.type) && cfg.src && (cfg.enabled || cfg.src.startsWith('blob:'));
    if (shouldTryVideo) {
      const okVideo = await this._tryPlayVideo(cfg);
      if (okVideo.ok) {
        result = { played: true, skipped: okVideo.skipped, slotId };
      } else if (force && Array.isArray(cfg.fallbackStoryboard) && cfg.fallbackStoryboard.length > 0) {
        const sbRes = await this._playStoryboard(cfg);
        result = { played: true, skipped: sbRes.skipped, slotId, usedFallback: true };
      }
    } else if (Array.isArray(cfg.slides || cfg.fallbackStoryboard)) {
      const sbRes = await this._playStoryboard(cfg);
      result = { played: true, skipped: sbRes.skipped, slotId };
    }

    if (result.played && cfg.playOnce) this.playedOnce.add(slotId);
    this.overlayEl.classList.remove('open', 'no-subs', 'buffering');
    this.videoEl.pause();
    this.videoEl.removeAttribute('src');
    this.videoEl.load();
    this.storyboardEl.style.display = 'none';
    this.videoEl.style.display = 'none';
    this.activeSession = null;

    if (this.audio) this.audio.setCutsceneAudioHold(false);
    window.dispatchEvent(new CustomEvent('tactics:cutscene:end', { detail: result }));
    return result;
  }

  _tryPlayVideo(cfg) {
    return new Promise((resolve) => {
      const video = this.videoEl;
      this.storyboardEl.style.display = 'none';
      video.style.display = 'block';
      video.currentTime = 0;
      video.muted = false;
      this.overlayEl.classList.toggle('no-subs', !Array.isArray(cfg.subtitles) || !cfg.subtitles.length);
      this.overlayEl.classList.add('open', 'buffering');

      let settled = false;
      let rafId = null;
      let startupTimer = null;

      const cleanup = () => {
        if (rafId) cancelAnimationFrame(rafId);
        clearTimeout(startupTimer);
        this.overlayEl.classList.remove('buffering');
        video.oncanplay = null;
        video.onerror = null;
        video.onended = null;
      };

      const finish = (skipped, ok = true) => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve({ ok, skipped });
      };

      this.activeSession = { skippable: cfg.skippable !== false, finish: (sk) => finish(sk, true) };

      const tickSubtitles = () => {
        if (settled) return;
        const t = video.currentTime || 0;
        const dur = video.duration || 1;
        this.progressFillEl.style.width = `${Math.min(100, (t / dur) * 100).toFixed(1)}%`;
        const subs = cfg.subtitles || [];
        const cur = subs.find((s) => t >= s.start && t <= s.end);
        if (cur) this._setSubtitle(cur.speaker, cur.text);
        else this._setSubtitle('', '');
        rafId = requestAnimationFrame(tickSubtitles);
      };

      video.onerror = () => finish(false, false);
      video.onended = () => finish(false, true);
      video.oncanplay = () => {
        if (settled) return;
        clearTimeout(startupTimer);
        video.oncanplay = null;
        this.overlayEl.classList.remove('buffering');
        const startSubtitles = () => {
          if (!settled) rafId = requestAnimationFrame(tickSubtitles);
        };
        video.play().then(startSubtitles).catch(() => {
          if (settled) return;
          // Autoplay policy fallback: play muted so CG never stalls!
          video.muted = true;
          video.play().then(startSubtitles).catch(() => finish(false, false));
        });
      };
      startupTimer = setTimeout(() => finish(false, false), VIDEO_START_TIMEOUT_MS);
      video.src = cfg.src;
      video.load();
    });
  }

  _playStoryboard(cfg) {
    const slides = cfg.slides || cfg.fallbackStoryboard || [];
    return new Promise((resolve) => {
      this.videoEl.style.display = 'none';
      this.storyboardEl.style.display = 'flex';
      this.overlayEl.classList.add('open');

      let settled = false;
      let timer = null;
      let rafId = null;

      const finish = (skipped) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (rafId) cancelAnimationFrame(rafId);
        resolve({ skipped });
      };

      this.activeSession = { skippable: cfg.skippable !== false, finish };

      const totalMs = slides.reduce((acc, s) => acc + (s.durationSec || 3.2) * 1000, 0);
      const startAll = performance.now();
      const tickBar = () => {
        if (settled) return;
        const elapsed = performance.now() - startAll;
        this.progressFillEl.style.width = `${Math.min(100, (elapsed / Math.max(1, totalMs)) * 100).toFixed(1)}%`;
        rafId = requestAnimationFrame(tickBar);
      };
      rafId = requestAnimationFrame(tickBar);

      let idx = 0;
      const showNext = () => {
        if (settled) return;
        if (idx >= slides.length) {
          finish(false);
          return;
        }
        const s = slides[idx++];
        this.sbImgEl.src = s.image || './assets/portrait_achen_256.jpg';
        this.sbImgEl.classList.remove('kb-zoom');
        void this.sbImgEl.offsetWidth;
        this.sbImgEl.classList.add('kb-zoom');
        this._setSubtitle(s.speaker || '', s.text || '');
        if (s.voiceKey && this.audio) {
          this.audio.playVoice(s.voiceKey, '', s.speaker || '', s.text || '');
        }
        timer = setTimeout(showNext, Math.round((s.durationSec || 3.2) * 1000));
      };
      showNext();
    });
  }
}
