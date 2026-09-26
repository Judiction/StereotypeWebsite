/* ============================================================
   audio.js - Tone.js voice pool + master reverb / delay rack

   Signal path:
     voices -> voiceBus -> delay -> reverb -> limiter -> master out
   Each effect stays in the chain permanently; the vertical sliders
   drive its wet amount, the dropdowns swap the algorithm.
   ============================================================ */

(function (global) {
  'use strict';

  var MAX_VOICES = 20;

  /* ---------------- iOS audio session ----------------

     Every browser on iOS is WebKit, and Web Audio output there lands in the
     "ambient" audio session - the one the ring/silent switch mutes. Most
     iPhones live in silent mode, so the tool was silent for most people who
     opened it on a phone. Two things move the page to the "playback" session,
     which ignores that switch:

       1. navigator.audioSession.type = 'playback' - the explicit API, on
          newer WebKit. Absent everywhere else, hence the feature test.
       2. An <audio> element playing real (but silent) content. Older iOS only
          understands this one. It has to start inside the same user gesture
          as the AudioContext, and it has to stay UNMUTED: a muted element
          counts as silent media and does not promote the session.

     Both are iOS-only, so nothing here runs on desktop or Android. */

  function isIOS() {
    var ua = navigator.userAgent || '';
    // iPadOS 13+ reports itself as a Mac; touch points are what give it away.
    return /iPad|iPhone|iPod/.test(ua) ||
           (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1);
  }

  /**
   * A quarter second of silence as a data URI: mono 16-bit PCM, the WAV
   * flavour every browser decodes. The bytes after the header are already
   * zero, which for signed 16-bit PCM is silence, so only the header is
   * written. About 8 KB, built once and looped forever.
   */
  function silentWavUri(seconds) {
    var rate = 8000;
    var frames = Math.max(1, Math.round(rate * seconds));
    var bytes = frames * 2;
    var size = 44 + bytes;
    var buf = new Uint8Array(size);
    var view = new DataView(buf.buffer);

    function tag(off, s) {
      for (var i = 0; i < s.length; i++) buf[off + i] = s.charCodeAt(i);
    }

    tag(0, 'RIFF');  view.setUint32(4, size - 8, true);
    tag(8, 'WAVE');
    tag(12, 'fmt '); view.setUint32(16, 16, true);   // fmt chunk length
    view.setUint16(20, 1, true);           // PCM
    view.setUint16(22, 1, true);           // mono
    view.setUint32(24, rate, true);        // sample rate
    view.setUint32(28, rate * 2, true);    // byte rate
    view.setUint16(32, 2, true);           // block align
    view.setUint16(34, 16, true);          // bits per sample
    tag(36, 'data'); view.setUint32(40, bytes, true);

    var bin = '';
    for (var j = 0; j < size; j++) bin += String.fromCharCode(buf[j]);
    return 'data:audio/wav;base64,' + btoa(bin);
  }

  // Per-waveform gain trim and tone shaping. Square is by far the loudest
  // and harshest of the three, so it gets pulled down and filtered.
  var TIMBRE = {
    sine:     { level: 0.34, cutoff: 12000 },
    triangle: { level: 0.30, cutoff: 9000 },
    square:   { level: 0.15, cutoff: 3200 }
  };

  /* ---------------- Voice ---------------- */

  function Voice(engine) {
    this.engine = engine;
    this.osc = new Tone.Oscillator({ type: 'sine', frequency: 440 });
    this.filter = new Tone.Filter({ type: 'lowpass', frequency: 12000, Q: 0.6 });
    this.amp = new Tone.Gain(0);

    this.osc.connect(this.filter);
    this.filter.connect(this.amp);
    this.osc.start();

    this.dest = null;             // set on the first attack, per waveform
    this.busy = false;
    this.startedAt = 0;
    this.level = 0.3;
  }

  var FLOOR = 0.0006;   // exponential ramps cannot reach exactly zero

  /* Each waveform has its own fader on the mixer, so a voice re-plugs itself
     whenever it is reused for a different waveform. */
  Voice.prototype._route = function (type) {
    var bus = this.engine.channels[type] || this.engine.voiceBus;
    if (this.dest === bus) return;
    if (this.dest) this.amp.disconnect(this.dest);
    this.amp.connect(bus);
    this.dest = bus;
  };

  Voice.prototype.attack = function (type, freq, t) {
    var timbre = TIMBRE[type] || TIMBRE.sine;
    this.level = timbre.level;

    this._route(type);
    this.osc.type = type;
    this.filter.frequency.cancelScheduledValues(t);
    this.filter.frequency.setValueAtTime(timbre.cutoff, t);

    this.osc.frequency.cancelScheduledValues(t);
    this.osc.frequency.setValueAtTime(freq, t);

    var g = this.amp.gain;
    g.cancelScheduledValues(t);
    g.setValueAtTime(FLOOR, t);
    g.exponentialRampToValueAtTime(this.level, t + 0.014);

    this.busy = true;
    this.startedAt = t;
  };

  /* A short dip-and-rise so a sloping line articulates each new note
     instead of sliding through them. */
  Voice.prototype.retrigger = function (freq, t) {
    var g = this.amp.gain;
    g.cancelScheduledValues(t);
    g.setValueAtTime(Math.max(g.value, FLOOR), t);
    g.exponentialRampToValueAtTime(FLOOR, t + 0.011);
    this.osc.frequency.setValueAtTime(freq, t + 0.012);
    g.exponentialRampToValueAtTime(this.level, t + 0.028);
  };

  Voice.prototype.release = function (t) {
    var g = this.amp.gain;
    g.cancelScheduledValues(t);
    g.setValueAtTime(Math.max(g.value, FLOOR), t);
    g.exponentialRampToValueAtTime(FLOOR, t + 0.05);
    g.setValueAtTime(0, t + 0.055);
    this.busy = false;
  };

  Voice.prototype.dispose = function () {
    this.osc.dispose();
    this.filter.dispose();
    this.amp.dispose();
  };

  /* ---------------- Engine ---------------- */

  function AudioEngine() {
    this.ready = false;
    this.voices = [];
    this.active = new Map();   // note id (a Stroke) -> { voice, midi }
    // These match the controls' start positions in the markup; the UI pushes
    // its own values in at startup, so the two cannot drift apart.
    this.bpm = 110;
    this.revType = 'hall';
    this.dlyType = 'tape';
    this.revAmount = 0.8;
    this.dlyAmount = 0.4;
    this.channels = {};                                         // waveform -> Gain
    this.voiceGain = { sine: 0.8, square: 0.8, triangle: 0.8 };  // fader positions
    this.sessionClaimed = false;   // iOS: playback session obtained?
    this._keepAlive = null;        // iOS: the silent looping element
  }

  /* ---- iOS audio session ---- */

  /** Must be called synchronously from inside a user gesture. No-op elsewhere. */
  AudioEngine.prototype._claimAudioSession = function () {
    if (!isIOS()) return;

    try {
      if (navigator.audioSession && 'type' in navigator.audioSession) {
        navigator.audioSession.type = 'playback';
        this.sessionClaimed = true;
      }
    } catch (err) {
      // Unsupported value or a locked-down setter: fall through to the element.
    }

    var self = this;
    if (!this._keepAlive) {
      var el = document.createElement('audio');
      el.src = silentWavUri(0.25);
      el.loop = true;
      el.preload = 'auto';
      el.setAttribute('playsinline', '');   // never take over the screen
      el.playsInline = true;
      el.addEventListener('playing', function () { self.sessionClaimed = true; });
      this._keepAlive = el;
    }
    var p = this._keepAlive.play();
    if (p && p.then) {
      p.then(function () { self.sessionClaimed = true; })
       .catch(function () { /* blocked: the tip in app.js is the fallback */ });
    }
  };

  /**
   * Brings audio back after iOS interrupts it - a call, Siri, or switching
   * apps leaves the context in 'interrupted', which a plain visibility check
   * for 'suspended' would miss. Safe to call at any time, and cheap when
   * everything is already running.
   */
  AudioEngine.prototype.resume = function () {
    if (!global.Tone) return;

    // Deliberately not gated on this.ready: a context that started suspended,
    // because the gesture that called init() was one the browser would not
    // accept, is exactly the case a later tap has to rescue.
    if (this._keepAlive && this._keepAlive.paused) {
      var k = this._keepAlive.play();
      if (k && k.catch) k.catch(function () {});
    }
    if (Tone.context.state !== 'running') {
      var p = Tone.context.resume();
      if (p && p.catch) p.catch(function () {});
    }
  };

  AudioEngine.prototype.init = function () {
    var self = this;
    if (this.ready) return Promise.resolve();
    if (this._starting) return this._starting;

    // Runs before Tone.start()'s promise takes us off the user gesture, which
    // is the only moment iOS accepts either of these.
    this._claimAudioSession();

    this._starting = Tone.start().then(function () {
      self.out = new Tone.Gain(0.8).toDestination();
      self.limiter = new Tone.Limiter(-2).connect(self.out);
      self.voiceBus = new Tone.Gain(1);

      ['sine', 'square', 'triangle'].forEach(function (type) {
        self.channels[type] = new Tone.Gain(self.voiceGain[type]).connect(self.voiceBus);
      });

      self.reverb = null;
      self.delay = null;
      self.lfo = null;

      self._buildReverb(self.revType);
      self._buildDelay(self.dlyType);
      self._reconnect();

      self.ready = true;
    });

    return this._starting;
  };

  /* ---- routing ---- */

  AudioEngine.prototype._reconnect = function () {
    this.voiceBus.disconnect();
    this.delay.disconnect();
    this.reverb.disconnect();
    this.voiceBus.connect(this.delay);
    this.delay.connect(this.reverb);
    this.reverb.connect(this.limiter);
  };

  /* ---- reverb ---- */

  AudioEngine.prototype._buildReverb = function (type) {
    var node;
    switch (type) {
      case 'room':
        node = new Tone.Freeverb({ roomSize: 0.55, dampening: 2600 });
        break;
      case 'plate':
        node = new Tone.JCReverb({ roomSize: 0.85 });
        break;
      case 'cathedral':
        node = new Tone.Reverb({ decay: 11, preDelay: 0.06 });
        if (node.generate) node.generate();
        break;
      case 'hall':
      default:
        node = new Tone.Reverb({ decay: 4.5, preDelay: 0.025 });
        if (node.generate) node.generate();
        break;
    }
    node.wet.value = this.revAmount;
    this.reverb = node;
  };

  AudioEngine.prototype.setReverbType = function (type) {
    if (!this.ready || type === this.revType) { this.revType = type; return; }
    this.revType = type;
    var old = this.reverb;
    this._buildReverb(type);
    this._reconnect();
    old.disconnect();
    old.dispose();
  };

  AudioEngine.prototype.setReverbAmount = function (v) {
    this.revAmount = v;
    if (this.ready) this.reverb.wet.rampTo(v, 0.05);
  };

  /* ---- delay ----

     The amount slider is a macro, not just a wet mix: "more delay" means more
     repeats, so it winds the feedback up along with the wet level. Each
     algorithm keeps its own character by having its own feedback range -
     slapback is a single hard echo by definition and stays short even at the
     top, while tape runs the longest tail. The top of the range is 0.84 rather
     than something nearer 1 because feedback that high never decays: the tail
     outlasts the drawing that made it. */

  var DELAY_FEEDBACK = {
    digital:  [0.12, 0.80],
    pingpong: [0.12, 0.82],
    tape:     [0.18, 0.84],
    slapback: [0.05, 0.55]
  };

  AudioEngine.prototype._delayFeedback = function (type) {
    var range = DELAY_FEEDBACK[type || this.dlyType] || DELAY_FEEDBACK.digital;
    return range[0] + (range[1] - range[0]) * this.dlyAmount;
  };

  /** A little dry signal survives at the top, so the notes keep their attack. */
  AudioEngine.prototype._delayWet = function () {
    return this.dlyAmount * 0.9;
  };

  AudioEngine.prototype._buildDelay = function (type) {
    var beat = 60 / this.bpm;
    var fb = this._delayFeedback(type);
    var node;

    if (this.lfo) { this.lfo.dispose(); this.lfo = null; }

    switch (type) {
      case 'pingpong':
        node = new Tone.PingPongDelay({ delayTime: beat / 2, feedback: fb, maxDelay: 4 });
        break;
      case 'tape':
        // Warm, wobbling repeats: an LFO nudges the delay time by a few ms.
        node = new Tone.FeedbackDelay({ delayTime: beat * 0.75, feedback: fb, maxDelay: 4 });
        try {
          this.lfo = new Tone.LFO({ frequency: 0.4, min: -0.004, max: 0.004 }).start();
          this.lfo.connect(node.delayTime);
        } catch (err) {
          // No wobble on browsers that refuse the param connection - the
          // delay itself still works.
          if (this.lfo) { this.lfo.dispose(); this.lfo = null; }
        }
        break;
      case 'slapback':
        node = new Tone.FeedbackDelay({ delayTime: 0.095, feedback: fb, maxDelay: 4 });
        break;
      case 'digital':
      default:
        node = new Tone.FeedbackDelay({ delayTime: beat / 2, feedback: fb, maxDelay: 4 });
        break;
    }
    node.wet.value = this._delayWet();
    this.delay = node;
  };

  AudioEngine.prototype.setDelayType = function (type) {
    if (!this.ready || type === this.dlyType) { this.dlyType = type; return; }
    this.dlyType = type;
    var old = this.delay;
    this._buildDelay(type);
    this._reconnect();
    old.disconnect();
    old.dispose();
  };

  AudioEngine.prototype.setDelayAmount = function (v) {
    this.dlyAmount = v;
    if (!this.ready) return;
    this.delay.wet.rampTo(this._delayWet(), 0.05);
    // Slower than the wet ramp: feedback jumping in 50ms audibly steps the
    // tail, while a quarter second reads as the repeats swelling.
    this.delay.feedback.rampTo(this._delayFeedback(), 0.25);
  };

  /** Keeps tempo-synced delay times in step with the transport tempo. */
  AudioEngine.prototype.setBpm = function (bpm) {
    this.bpm = bpm;
    if (!this.ready) return;
    var beat = 60 / bpm;
    if (this.dlyType === 'digital' || this.dlyType === 'pingpong') {
      this.delay.delayTime.rampTo(beat / 2, 0.1);
    } else if (this.dlyType === 'tape') {
      this.delay.delayTime.rampTo(beat * 0.75, 0.1);
    }
  };

  AudioEngine.prototype.setVolume = function (v) {
    if (this.ready) this.out.gain.rampTo(v, 0.05);
  };

  /** Per-waveform fader, 0..1. Safe to call before the engine is running. */
  AudioEngine.prototype.setVoiceVolume = function (type, v) {
    if (!(type in this.voiceGain)) return;
    this.voiceGain[type] = v;
    if (this.ready && this.channels[type]) this.channels[type].gain.rampTo(v, 0.04);
  };

  /* ---- voice pool ---- */

  AudioEngine.prototype._take = function () {
    var i, v;
    for (i = 0; i < this.voices.length; i++) {
      if (!this.voices[i].busy) return this.voices[i];
    }
    if (this.voices.length < MAX_VOICES) {
      v = new Voice(this);
      this.voices.push(v);
      return v;
    }
    // Steal the oldest sounding voice.
    var oldest = this.voices[0];
    for (i = 1; i < this.voices.length; i++) {
      if (this.voices[i].startedAt < oldest.startedAt) oldest = this.voices[i];
    }
    this.active.forEach(function (rec, id, map) {
      if (rec.voice === oldest) map.delete(id);
    });
    return oldest;
  };

  /**
   * Drives one sounding note per id. Call every frame with the pitch the id
   * should currently produce; call noteOff when it should stop.
   */
  AudioEngine.prototype.noteUpdate = function (id, type, midi, freq) {
    if (!this.ready) return;
    var t = Tone.now();
    var rec = this.active.get(id);

    if (!rec) {
      var voice = this._take();
      voice.attack(type, freq, t);
      this.active.set(id, { voice: voice, midi: midi, type: type });
      return;
    }
    if (rec.midi !== midi || rec.type !== type) {
      if (rec.type !== type) {
        rec.voice.attack(type, freq, t);
      } else {
        rec.voice.retrigger(freq, t);
      }
      rec.midi = midi;
      rec.type = type;
    }
  };

  AudioEngine.prototype.noteOff = function (id) {
    var rec = this.active.get(id);
    if (!rec) return;
    if (this.ready) rec.voice.release(Tone.now());
    this.active.delete(id);
  };

  AudioEngine.prototype.allOff = function () {
    var self = this;
    this.active.forEach(function (rec) {
      if (self.ready) rec.voice.release(Tone.now());
    });
    this.active.clear();
  };

  AudioEngine.prototype.voiceCount = function () {
    return this.active.size;
  };

  AudioEngine.isIOS = isIOS;

  global.AudioEngine = AudioEngine;
})(window);
