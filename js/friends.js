// js/friends.js
//
// "Invite Friends" gimmick: a swarm of fake mouse cursors that roam the page
// as if other people were browsing the site alongside the user.
//
// Two behaviours:
//   - followers: trail the user's cursor with a lerp and orbit/sway around it
//   - wanderers: move in straight lines, pause for a random while, repeat
// On touch devices (no cursor to follow) only wanderers are spawned.
//
// Everything is drawn on ONE fixed <canvas> with pointer-events: none, so the
// page underneath stays fully clickable. The animation loop only runs while
// at least one fake cursor exists — when the last one leaves the screen the
// loop stops and the canvas is hidden, so there is zero cost when inactive.
//
// The on/off state lives in sessionStorage: it survives navigation and
// reloads in the same tab, but a fresh visit starts without friends.
// The landing page never shows them (they walk off-screen if the user goes
// there, and come back on the next page).

import { dictionary } from '../data/dictionary.js';

// ---------------------------------------------------------------------------
// TWEAKABLES — play with these to test different crowds
// ---------------------------------------------------------------------------
const CONFIG = {
    followerCount: 10,          // desktop: cursors that orbit the user's cursor
    wandererCount: 20,         // desktop: cursors that roam on their own
    mobileWandererCount: 12,    // touch devices: only wanderers are spawned

    cursorScale: 1,            // 1 ≈ default OS arrow size (at 100% browser zoom)
    darkCursorRatio: 0.35,     // share of black (macOS-style) arrows vs white ones
    spawnStagger: 1.5,         // seconds over which friends trickle in

    // followers
    followRadius: [40, 150],   // px distance they hang around the user's cursor
    followStiffness: [1.5, 4], // higher = snappier follow (lerp speed)
    followSway: [6, 22],       // px of wobble around their orbit spot

    // wanderers
    wanderDistance: [60, 420], // px per straight-line move
    wanderSpeed: [250, 700],   // px per second while moving
    wanderPause: [0.8, 3.5],   // seconds standing still between moves
    wanderSway: [1.5, 4],      // px of idle jitter so they never look frozen

    // exit ("Kick them out")
    exitSpeed: [500, 900],     // px per second when leaving
    exitDelay: [0, 0.6],       // seconds of random hesitation before leaving
};

const STORAGE_KEY = 'friends-active';
const TAU = Math.PI * 2;

// Classic arrow cursor, tip at (0,0) = hotspot. Units ≈ CSS px at scale 1.
const ARROW = [[0, 0], [0, 16.5], [4, 12.8], [6.8, 19], [9.4, 17.9], [6.7, 11.9], [11.6, 11.9]];
const ARROW_W = 12;
const ARROW_H = 19.5;
const SPRITE_PAD = 3; // room for outline + shadow

// ---------------------------------------------------------------------------
// state
// ---------------------------------------------------------------------------
let active = readActive();
let crowdPresent = false;   // true while a non-exiting crowd is on screen
let cursors = [];
let canvas = null;
let ctx = null;
let sprites = null;         // { light, dark }
let dpr = 1;
let vw = window.innerWidth;
let vh = window.innerHeight;
let rafId = null;
let lastFrame = 0;
let time = 0;
const mouse = { x: vw / 2, y: vh / 2 };

const rand = ([min, max]) => min + Math.random() * (max - min);
const easeInOutCubic = (p) => (p < 0.5 ? 4 * p * p * p : 1 - Math.pow(-2 * p + 2, 3) / 2);

function readActive() {
    try { return sessionStorage.getItem(STORAGE_KEY) === '1'; } catch { return false; }
}

function saveActive() {
    try { sessionStorage.setItem(STORAGE_KEY, active ? '1' : '0'); } catch { /* private mode */ }
}

function hasRealCursor() {
    return window.matchMedia('(hover: hover) and (pointer: fine)').matches;
}

// ---------------------------------------------------------------------------
// canvas + sprites
// ---------------------------------------------------------------------------
function ensureCanvas() {
    if (canvas) return;
    canvas = document.createElement('canvas');
    canvas.id = 'friends-layer';
    canvas.setAttribute('aria-hidden', 'true');
    document.body.appendChild(canvas);
    ctx = canvas.getContext('2d');
    resize();
    window.addEventListener('resize', resize);
}

function resize() {
    vw = window.innerWidth;
    vh = window.innerHeight;
    if (!canvas) return;
    const newDpr = window.devicePixelRatio || 1;
    if (!sprites || newDpr !== dpr) {
        dpr = newDpr;
        sprites = { light: makeSprite('#fff', '#000'), dark: makeSprite('#000', '#fff') };
    }
    canvas.width = Math.round(vw * dpr);
    canvas.height = Math.round(vh * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
}

// Pre-render each arrow once; every frame is then just a cheap drawImage.
function makeSprite(fill, stroke) {
    const s = CONFIG.cursorScale;
    const px = dpr * s;
    const c = document.createElement('canvas');
    c.width = Math.ceil((ARROW_W + SPRITE_PAD * 2) * px);
    c.height = Math.ceil((ARROW_H + SPRITE_PAD * 2) * px);
    const g = c.getContext('2d');
    g.scale(px, px);
    g.translate(SPRITE_PAD, SPRITE_PAD);

    g.beginPath();
    ARROW.forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y)));
    g.closePath();

    g.shadowColor = 'rgba(0, 0, 0, 0.3)';
    g.shadowBlur = 2 * px;
    g.shadowOffsetY = 1 * px;
    g.fillStyle = fill;
    g.fill();

    g.shadowColor = 'transparent';
    g.lineWidth = 1.1;
    g.lineJoin = 'miter';
    g.strokeStyle = stroke;
    g.stroke();
    return c;
}

// ---------------------------------------------------------------------------
// cursor lifecycle
// ---------------------------------------------------------------------------
function offscreenPoint() {
    const w = (ARROW_W + SPRITE_PAD) * CONFIG.cursorScale + 10;
    const h = (ARROW_H + SPRITE_PAD) * CONFIG.cursorScale + 10;
    switch (Math.floor(Math.random() * 4)) {
        case 0: return { x: Math.random() * vw, y: -h };      // top
        case 1: return { x: vw + 10, y: Math.random() * vh }; // right
        case 2: return { x: Math.random() * vw, y: vh + 10 }; // bottom
        default: return { x: -w, y: Math.random() * vh };     // left
    }
}

function createCursor(type) {
    const start = offscreenPoint();
    const c = {
        type,
        mode: type,              // 'follow' | 'wander' | 'exit'
        x: start.x, y: start.y,  // rendered position (hotspot)
        delay: Math.random() * CONFIG.spawnStagger,
        sprite: Math.random() < CONFIG.darkCursorRatio ? 'dark' : 'light',
        phase: Math.random() * TAU,
        phase2: Math.random() * TAU,
    };

    if (type === 'follow') {
        c.radius = rand(CONFIG.followRadius);
        c.baseAngle = Math.random() * TAU;
        c.drift = rand([0.05, 0.25]) * (Math.random() < 0.5 ? -1 : 1); // slow orbit
        c.swing = rand([0.4, 1.2]);                                    // back-and-forth
        c.swingFreq = rand([0.15, 0.45]);
        c.stiffness = rand(CONFIG.followStiffness);
        c.sway = rand(CONFIG.followSway);
        c.swayFreq = rand([0.3, 0.9]);
    } else {
        c.baseX = start.x;
        c.baseY = start.y;
        c.sway = rand(CONFIG.wanderSway);
        c.swayFreq = rand([0.4, 1.2]);
        startWanderMove(c, randomInsidePoint());
    }
    return c;
}

function randomInsidePoint() {
    const m = 30;
    return { x: m + Math.random() * Math.max(1, vw - m * 2), y: m + Math.random() * Math.max(1, vh - m * 2) };
}

function startWanderMove(c, target) {
    c.state = 'move';
    c.fromX = c.baseX;
    c.fromY = c.baseY;
    c.toX = target.x;
    c.toY = target.y;
    c.t = 0;
    c.dur = Math.max(0.25, Math.hypot(c.toX - c.fromX, c.toY - c.fromY) / rand(CONFIG.wanderSpeed));
}

function pickWanderTarget(c) {
    const m = 30;
    const maxDist = Math.min(CONFIG.wanderDistance[1], Math.max(120, Math.min(vw, vh) * 0.6));
    const dist = rand([CONFIG.wanderDistance[0], maxDist]);
    const a = Math.random() * TAU;
    return {
        x: Math.min(vw - m, Math.max(m, c.baseX + Math.cos(a) * dist)),
        y: Math.min(vh - m, Math.max(m, c.baseY + Math.sin(a) * dist)),
    };
}

function spawnCrowd() {
    ensureCanvas();
    const follow = hasRealCursor() ? CONFIG.followerCount : 0;
    const wander = hasRealCursor() ? CONFIG.wandererCount : CONFIG.mobileWandererCount;
    for (let i = 0; i < follow; i++) cursors.push(createCursor('follow'));
    for (let i = 0; i < wander; i++) cursors.push(createCursor('wander'));
    crowdPresent = true;
    startLoop();
}

function dismissCrowd() {
    crowdPresent = false;
    for (const c of cursors) {
        if (c.mode === 'exit') continue;
        if (c.delay > 0) {        // never made it on screen: just drop it
            c.remove = true;
            continue;
        }
        c.exitIn = rand(CONFIG.exitDelay); // keeps behaving normally until then
    }
}

// Head straight for the closest viewport edge and leave through it.
function beginExit(c) {
    const edges = [
        { d: c.x, x: -((ARROW_W + SPRITE_PAD) * CONFIG.cursorScale + 10), y: c.y },
        { d: vw - c.x, x: vw + 10, y: c.y },
        { d: c.y, x: c.x, y: -((ARROW_H + SPRITE_PAD) * CONFIG.cursorScale + 10) },
        { d: vh - c.y, x: c.x, y: vh + 10 },
    ];
    const edge = edges.reduce((a, b) => (b.d < a.d ? b : a));
    const drift = (Math.random() - 0.5) * 120; // don't leave perfectly perpendicular
    const isVertical = edge === edges[2] || edge === edges[3];

    c.mode = 'exit';
    c.fromX = c.x;
    c.fromY = c.y;
    c.toX = isVertical ? edge.x + drift : edge.x;
    c.toY = isVertical ? edge.y : edge.y + drift;
    c.t = 0;
    c.dur = Math.max(0.35, Math.hypot(c.toX - c.fromX, c.toY - c.fromY) / rand(CONFIG.exitSpeed));
}

// ---------------------------------------------------------------------------
// per-frame update
// ---------------------------------------------------------------------------
function updateFollower(c, dt) {
    const angle = c.baseAngle + time * c.drift + Math.sin(time * c.swingFreq + c.phase) * c.swing;
    const r = c.radius + Math.sin(time * c.swayFreq + c.phase2) * c.sway;
    const tx = mouse.x + Math.cos(angle) * r + Math.sin(time * c.swayFreq * 1.7 + c.phase) * c.sway * 0.5;
    const ty = mouse.y + Math.sin(angle) * r * 0.8 + Math.cos(time * c.swayFreq * 1.3 + c.phase2) * c.sway * 0.5;
    const k = 1 - Math.exp(-c.stiffness * dt); // frame-rate independent lerp
    c.x += (tx - c.x) * k;
    c.y += (ty - c.y) * k;
}

function updateWanderer(c, dt) {
    c.t += dt;
    if (c.state === 'move') {
        const p = Math.min(1, c.t / c.dur);
        const e = easeInOutCubic(p);
        c.baseX = c.fromX + (c.toX - c.fromX) * e;
        c.baseY = c.fromY + (c.toY - c.fromY) * e;
        if (p >= 1) {
            c.state = 'pause';
            c.t = 0;
            c.dur = rand(CONFIG.wanderPause);
        }
    } else if (c.t >= c.dur) {
        startWanderMove(c, pickWanderTarget(c));
    }
    c.x = c.baseX + Math.sin(time * c.swayFreq + c.phase) * c.sway;
    c.y = c.baseY + Math.cos(time * c.swayFreq * 0.8 + c.phase2) * c.sway;
}

function updateExit(c, dt) {
    c.t += dt;
    const p = Math.min(1, c.t / c.dur);
    const e = easeInOutCubic(p);
    c.x = c.fromX + (c.toX - c.fromX) * e;
    c.y = c.fromY + (c.toY - c.fromY) * e;
    if (p >= 1) c.remove = true;
}

function frame(now) {
    const dt = Math.min(0.05, (now - lastFrame) / 1000 || 0); // clamp after tab switches
    lastFrame = now;
    time += dt;

    ctx.clearRect(0, 0, vw, vh);
    const s = CONFIG.cursorScale;
    const offset = SPRITE_PAD * s;
    const w = (ARROW_W + SPRITE_PAD * 2) * s;
    const h = (ARROW_H + SPRITE_PAD * 2) * s;

    for (let i = cursors.length - 1; i >= 0; i--) {
        const c = cursors[i];
        if (c.remove) { cursors.splice(i, 1); continue; }
        if (c.delay > 0) { c.delay -= dt; continue; }

        if (c.exitIn !== undefined && c.mode !== 'exit') {
            c.exitIn -= dt;
            if (c.exitIn <= 0) beginExit(c);
        }

        if (c.mode === 'follow') updateFollower(c, dt);
        else if (c.mode === 'wander') updateWanderer(c, dt);
        else updateExit(c, dt);

        if (c.remove) { cursors.splice(i, 1); continue; }
        if (c.x > -w && c.x < vw && c.y > -h && c.y < vh) {
            ctx.drawImage(sprites[c.sprite], c.x - offset, c.y - offset, w, h);
        }
    }

    if (cursors.length) {
        rafId = requestAnimationFrame(frame);
    } else {
        stopLoop();
    }
}

function startLoop() {
    if (rafId) return;
    canvas.style.display = 'block';
    lastFrame = performance.now();
    rafId = requestAnimationFrame(frame);
}

function stopLoop() {
    cancelAnimationFrame(rafId);
    rafId = null;
    if (canvas) {
        ctx.clearRect(0, 0, vw, vh);
        canvas.style.display = 'none';
    }
}

// ---------------------------------------------------------------------------
// public API
// ---------------------------------------------------------------------------
window.addEventListener('pointermove', (e) => {
    if (e.pointerType === 'touch') return;
    mouse.x = e.clientX;
    mouse.y = e.clientY;
}, { passive: true });

let currentOptions = { isHome: true, lang: 'en' };

function applyState() {
    const shouldShow = active && !currentOptions.isHome;
    if (shouldShow && !crowdPresent) spawnCrowd();
    else if (!shouldShow && crowdPresent) dismissCrowd();
}

function updateButton() {
    const btn = document.getElementById('invite-btn');
    if (!btn) return;
    const label = dictionary.ui[active ? 'kick-friends' : 'invite-friends'][currentOptions.lang];
    if (btn.textContent !== label) btn.textContent = label;
    btn.classList.toggle('is-active', active);
    btn.setAttribute('aria-pressed', String(active));

    if (!btn.dataset.bound) {
        btn.dataset.bound = '1';
        btn.addEventListener('click', () => {
            active = !active;
            saveActive();
            updateButton();
            applyState();
        });
    }
}

/**
 * Call on every route/language change.
 * @param {{ isHome: boolean, lang: string }} options
 */
export function syncFriends(options) {
    currentOptions = options;
    updateButton();
    applyState();
}
