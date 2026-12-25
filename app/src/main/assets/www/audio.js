(function () {
  'use strict';

  let ctx = null;
  let musicTimer = null;
  let musicPlaying = false;
  let musicStep = 0;
  let resumePending = false;

  function ensureCtx() {
    try {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return null;
      if (!ctx) ctx = new AC();
      if (ctx.state === 'suspended' && !resumePending) {
        resumePending = true;
        ctx.resume()
          .then(() => {
            resumePending = false;
            if (musicPlaying && musicStep === 0 && window.LudoStorage.getSettings().backgroundMusic) {
              tickMusic();
            }
          })
          .catch(() => {
            resumePending = false;
          });
      }
      return ctx;
    } catch (_) {
      return null;
    }
  }

  function tone(freq, startOffset, duration, type, volume, slideToFreq) {
    const c = ensureCtx();
    if (!c) return;
    const now = c.currentTime + (startOffset || 0);
    const osc = c.createOscillator();
    const gain = c.createGain();
    osc.type = type || 'triangle';
    osc.frequency.setValueAtTime(freq, now);
    if (slideToFreq) {
      osc.frequency.exponentialRampToValueAtTime(Math.max(40, slideToFreq), now + duration);
    }
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(volume || 0.12, now + 0.012);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + duration);
    osc.connect(gain);
    gain.connect(c.destination);
    osc.start(now);
    osc.stop(now + duration + 0.03);
  }

  function playNoiseTick(startOffset, duration, volume, filterFreq) {
    const c = ensureCtx();
    if (!c) return;
    const sampleRate = c.sampleRate;
    const length = Math.max(1, Math.floor(sampleRate * duration));
    const buffer = c.createBuffer(1, length, sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < length; i++) {
      data[i] = (Math.random() * 2 - 1) * (1 - i / length);
    }
    const src = c.createBufferSource();
    src.buffer = buffer;

    const filter = c.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.value = filterFreq || 1200;
    filter.Q.value = 1.8;

    const gain = c.createGain();
    const now = c.currentTime + (startOffset || 0);
    gain.gain.setValueAtTime(volume || 0.12, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + duration);

    src.connect(filter);
    filter.connect(gain);
    gain.connect(c.destination);
    src.start(now);
  }

  function isSfxOn() {
    return window.LudoStorage.getSettings().soundEffects;
  }

  function play(name) {
    if (!isSfxOn()) return;
    try {
      switch (name) {
        case 'tap':
          tone(520, 0, 0.045, 'triangle', 0.06, 420);
          break;
        case 'roll':
          for (let i = 0; i < 5; i++) {
            playNoiseTick(i * 0.065, 0.045, 0.11 - i * 0.012, 950 + i * 160);
            tone(220 + (i % 3) * 55, i * 0.065, 0.04, 'triangle', 0.045, 160);
          }
          tone(380, 0.36, 0.08, 'sine', 0.08, 490);
          break;
        case 'step':
          tone(330, 0, 0.065, 'triangle', 0.09, 250);
          break;
        case 'exit':
          tone(440, 0, 0.09, 'triangle', 0.1, 590);
          tone(660, 0.07, 0.11, 'sine', 0.09);
          break;
        case 'capture':
          tone(520, 0, 0.14, 'sawtooth', 0.07, 180);
          tone(780, 0.08, 0.12, 'triangle', 0.11, 1040);
          tone(1040, 0.18, 0.22, 'sine', 0.12);
          break;
        case 'home':
          tone(523.25, 0, 0.16, 'triangle', 0.11);
          tone(659.25, 0.09, 0.18, 'triangle', 0.11);
          tone(783.99, 0.18, 0.28, 'sine', 0.12);
          break;
        case 'win':
          [523.25, 659.25, 783.99, 1046.5, 1318.5].forEach((f, idx) => {
            tone(f, idx * 0.1, 0.35, idx % 2 === 0 ? 'triangle' : 'sine', 0.11);
          });
          break;
        case 'penalty':
          tone(280, 0, 0.14, 'sawtooth', 0.06, 175);
          tone(210, 0.16, 0.22, 'sawtooth', 0.06, 130);
          break;
        default:
          break;
      }
    } catch (_) {}
  }

  // Gentle warm pentatonic ambient tabletop loop
  const CHORDS = [
    [261.63, 329.63, 392.00, 493.88], // Cmaj7
    [220.00, 261.63, 329.63, 392.00], // Am7
    [174.61, 220.00, 261.63, 329.63], // Fmaj7
    [196.00, 246.94, 293.66, 392.00]  // G6
  ];
  const MELODY = [523.25, 0, 659.25, 587.33, 523.25, 0, 392.00, 0, 440.00, 0, 523.25, 392.00, 329.63, 0, 392.00, 0];

  function tickMusic() {
    if (!musicPlaying || !window.LudoStorage.getSettings().backgroundMusic) {
      stopMusic();
      return;
    }
    const c = ensureCtx();
    if (!c || c.state !== 'running') return;
    const chord = CHORDS[Math.floor(musicStep / 4) % CHORDS.length];
    if (musicStep % 4 === 0) {
      chord.forEach((f, idx) => {
        tone(f, idx * 0.08, 1.85, 'sine', 0.022);
      });
    }
    const mel = MELODY[musicStep % MELODY.length];
    if (mel > 0) {
      tone(mel, 0.02, 0.55, 'triangle', 0.026);
    }
    musicStep++;
  }

  function startMusic() {
    if (musicPlaying) return;
    if (!window.LudoStorage.getSettings().backgroundMusic) return;
    musicPlaying = true;
    if (musicTimer !== null) {
      window.clearInterval(musicTimer);
      musicTimer = null;
    }
    ensureCtx();
    tickMusic();
    musicTimer = window.setInterval(tickMusic, 650);
  }

  function stopMusic() {
    musicPlaying = false;
    if (musicTimer !== null) {
      window.clearInterval(musicTimer);
      musicTimer = null;
    }
  }

  function pauseAll() {
    stopMusic();
    try {
      if (ctx && ctx.state === 'running') {
        ctx.suspend().catch(() => {});
      }
    } catch (_) {}
  }

  function syncMusic() {
    if (window.LudoStorage.getSettings().backgroundMusic) {
      startMusic();
    } else {
      stopMusic();
    }
  }

  function unlock() {
    ensureCtx();
    if (window.LudoStorage.getSettings().backgroundMusic && !musicPlaying) {
      startMusic();
    }
  }

  window.LudoAudio = { play, startMusic, stopMusic, pauseAll, syncMusic, unlock };
})();
