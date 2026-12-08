/* Throw — fling files from one of your devices to another.
   Files travel device-to-device over WebRTC; the only thing that touches a
   server is the handshake that lets the two browsers find each other. */
(() => {
  'use strict';

  // ───────────────────────── helpers ─────────────────────────
  const $ = (id) => document.getElementById(id);
  const el = (tag, cls) => { const n = document.createElement(tag); if (cls) n.className = cls; return n; };
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
  const store = {
    get(k) { try { return localStorage.getItem(k); } catch { return null; } },
    set(k, v) { try { localStorage.setItem(k, v); } catch { /* private mode */ } },
  };

  const handheld = matchMedia('(pointer: coarse)').matches && Math.min(innerWidth, innerHeight) < 820;
  const BUILD = 8;

  // ── a running log, opened by tapping the name (or the status line) five times ──
  const born = performance.now();
  const logLines = [];
  let diagEl = null;
  const errText = (err) => (err && (err.name || err.type)) || 'Error';
  function log(...parts) {
    const at = ((performance.now() - born) / 1000).toFixed(1).padStart(6);
    logLines.push(at + '  ' + parts.map((p) => (typeof p === 'string' ? p : JSON.stringify(p))).join(' '));
    if (logLines.length > 260) logLines.shift();
    if (diagEl && !diagEl.hidden) paintDiag();
  }
  function paintDiag() {
    const pre = diagEl.querySelector('pre');
    pre.textContent = logLines.join('\n');
    pre.scrollTop = pre.scrollHeight;
  }
  function toggleDiag() {
    if (!diagEl) {
      diagEl = el('div', 'diag');
      diagEl.hidden = true;
      const bar = el('div', 'diag-bar');
      const title = el('b');
      title.textContent = 'What Happened';
      const copy = el('button');
      copy.type = 'button';
      copy.textContent = 'Copy';
      copy.addEventListener('click', async () => {
        try { await navigator.clipboard.writeText(logLines.join('\n')); copy.textContent = 'Copied'; }
        catch { copy.textContent = 'Couldn’t copy'; }
        setTimeout(() => { copy.textContent = 'Copy'; }, 1800);
      });
      const close = el('button');
      close.type = 'button';
      close.textContent = 'Close';
      close.addEventListener('click', toggleDiag);
      bar.append(title, copy, close);
      diagEl.append(bar, el('pre'));
      document.body.append(diagEl);
    }
    diagEl.hidden = !diagEl.hidden;
    if (!diagEl.hidden) paintDiag();
  }
  function fiveTaps(node) {
    let n = 0;
    let last = 0;
    node.addEventListener('click', () => {
      const now = performance.now();
      n = now - last < 600 ? n + 1 : 1;
      last = now;
      if (n >= 5) { n = 0; toggleDiag(); }
    });
  }
  addEventListener('error', (ev) => log('page error:', ev.message || ''));
  addEventListener('unhandledrejection', (ev) => log('page error:', errText(ev.reason), (ev.reason && ev.reason.message) || ''));
  log('Throw ' + BUILD + ' ·', navigator.userAgent);

  // The banner that drops in from the top of whichever page is showing.
  function toast(text, ms = 2600) {
    const t = $('toast');
    t.textContent = text;
    t.classList.add('show');
    clearTimeout(toast.timer);
    toast.timer = setTimeout(() => t.classList.remove('show'), ms);
  }

  // ── installing to the home screen ──
  // The site keeps a copy of itself on the device, so it opens like an app.
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('sw.js').catch((err) => log('no offline copy:', errText(err)));
  }
  const standalone = matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
  const appleTouch = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const installButtons = [...document.querySelectorAll('.js-install')];
  let installEvent = null;
  const offerInstall = (on) => { for (const b of installButtons) b.hidden = !on; };
  addEventListener('beforeinstallprompt', (ev) => {
    ev.preventDefault();
    installEvent = ev;
    if (handheld && !standalone) offerInstall(true);
  });
  addEventListener('appinstalled', () => { installEvent = null; offerInstall(false); log('added to the home screen'); });
  // Apple's browsers have no install prompt to call, so the button gives the two taps instead.
  if (handheld && !standalone && appleTouch) offerInstall(true);
  for (const b of installButtons) {
    b.addEventListener('click', async () => {
      if (!installEvent) {
        toast(appleTouch ? 'Tap the Share button, then “Add to Home Screen”.' : 'Open the browser menu, then “Add to Home screen”.', 6000);
        return;
      }
      const ev = installEvent;
      installEvent = null;
      ev.prompt();
      const choice = await ev.userChoice.catch(() => null);
      log('install prompt:', choice ? choice.outcome : 'closed');
      if (choice && choice.outcome === 'accepted') offerInstall(false);
    });
  }

  // Both ends should run the same version, so a page that finds itself behind
  // reloads, once, when it has nothing to lose.
  async function checkVersion(mayReload) {
    try {
      const r = await fetch('version.json?t=' + Date.now(), { cache: 'no-store' });
      const v = (await r.json()).v;
      if (!(v > BUILD)) return;
      log('a newer version is out:', v);
      if (sessionStorage.getItem('throw.reloaded') === String(v) || !mayReload()) return;
      sessionStorage.setItem('throw.reloaded', String(v));
      location.reload();
    } catch { /* offline, or storage is closed to us */ }
  }

  // Reads a picked file into memory. A phone will sometimes refuse one way of
  // reading and allow another, so several are tried, more than once.
  const named = (name, msg) => { const err = new Error(msg || name); err.name = name; return err; };
  const within = (p, ms) => Promise.race([p, sleep(ms).then(() => { throw named('TimedOut'); })]);
  const WAYS = [
    ['reader', (f) => new Promise((res, rej) => {
      const fr = new FileReader();
      fr.onload = () => res(fr.result);
      fr.onerror = () => rej(fr.error || named('ReadFailed'));
      fr.onabort = () => rej(named('ReadAborted'));
      fr.readAsArrayBuffer(f);
    })],
    ['buffer', (f) => f.arrayBuffer()],
    ['response', (f) => new Response(f).arrayBuffer()],
    ['fetch', async (f) => {
      const u = URL.createObjectURL(f);
      try { return await (await fetch(u)).arrayBuffer(); } finally { URL.revokeObjectURL(u); }
    }],
  ];
  async function readWhole(file) {
    let last = null;
    for (const pause of [0, 500, 1500]) {
      if (pause) await sleep(pause);
      for (const [how, fn] of WAYS) {
        try {
          const buf = await within(Promise.resolve().then(() => fn(file)), 20000 + file.size / 50000);
          if (buf && (buf.byteLength || !file.size)) return { buf, how };
          last = named('EmptyRead');
        } catch (err) {
          last = err;
        }
        log('read', how, 'refused:', errText(last));
      }
    }
    throw last || named('Unreadable');
  }
  const PREFIX = 'thrw-';
  const ALPHA = 'ABCDEFGHJKMNPQRSTVWXYZ23456789'; // no look-alikes (0/O, 1/I/L, U/V)
  const CODE_RE = /^[A-HJKMNP-TV-Z2-9]{8}$/;
  const newCode = () => {
    const a = new Uint32Array(8);
    crypto.getRandomValues(a);
    return Array.from(a, (n) => ALPHA[n % ALPHA.length]).join('');
  };
  const cleanCode = (s) => String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8);
  const prettyCode = (c) => c.slice(0, 4) + '-' + c.slice(4);
  const baseUrl = () => location.origin + location.pathname;
  const siteName = () => (location.host + location.pathname).replace(/index\.html$/, '').replace(/\/$/, '');

  function deviceInfo() {
    const ua = navigator.userAgent;
    if (/Android/.test(ua)) {
      const kind = /Mobile/.test(ua) ? 'phone' : 'tablet';
      const m = ua.match(/Android [\d.]+; ([^;)]+)/);
      const model = m && m[1].trim();
      return { kind, name: model && model.length > 1 ? model : 'Android ' + kind };
    }
    if (/iPhone|iPod/.test(ua)) return { kind: 'phone', name: 'iPhone' };
    if (/iPad/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)) return { kind: 'tablet', name: 'iPad' };
    if (/Mac/.test(ua)) return { kind: 'computer', name: 'Mac' };
    if (/Windows/.test(ua)) return { kind: 'computer', name: 'Windows PC' };
    return { kind: 'computer', name: 'Computer' };
  }

  const IMG_EXT = /\.(jpe?g|png|gif|webp|avif|bmp|svg)$/i;
  const VID_EXT = /\.(mp4|mov|m4v|webm)$/i;
  function kindOf(mime, name) {
    if (/^image\//.test(mime) || (!mime && IMG_EXT.test(name))) return 'image';
    if (/^video\//.test(mime) || (!mime && VID_EXT.test(name))) return 'video';
    return 'file';
  }
  const extOf = (name) => {
    const m = /\.([a-z0-9]{1,5})$/i.exec(name || '');
    return m ? m[1].toUpperCase() : 'FILE';
  };
  const fmtSize = (n) =>
    n < 1024 ? n + ' B'
    : n < 1048576 ? Math.round(n / 1024) + ' KB'
    : n < 1073741824 ? (n / 1048576).toFixed(1) + ' MB'
    : (n / 1073741824).toFixed(2) + ' GB';

  function fileCard(f) {
    const c = el('div', 'filecard');
    const e = el('div', 'ext'); e.textContent = extOf(f.name);
    const b = el('b'); b.textContent = f.name;
    const s = el('span'); s.textContent = fmtSize(f.size);
    c.append(e, b, s);
    return c;
  }

  function qrSvg(text) {
    const q = qrcode(0, 'M');
    q.addData(text);
    q.make();
    const n = q.getModuleCount();
    let d = '';
    for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (q.isDark(r, c)) d += `M${c} ${r}h1v1h-1z`;
    const NS = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('viewBox', `0 0 ${n} ${n}`);
    svg.setAttribute('shape-rendering', 'crispEdges');
    const p = document.createElementNS(NS, 'path');
    p.setAttribute('d', d);
    p.setAttribute('fill', '#000');
    svg.append(p);
    return svg;
  }

  // ── the arrival ring ──
  // While something big is on its way, a ring of light is spun out of a few
  // hundred specks that stream up from the bottom edge, where the phone is.
  // How far round it glows is how much has arrived; when the last of it
  // lands, the ring lets go.
  const TAU = Math.PI * 2;
  const AURORA = [[79, 172, 254], [139, 123, 255], [232, 121, 249], [255, 106, 136], [255, 170, 70], [255, 214, 90], [94, 231, 200]];
  const shades = (gain) => Array.from({ length: 84 }, (_, i) => {
    const f = (i / 84) * AURORA.length;
    const a = AURORA[Math.floor(f) % AURORA.length];
    const b = AURORA[(Math.floor(f) + 1) % AURORA.length];
    const k = f - Math.floor(f);
    return a.map((v, j) => Math.round((v + (b[j] - v) * k) * gain)).join(',');
  });
  const SHADES_DARK = shades(1);
  const SHADES_LIGHT = shades(.86); // a touch deeper, to hold up on white
  const easeOut = (k) => 1 - (1 - k) ** 3;

  function makeRing() {
    const cv = el('canvas', 'rx-ring');
    const g = cv.getContext('2d');
    const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
    let W = 0;
    let H = 0;
    let R = 0;
    let dpr = 1;
    let specks = [];
    let raf = 0;
    let born = 0;
    let last = 0;
    let goal = 0;
    let shown = 0;
    let dark = true;
    let cone = null;
    const blooms = new Map(); // a soft dot of each colour, drawn once and reused
    let letGo = 0; // when the ring let go; 0 while it is still filling
    let after = null;

    function seed() {
      const n = R > 120 ? 900 : 520;
      specks = Array.from({ length: n }, () => {
        const big = Math.random() < .1;
        const stray = Math.random() < .2; // a loose haze around the ring proper
        return {
          a: Math.random() * TAU, // where on the ring it starts
          w: .22 + Math.random() * .5, // how fast it travels round
          r: ((Math.random() + Math.random() + Math.random() - 1.5) / 1.5) * (stray ? 2.7 : 1), // how far off the centre line, mostly close
          dim: stray ? .42 : 1,
          ph: Math.random() * TAU,
          sp: (.5 + Math.random() * 1.6) * (Math.random() < .5 ? -1 : 1),
          s: big ? 1.9 + Math.random() * 1.5 : .55 + Math.random() * 1.1,
          d: Math.random() * .55, // how long it waits before setting off
          sx: Math.random() - .5,
          curl: Math.random() - .5,
          tw: Math.random() * TAU,
          out: .35 + Math.random(),
        };
      });
    }

    function bloom(tone) {
      let b = blooms.get(tone);
      if (!b) {
        b = el('canvas');
        b.width = b.height = 64;
        const c = b.getContext('2d');
        const fall = c.createRadialGradient(32, 32, 0, 32, 32, 32);
        fall.addColorStop(0, `rgba(${tone},1)`);
        fall.addColorStop(.35, `rgba(${tone},.42)`);
        fall.addColorStop(1, `rgba(${tone},0)`);
        c.fillStyle = fall;
        c.fillRect(0, 0, 64, 64);
        blooms.set(tone, b);
      }
      return b;
    }

    function fit() {
      const host = cv.parentNode;
      if (!host || !host.clientWidth || !host.clientHeight) return;
      W = host.clientWidth;
      H = host.clientHeight;
      dpr = Math.min(2, devicePixelRatio || 1);
      const r = clamp(Math.min(W, H) * .31, 64, 190);
      const fresh = !specks.length || Math.abs(r - R) > 36;
      R = r;
      cv.width = Math.round(W * dpr);
      cv.height = Math.round(H * dpr);
      host.style.setProperty('--rx-r', R + 'px');
      cone = null;
      if (g.createConicGradient) {
        cone = g.createConicGradient(-Math.PI / 2, W / 2, H / 2);
        AURORA.forEach((c, i) => cone.addColorStop(i / AURORA.length, `rgb(${c.join(',')})`));
        cone.addColorStop(1, `rgb(${AURORA[0].join(',')})`);
      }
      if (calm) still(); else if (fresh) seed();
    }

    // For anyone who has asked for less motion: a plain ring that fills.
    function still() {
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
      g.clearRect(0, 0, W, H);
      g.lineWidth = 5;
      g.lineCap = 'round';
      g.strokeStyle = dark ? 'rgba(255,255,255,.16)' : 'rgba(60,60,67,.16)';
      g.beginPath(); g.arc(W / 2, H / 2, R, 0, TAU); g.stroke();
      if (goal <= 0) return;
      g.strokeStyle = cone || 'rgb(79,172,254)';
      g.beginPath(); g.arc(W / 2, H / 2, R, -Math.PI / 2, -Math.PI / 2 + goal * TAU); g.stroke();
    }

    function frame(now) {
      raf = 0;
      const dt = Math.min(1, (now - last) / 1000);
      last = now;
      const T = (now - born) / 1000;
      shown += (goal - shown) * (1 - Math.exp(-dt * 7));
      const gone = letGo ? (now - letGo) / 1000 : 0;
      const cx = W / 2;
      const cy = H / 2;
      const tones = dark ? SHADES_DARK : SHADES_LIGHT;

      g.setTransform(dpr, 0, 0, dpr, 0, 0);
      g.clearRect(0, 0, W, H);
      g.globalCompositeOperation = dark ? 'lighter' : 'source-over';

      // The ring leans slowly, like a coin that never quite settles.
      const tx = .34 * Math.sin(T * .47);
      const ty = .34 * Math.cos(T * .39);
      const cX = Math.cos(tx);
      const sX = Math.sin(tx);
      const cY = Math.cos(ty);
      const sY = Math.sin(ty);
      const lit = letGo ? TAU : shown * TAU;
      const push = letGo ? easeOut(Math.min(1, gone / .75)) : 0;
      const fade = letGo ? Math.max(0, 1 - gone / .62) : 1;
      const idle = dark ? '255,255,255' : '60,60,67';
      const lead = Math.min(1, T / .9);

      // Under the specks, the part that has arrived glows as one soft band.
      const beads = Math.ceil((lit / TAU) * 80);
      const span = R * .46 * (1 + push * .5);
      g.globalAlpha = (dark ? .075 : .05) * lead * fade;
      for (let i = 0; i <= beads; i++) {
        const a = beads ? (lit * i) / beads : 0;
        const rr = R * (1 + push * .9);
        const x = rr * Math.sin(a);
        const y = -rr * Math.cos(a);
        const z1 = y * sX;
        const x1 = x * cY + z1 * sY;
        const k = 640 / (640 - (z1 * cY - x * sY));
        g.drawImage(bloom(tones[Math.floor((a / TAU) * tones.length) % tones.length]), cx + x1 * k - span / 2, cy + y * cX * k - span / 2, span, span);
      }
      g.globalAlpha = 1;

      for (const p of specks) {
        const a = p.a + p.w * T;
        const am = ((a % TAU) + TAU) % TAU;
        const tube = p.r * R * .105;
        const tp = p.ph + p.sp * T;
        const rr = R + tube * Math.cos(tp) + push * p.out * R * 1.5;
        const x = rr * Math.sin(a);
        const y = -rr * Math.cos(a);
        const z = tube * Math.sin(tp);
        const y1 = y * cX - z * sX;
        const z1 = y * sX + z * cX;
        const x1 = x * cY + z1 * sY;
        const z2 = z1 * cY - x * sY;
        const k = 640 / (640 - z2);
        let px = cx + x1 * k;
        let py = cy + y1 * k;

        // Setting off: up from the bottom edge, curling into place.
        const e = easeOut(clamp((T - p.d) / .9, 0, 1));
        if (e < 1) {
          const fromX = cx + p.sx * W * .3;
          const fromY = H + 24;
          px = fromX + (px - fromX) * e + Math.sin(e * Math.PI) * p.curl * 90;
          py = fromY + (py - fromY) * e;
        }

        const on = am < lit;
        const head = on && !letGo ? Math.max(0, 1 - (lit - am) / .45) : 0;
        const twinkle = .5 + .5 * Math.sin(T * 2.6 + p.tw);
        const near = clamp(.5 + z2 / (R * .7), 0, 1);
        const alpha = (on ? .55 + .45 * twinkle : dark ? .22 : .28) * (.62 + .38 * near) * Math.min(1, e * 1.8) * fade * p.dim;
        if (alpha <= .012) continue;
        const size = p.s * k * (on ? 1 + head * 1.1 : .85) * (1 + push * .6);
        const tone = on ? tones[Math.floor((am / TAU) * tones.length) % tones.length] : idle;
        if (on && p.s > 1.8) {
          g.fillStyle = `rgba(${tone},${(alpha * .16).toFixed(3)})`;
          g.beginPath(); g.arc(px, py, size * 3.4, 0, TAU); g.fill();
        }
        g.fillStyle = `rgba(${tone},${alpha.toFixed(3)})`;
        g.beginPath(); g.arc(px, py, size, 0, TAU); g.fill();
      }

      // A bright bead leads the glow round.
      if (!letGo && shown > .004 && shown < .998) {
        const x = R * Math.sin(lit);
        const y = -R * Math.cos(lit);
        const z1 = y * sX;
        const x1 = x * cY + z1 * sY;
        const k = 640 / (640 - (z1 * cY - x * sY));
        const hx = cx + x1 * k;
        const hy = cy + y * cX * k;
        const tone = tones[Math.floor(shown * tones.length) % tones.length];
        const glow = g.createRadialGradient(hx, hy, 0, hx, hy, R * .2);
        glow.addColorStop(0, `rgba(${dark ? '255,255,255' : tone},${(dark ? .9 : .55) * lead})`);
        glow.addColorStop(.2, `rgba(${tone},${(dark ? .45 : .26) * lead})`);
        glow.addColorStop(1, `rgba(${tone},0)`);
        g.fillStyle = glow;
        g.beginPath(); g.arc(hx, hy, R * .2, 0, TAU); g.fill();
      }

      // Letting go: one clean ripple, and the specks scatter.
      if (letGo && gone < .75) {
        const k = easeOut(gone / .75);
        g.globalAlpha = (1 - k) * .85;
        g.lineWidth = 2.5 * (1 - k) + .5;
        g.strokeStyle = cone || 'rgb(79,172,254)';
        g.beginPath(); g.arc(cx, cy, R * (1 + k * 1.25), 0, TAU); g.stroke();
        g.globalAlpha = 1;
      }
      if (letGo && gone > .8) { settle(); return; }
      raf = requestAnimationFrame(frame);
    }

    function stop() {
      cancelAnimationFrame(raf);
      raf = 0;
    }
    function settle() {
      stop();
      const f = after;
      after = null;
      if (f) f();
    }

    return {
      el: cv,
      radius: () => R,
      fit,
      stop,
      start(isDark) {
        stop();
        dark = isDark;
        letGo = 0;
        after = null;
        goal = shown = 0;
        specks = [];
        born = last = performance.now();
        fit();
        if (!calm) raf = requestAnimationFrame(frame);
      },
      set(p) {
        goal = clamp(p, 0, 1);
        if (calm) still();
      },
      // Plays the ending, then calls back. Straight away if nobody is watching.
      finish(done) {
        if (calm || document.hidden || !raf) { stop(); done(); return; }
        letGo = performance.now();
        after = done;
        setTimeout(() => { if (after === done) settle(); }, 1300);
      },
    };
  }

  // ── reading a screen's code with the camera ──
  // Opened from the home screen there is no browser to scan for you, so the
  // page reads the code itself, where the phone can do that.
  const scanReady = navigator.mediaDevices && navigator.mediaDevices.getUserMedia && 'BarcodeDetector' in window
    ? BarcodeDetector.getSupportedFormats().then((f) => f.includes('qr_code')).catch(() => false)
    : Promise.resolve(false);

  // The code inside whatever a QR says: one of this site's links, or a bare code.
  function codeIn(text) {
    const t = String(text || '').trim();
    let c = '';
    try {
      const u = new URL(t);
      if (u.host === location.host) c = cleanCode(u.searchParams.get('r'));
    } catch {
      if (t.length <= 12) c = cleanCode(t);
    }
    return CODE_RE.test(c) ? c : '';
  }

  // Shows the camera until it sees a code. Resolves with the code, or '' if given up on.
  async function scanForCode() {
    const box = $('scan');
    const video = $('scanVideo');
    const note = $('scanNote');
    let stream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } },
      });
    } catch (err) {
      log('no camera:', errText(err));
      toast(err && err.name === 'NotAllowedError'
        ? 'Camera access is off for this site. Allow it in your browser settings, or type the code.'
        : 'The camera couldn’t be opened. Type the code instead.', 5600);
      return '';
    }
    const detector = new BarcodeDetector({ formats: ['qr_code'] });
    note.textContent = 'Point your camera at the code on your computer.';
    video.srcObject = stream;
    box.hidden = false;
    video.play().catch(() => { /* it starts once it can */ });
    log('camera open');

    return new Promise((resolve) => {
      let over = false;
      let fails = 0;
      let timer = 0;
      const end = (code, wentBack) => {
        if (over) return;
        over = true;
        clearTimeout(timer);
        for (const t of stream.getTracks()) t.stop();
        video.srcObject = null;
        box.hidden = true;
        box.classList.remove('found');
        $('scanClose').removeEventListener('click', cancel);
        document.removeEventListener('visibilitychange', away);
        removeEventListener('popstate', back);
        // Given up on: drop the step that was added so the phone's Back button closes the camera.
        if (!code && !wentBack) history.back();
        resolve(code);
      };
      const cancel = () => end('');
      const back = () => end('', true);
      const away = () => { if (document.hidden) end(''); };
      $('scanClose').addEventListener('click', cancel);
      document.addEventListener('visibilitychange', away);
      history.pushState({ scan: true }, '');
      addEventListener('popstate', back);

      const look = async () => {
        if (over) return;
        if (video.readyState >= 2) {
          try {
            const hits = await detector.detect(video);
            if (over) return;
            fails = 0;
            for (const h of hits) {
              const c = codeIn(h.rawValue);
              if (!c) continue;
              log('scanned', prettyCode(c));
              box.classList.add('found');
              if (navigator.vibrate) navigator.vibrate(18);
              timer = setTimeout(() => end(c), 450);
              return;
            }
            if (hits.length) note.textContent = 'That isn’t a Throw code. Scan the one on your computer.';
          } catch (err) {
            // A phone may need a moment to fetch its code reader the first time it is used.
            if (++fails === 1) log('scan error:', errText(err), (err && err.message) || '');
            if (fails === 12) note.textContent = 'Getting the scanner ready…';
            if (fails > 90) {
              toast('Scanning isn’t working on this phone. Type the code instead.', 5600);
              end('');
              return;
            }
          }
        }
        timer = setTimeout(look, 140);
      };
      look();
    });
  }

  // ───────────────────────── the screen ─────────────────────────
  function startScreen() {
    const device = $('device');
    const strip = $('strip');
    const main = $('vMain');
    $('vScreen').hidden = false;
    fiveTaps($('sStatus'));

    const me = deviceInfo();
    let code = cleanCode(store.get('throw.screenCode'));
    if (!CODE_RE.test(code)) code = newCode();

    let peer = null;
    let sameIdTries = 0;
    let showPair = false;
    let current = null;
    let lastKind = 'phone';
    const conns = new Map(); // connection → { name, kind, did, inc }
    const items = [];
    const put = []; // saved and cleared off the screen, but still held for a while
    const have = new Set(); // what has already arrived, by sender and id

    // What shows while something big is arriving: the ring, and the count inside it.
    const darkScheme = matchMedia('(prefers-color-scheme: dark)');
    const rx = { el: el('div', 'rx'), ring: makeRing(), item: null, leaving: false, num: el('b'), of: el('div', 'rx-of'), eta: el('div', 'rx-eta') };
    {
      const core = el('div', 'rx-core');
      const num = el('div', 'rx-num');
      const sign = el('i');
      sign.textContent = '%';
      num.append(rx.num, sign);
      core.append(num, rx.of, rx.eta);
      rx.el.append(rx.ring.el, core);
    }

    function renderPair() {
      const tiles = $('pairCode');
      tiles.textContent = '';
      tiles.setAttribute('aria-label', 'Code ' + [...code].join(' '));
      [...code].forEach((ch, i) => {
        if (i === 4) tiles.append(el('span', 'gap'));
        const t = el('i');
        t.textContent = ch;
        tiles.append(t);
      });
      $('pairHost').textContent = siteName();
      const qr = $('qr');
      qr.textContent = '';
      qr.append(qrSvg(baseUrl() + '?r=' + code));
    }

    function update() {
      const online = !!peer && peer.open && !peer.disconnected && !peer.destroyed;
      const natural = items.length ? 'view' : conns.size ? 'ready' : 'pair';
      if (natural === 'pair') showPair = false;
      device.dataset.state = showPair ? 'pair' : natural;
      device.dataset.live = conns.size ? '1' : '0';

      const st = $('sStatus');
      const tx = $('sStatusText');
      if (!online) {
        st.className = 'status wait';
        tx.textContent = navigator.onLine === false ? 'You’re offline' : 'Connecting…';
      } else if (conns.size) {
        st.className = 'status on';
        tx.textContent = [...new Set([...conns.values()].map((c) => c.name))].join(' and ') + ' connected';
      } else {
        st.className = 'status';
        tx.textContent = items.length ? 'Nothing connected right now' : 'Waiting for your phone';
      }
      const btn = $('showCode');
      btn.hidden = natural === 'pair';
      btn.textContent = showPair ? 'Hide QR Code' : 'Show QR Code';
      $('showSaved').hidden = !put.length;
    }

    // ── connection to the handshake server ──
    function open() {
      peer = new Peer(PREFIX + code.toLowerCase(), { debug: 0 });
      peer.on('open', () => {
        log('ready as', prettyCode(code));
        sameIdTries = 0;
        store.set('throw.screenCode', code);
        renderPair();
        update();
      });
      peer.on('connection', onConn);
      peer.on('disconnected', () => {
        log('handshake line dropped');
        update();
        setTimeout(() => { if (peer && !peer.destroyed && peer.disconnected) peer.reconnect(); }, 1500);
      });
      peer.on('error', (err) => {
        log('handshake error:', err.type || errText(err));
        if (err.type === 'unavailable-id') {
          // Usually our own previous tab still letting go of the code after a
          // reload. Try the same code a few times before taking a new one.
          try { peer.destroy(); } catch { /* already gone */ }
          if (++sameIdTries > 3) { code = newCode(); sameIdTries = 0; renderPair(); }
          setTimeout(open, 1300);
        } else if (peer.destroyed) {
          setTimeout(open, 3000);
        }
        update();
      });
    }

    function onConn(conn) {
      const md = conn.metadata || {};
      const st = {
        name: String(md.name || 'A device').slice(0, 40),
        kind: ['phone', 'tablet', 'computer'].includes(md.kind) ? md.kind : 'phone',
        did: md.did ? String(md.did).slice(0, 16) : null,
        v: +md.v || 0,
        inc: null,
        seen: performance.now(),
        pings: false,
        away: false,
      };
      conn.on('open', () => {
        // A phone that reconnects shows up as a fresh connection; drop its old one.
        for (const [c, s] of conns) {
          if (st.did && s.did === st.did) {
            conns.delete(c);
            if (s.inc) failIncoming(s.inc);
            try { c.close(); } catch { /* already closed */ }
          }
        }
        conns.set(conn, st);
        try { conn.dataChannel.binaryType = 'arraybuffer'; } catch { /* already is */ }
        showPair = false;
        conn.send(JSON.stringify({ t: 'hello', name: me.name, kind: me.kind, v: BUILD }));
        log('connected:', st.name, 'v' + st.v);
        update();
      });
      conn.on('data', (d) => onData(conn, st, d));
      const gone = (why) => {
        if (!conns.has(conn)) return;
        log('gone:', st.name, '(' + why + ')');
        conns.delete(conn);
        if (st.inc) { failIncoming(st.inc); st.inc = null; }
        update();
      };
      conn.on('close', () => gone('closed'));
      conn.on('error', (err) => gone((err && err.type) || 'error'));
    }

    // ── receiving ──
    function onData(conn, st, d) {
      st.seen = performance.now();
      if (typeof d === 'string') {
        let m;
        try { m = JSON.parse(d); } catch { return; }
        if (m.t === 'ping') {
          st.pings = true;
          st.away = !!m.h;
          if (m.n) { try { conn.send(JSON.stringify({ t: 'pong', n: m.n })); } catch { /* closing */ } }
        } else if (m.t === 'away') st.away = true;
        else if (m.t === 'meta') beginIncoming(st, m);
        else if (m.t === 'end') endIncoming(conn, st, m);
        return;
      }
      const inc = st.inc;
      if (!inc) return;
      const buf = d instanceof ArrayBuffer ? d : d && d.buffer ? d.buffer.slice(d.byteOffset, d.byteOffset + d.byteLength) : null;
      if (!buf) return;
      if (inc.thumbLeft > 0) {
        inc.thumbLeft -= buf.byteLength;
        if (inc.dup) return;
        inc.thumbParts.push(buf);
        if (inc.thumbLeft <= 0) {
          inc.item.thumbUrl = URL.createObjectURL(new Blob(inc.thumbParts, { type: 'image/jpeg' }));
          inc.thumbParts = null;
          arrive(inc.item);
        }
        return;
      }
      inc.got += buf.byteLength;
      if (inc.dup) return;
      inc.parts.push(buf);
      const item = inc.item;
      const now = performance.now();
      if (!item.t0) item.t0 = now;
      item.progress = item.size ? Math.min(1, inc.got / item.size) : 1;
      if (now - item.painted > 80) { item.painted = now; paintProgress(item); }
    }

    function beginIncoming(st, m) {
      if (st.inc) failIncoming(st.inc);
      const name = String(m.name || 'file').replace(/[\/\\\u0000-\u001f]/g, '_').slice(0, 200);
      const mime = String(m.mime || '').slice(0, 100);
      const size = Number.isFinite(m.size) && m.size >= 0 ? m.size : 0;
      const item = {
        sid: String(m.id), name, mime, size,
        kind: kindOf(mime, name),
        w: m.w > 0 ? +m.w : 0, h: m.h > 0 ? +m.h : 0,
        thumbUrl: null, url: null, done: false, shown: false,
        progress: 0, painted: 0, thumbEl: null, barEl: null, progEl: null,
        // Big things get the ring from the start; anything else only if it drags on.
        ring: size > 6e6, t0: 0,
      };
      lastKind = st.kind;
      const dup = have.has(st.did + '/' + item.sid);
      st.inc = { item, dup, thumbLeft: clamp(m.thumbSize | 0, 0, 4e6), thumbParts: [], parts: [], got: 0 };
      if (dup) { log('already have', name, '- ignoring the repeat'); return; }
      // Pictures wait for their preview so they can fly in looking like themselves.
      if (!st.inc.thumbLeft && item.kind !== 'image') arrive(item);
    }

    function endIncoming(conn, st, m) {
      const inc = st.inc;
      if (!inc || inc.item.sid !== String(m.id)) {
        // Not something we are holding. Say so, or the sender waits for ever.
        try { conn.send(JSON.stringify({ t: 'bad', id: m.id })); } catch { /* closing */ }
        return;
      }
      st.inc = null;
      const item = inc.item;
      // The sender reports what it really sent: a phone's own idea of a
      // file's size is not always what it hands over.
      const want = Number.isFinite(m.size) ? m.size : item.size;
      if (inc.got !== want) {
        log('arrived incomplete:', item.name, inc.got, 'of', want);
        conn.send(JSON.stringify({ t: 'bad', id: m.id }));
        failIncoming(inc);
        return;
      }
      if (inc.dup) { conn.send(JSON.stringify({ t: 'got', id: m.id })); return; }
      have.add(st.did + '/' + item.sid);
      item.size = inc.got;
      log('received', item.name, fmtSize(item.size));
      item.blob = new Blob(inc.parts, { type: item.mime || 'application/octet-stream' });
      item.url = URL.createObjectURL(item.blob);
      item.done = true;
      item.progress = 1;
      conn.send(JSON.stringify({ t: 'got', id: m.id }));

      if (item.shown) { refresh(item); return; }
      // A picture that came without a preview: measure it, then show it.
      const im = new Image();
      im.onload = () => { item.w = im.naturalWidth; item.h = im.naturalHeight; arrive(item); };
      im.onerror = () => { item.kind = 'file'; arrive(item); };
      im.src = item.url;
    }

    function failIncoming(inc) {
      const item = inc.item;
      if (!item.shown) return;
      const i = items.indexOf(item);
      if (i < 0) return;
      items.splice(i, 1);
      item.thumbEl.remove();
      if (current === item) {
        current = null;
        if (items.length) select(items[Math.min(i, items.length - 1)]); else renderMain();
      }
      updateCount();
      update();
    }

    // ── showing ──
    function arrive(item) {
      if (item.shown) return;
      item.shown = true;
      items.push(item);
      const b = el('button', 'thumb');
      b.type = 'button';
      b.title = item.name;
      b.setAttribute('aria-label', item.name);
      b.addEventListener('click', () => select(item));
      item.thumbEl = b;
      fillThumb(item);
      strip.append(b);
      updateCount();
      showPair = false;
      update();
      if (item.ring && !item.done && !document.hidden) {
        // The ring is its own entrance. Let the one before it finish its bow first.
        const show = () => { if (items.includes(item)) { select(item); cheer(); } };
        if (rx.leaving) setTimeout(show, 650); else show();
      } else {
        flyIn(item);
      }
      if (!item.done && !item.ring) {
        setTimeout(() => {
          if (item.done || !items.includes(item)) return;
          item.ring = true;
          if (current === item) renderMain();
        }, 900);
      }
    }

    function fillThumb(item) {
      const b = item.thumbEl;
      b.textContent = '';
      item.barEl = null;
      const src = item.kind === 'image' ? item.thumbUrl || item.url : null;
      if (src) {
        const im = new Image();
        im.alt = '';
        im.draggable = false;
        im.src = src;
        b.append(im);
      } else {
        const s = el('span', 'mini');
        s.textContent = extOf(item.name);
        b.append(s);
      }
      if (!item.done) {
        item.barEl = el('i', 'bar');
        item.barEl.style.width = Math.round(item.progress * 100) + '%';
        b.append(item.barEl);
      }
    }

    function paintProgress(item) {
      const pct = Math.round(item.progress * 100) + '%';
      if (item.barEl) item.barEl.style.width = pct;
      if (current === item && item.progEl) item.progEl.textContent = 'Receiving ' + pct;
      if (rx.item === item && !rx.leaving) paintRx(item);
    }

    function paintRx(item) {
      rx.ring.set(item.progress);
      rx.num.textContent = Math.round(item.progress * 100);
      const got = item.progress * item.size;
      const unit = item.size >= 1073741824 ? [1073741824, 2, 'GB'] : item.size >= 1048576 ? [1048576, 1, 'MB'] : [1024, 0, 'KB'];
      rx.of.textContent = `${(got / unit[0]).toFixed(unit[1])} of ${(item.size / unit[0]).toFixed(unit[1])} ${unit[2]}`;
      const secs = item.t0 ? (performance.now() - item.t0) / 1000 : 0;
      let eta = '';
      if (secs > 1.2 && got > 0) {
        const left = (item.size - got) / (got / secs);
        eta = left < 4 ? 'Almost there'
          : left < 50 ? `About ${Math.max(5, Math.round(left / 5) * 5)} seconds left`
          : left < 90 ? 'About a minute left'
          : `About ${Math.round(left / 60)} minutes left`;
      }
      rx.eta.textContent = eta;
    }

    function dropRx() {
      rx.ring.stop();
      rx.el.remove();
      rx.item = null;
      rx.leaving = false;
    }

    // The frame's glow flares for a moment: something has landed.
    function cheer() {
      device.classList.remove('catch');
      void device.offsetWidth;
      device.classList.add('catch');
    }

    function refresh(item) {
      fillThumb(item);
      if (current === item) renderMain();
      updateCount();
    }

    function updateCount() {
      const n = items.length;
      const photos = items.every((i) => i.kind === 'image');
      const noun = photos ? (n === 1 ? 'photo' : 'photos') : n === 1 ? 'file' : 'files';
      const from = lastKind === 'phone' ? 'your phone' : lastKind === 'tablet' ? 'your tablet' : 'your computer';
      $('vCount').textContent = n ? `${n} ${noun} from ${from}` : '';
      $('saveAll').hidden = n < 2;
      $('saveAll').disabled = !items.some((i) => i.done);
    }

    function fitRect(item) {
      const box = main.getBoundingClientRect();
      let w, h;
      if (item.kind === 'image' && item.w && item.h) {
        const s = Math.min(box.width / item.w, box.height / item.h);
        w = item.w * s; h = item.h * s;
      } else {
        w = Math.min(360, box.width * .7); h = Math.min(250, box.height * .9);
      }
      return { left: box.left + (box.width - w) / 2, top: box.top + (box.height - h) / 2, width: w, height: h };
    }

    function sizeShot() {
      const node = main.querySelector('img.shot');
      if (!node || !current || !current.w || !current.h) return;
      const r = fitRect(current);
      node.style.width = r.width + 'px';
      node.style.height = r.height + 'px';
    }
    new ResizeObserver(() => { sizeShot(); if (rx.item) rx.ring.fit(); }).observe(main);

    function renderMain() {
      const item = current;
      main.textContent = '';
      const bd = $('backdrop');
      if (rx.item && rx.item !== item) dropRx();
      if (!item) { bd.style.backgroundImage = 'none'; $('vName').textContent = ''; return; }
      item.progEl = null;
      const demote = () => { item.kind = 'file'; refresh(item); };
      const pic = item.kind === 'image' ? item.thumbUrl || item.url : null;
      bd.style.backgroundImage = pic ? `url("${pic}")` : 'none';
      $('vName').textContent = item.name;
      $('saveOne').disabled = !item.done;

      if (!item.done && item.ring) {
        // Still arriving, and worth watching: its preview out of focus, the ring over it.
        const under = item.kind === 'image' && item.thumbUrl && item.w && item.h;
        if (under) {
          const im = new Image();
          im.className = 'shot under';
          im.alt = '';
          im.draggable = false;
          im.src = item.thumbUrl;
          main.append(im);
          sizeShot();
        }
        rx.el.classList.toggle('over', !!under);
        rx.el.classList.remove('gone');
        main.append(rx.el);
        if (rx.item !== item) {
          rx.item = item;
          rx.leaving = false;
          rx.ring.start(darkScheme.matches);
        } else {
          rx.ring.fit();
        }
        rx.el.classList.toggle('small', rx.ring.radius() < 112);
        paintRx(item);
        return;
      }

      let node;
      if (item.kind === 'image' && (item.url || item.thumbUrl)) {
        node = new Image();
        node.className = 'shot';
        node.alt = item.name;
        node.draggable = false;
        if (item.done) node.onerror = demote;
        node.src = item.url || item.thumbUrl;
      } else if (item.kind === 'video' && item.done) {
        node = el('video', 'shot');
        node.controls = true;
        node.playsInline = true;
        node.onerror = demote;
        node.src = item.url;
      } else {
        node = fileCard(item);
      }
      main.append(node);
      sizeShot();
      if (!item.done) {
        item.progEl = el('div', 'prog');
        item.progEl.textContent = 'Receiving ' + Math.round(item.progress * 100) + '%';
        main.append(item.progEl);
      }
      if (rx.item === item) {
        // All here, with the ring still showing: it lets go, and the thing itself comes into focus.
        if (!rx.leaving) {
          rx.leaving = true;
          rx.el.classList.add('gone');
          rx.ring.set(1);
          node.classList.add('develop');
          cheer();
          rx.ring.finish(dropRx);
        }
        if (rx.item === item) main.append(rx.el);
      }
    }

    function select(item) {
      current = item;
      for (const it of items) it.thumbEl.classList.toggle('on', it === item);
      renderMain();
      const t = item.thumbEl;
      strip.scrollTo({ left: t.offsetLeft - (strip.clientWidth - t.offsetWidth) / 2, behavior: document.hidden ? 'auto' : 'smooth' });
    }

    // The thrown thing comes up from the bottom edge, where the phone is.
    function flyIn(item) {
      const land = () => {
        if (!items.includes(item)) return;
        select(item);
        cheer();
      };
      if (document.hidden || matchMedia('(prefers-reduced-motion: reduce)').matches) { land(); return; }

      const t = fitRect(item);
      const fly = el('div', 'flyer');
      Object.assign(fly.style, { left: t.left + 'px', top: t.top + 'px', width: t.width + 'px', height: t.height + 'px' });
      if (item.kind === 'image') {
        const im = new Image();
        im.src = item.thumbUrl || item.url;
        fly.append(im);
      } else {
        fly.append(fileCard(item));
      }
      document.body.append(fly);

      const dx = innerWidth / 2 - (t.left + t.width / 2) + (Math.random() - .5) * 160;
      const dy = innerHeight - t.top + 60;
      const rot = (Math.random() - .5) * 26;
      let landed = false;
      const done = () => { if (landed) return; landed = true; land(); fly.remove(); };
      const a = fly.animate([
        { transform: `translate(${dx}px, ${dy}px) scale(.28) rotate(${rot}deg)`, opacity: .6 },
        { transform: `translate(0, -14px) scale(1.035) rotate(${rot * -.06}deg)`, opacity: 1, offset: .72 },
        { transform: 'none', opacity: 1 },
      ], { duration: 760, easing: 'cubic-bezier(.18, .82, .28, 1)' });
      a.onfinish = done;
      setTimeout(done, 1200);
    }

    // ── saving ──
    // On a phone the share sheet is the way into Photos and Files; everywhere
    // else a plain download does it.
    const handheldScreen = matchMedia('(pointer: coarse)').matches;
    // Resolves to 'shared', 'cancelled', or 'no' when this device has no share sheet for files.
    async function share(list) {
      if (!handheldScreen || !navigator.canShare) return 'no';
      const files = list.map((it) => new File([it.blob], it.name || 'file', { type: it.blob.type }));
      if (!navigator.canShare({ files })) return 'no';
      try { await navigator.share({ files }); return 'shared'; } catch (err) { return err && err.name === 'AbortError' ? 'cancelled' : 'no'; }
    }

    function save(item) {
      if (!item || !item.done) return;
      const a = el('a');
      a.href = item.url;
      a.download = item.name || 'file';
      document.body.append(a);
      a.click();
      a.remove();
    }

    // Once something is saved it leaves the screen, so the page is back where
    // it started and clear for the next throw. A page cannot tell whether the
    // browser really kept a download, so what was cleared is held for a few
    // minutes and can be brought back.
    let putTimer = 0;
    function putAway(list) {
      let at = -1;
      for (const item of list) {
        const i = items.indexOf(item);
        if (i < 0) continue;
        if (item === current) at = i;
        items.splice(i, 1);
        item.thumbEl.remove();
        put.push(item);
      }
      if (at >= 0) {
        current = null;
        if (items.length) select(items[Math.min(at, items.length - 1)]); else renderMain();
      }
      updateCount();
      update();
      clearTimeout(putTimer);
      putTimer = setTimeout(forget, 5 * 60000);
    }
    function forget() {
      for (const it of put.splice(0)) {
        URL.revokeObjectURL(it.url);
        if (it.thumbUrl) URL.revokeObjectURL(it.thumbUrl);
        it.blob = null;
      }
      update();
    }
    function bringBack() {
      clearTimeout(putTimer);
      const back = put.splice(0);
      if (!back.length) return;
      for (const item of back) { items.push(item); strip.append(item.thumbEl); }
      showPair = false;
      select(back[0]);
      updateCount();
      update();
    }

    $('saveOne').addEventListener('click', async () => {
      const item = current;
      if (!item || !item.done) return;
      const how = await share([item]);
      if (how === 'cancelled') return;
      if (how === 'no') save(item);
      putAway([item]);
    });
    $('saveAll').addEventListener('click', async () => {
      const ready = items.filter((i) => i.done);
      if (!ready.length) return;
      const how = await share(ready);
      if (how === 'cancelled') return;
      if (how === 'no') for (const it of ready) { save(it); await sleep(300); }
      putAway(ready);
    });
    $('showSaved').addEventListener('click', bringBack);

    $('showCode').addEventListener('click', () => { showPair = !showPair; update(); });
    addEventListener('keydown', (ev) => {
      if (!current || (ev.key !== 'ArrowLeft' && ev.key !== 'ArrowRight')) return;
      const next = items[items.indexOf(current) + (ev.key === 'ArrowRight' ? 1 : -1)];
      if (next) select(next);
    });
    addEventListener('online', update);
    addEventListener('offline', update);

    // A sender pings every few seconds while its page is in view, and says so
    // when it steps away (a phone's photo picker freezes the page behind it).
    // One that just goes quiet is let go, so the page never claims a device
    // that left. It is told first, so one that was only slow comes straight back.
    let beat = performance.now();
    setInterval(() => {
      const now = performance.now();
      const slept = now - beat > 9000; // this page was the one asleep
      beat = now;
      for (const [c, st] of conns) {
        if (slept) st.seen = now;
        if (!st.pings) continue;
        const limit = st.away ? 600000 : st.v >= 5 ? 20000 : 60000;
        if (now - st.seen <= limit) continue;
        log('letting go of', st.name, 'after', Math.round((now - st.seen) / 1000) + ' s of silence');
        st.seen = now;
        try { c.send(JSON.stringify({ t: 'bye' })); } catch { /* already closed */ }
        setTimeout(() => { try { c.close(); } catch { /* already closed */ } }, 300);
      }
    }, 3000);
    checkVersion(() => !items.length && !conns.size);
    setInterval(() => checkVersion(() => !items.length && !conns.size), 600000);
    addEventListener('pagehide', () => { try { if (peer) peer.destroy(); } catch { /* already gone */ } });
    addEventListener('pageshow', (ev) => { if (ev.persisted) { conns.clear(); update(); open(); } });

    renderPair();
    update();
    open();
  }

  // ───────────────────────── the thrower ─────────────────────────
  function startThrow(code) {
    const deck = $('deck');
    $('vThrow').hidden = false;
    $('helpHost').textContent = siteName();
    // On a computer this page is easy to land on by mistake (it's the phone's
    // side of things), so offer the way back to the QR code.
    $('toScreen').hidden = handheld;
    fiveTaps(document.querySelector('#vThrow .brand'));

    const me = deviceInfo();
    const mine = me.kind === 'phone' ? 'Your phone' : me.kind === 'tablet' ? 'Your tablet' : 'This computer';
    let did = cleanCode(store.get('throw.did'));
    if (did.length !== 8) { did = newCode(); store.set('throw.did', did); }

    // Files up to MEM_EACH are copied into memory the moment they are picked,
    // while the phone is still willing to hand them over. Bigger ones are
    // read as they are sent.
    const MEM_EACH = 64 << 20;
    const MEM_ALL = 256 << 20;

    let peer = null;
    let conn = null;
    let connected = false;
    let everConnected = false;
    let retryTimer = 0;
    let misses = 0;        // connection attempts in a row that nobody answered
    let target = { kind: 'computer' };
    let screenV = 0;       // the screen's version; older ones don't answer pings
    let pingN = 0;
    let lastPong = 0;
    let sending = 0;
    let picking = false;
    let warnedOld = false;
    let sent = 0;
    let uid = 0;
    let held = 0;          // bytes of picked files being kept in memory
    let reads = Promise.resolve();
    let lastInput = $('inPhotos');
    const queue = [];
    const acks = new Map();
    const pongs = new Map();

    function setStatus(cls, text) {
      $('tStatus').className = 'status ' + cls;
      $('tStatusText').textContent = text;
    }

    // ── connection ──
    function boot() {
      log('starting up');
      const p = peer = new Peer({ debug: 0 });
      p.on('open', () => {
        if (peer !== p) return;
        log('handshake line open');
        if (!connected) connect();
      });
      p.on('disconnected', () => {
        if (peer !== p) return;
        log('handshake line dropped');
        setTimeout(() => { if (peer === p && !p.destroyed && p.disconnected) p.reconnect(); }, 1500);
      });
      p.on('error', (err) => {
        if (peer !== p) return;
        log('handshake error:', err.type || errText(err));
        if (err.type === 'peer-unavailable') {
          misses = 0;
          setStatus('off', 'Screen not found');
          $('tHelp').hidden = false;
          retry(3000);
        } else if (p.destroyed) {
          setStatus('wait', 'Connecting…');
          clearTimeout(retryTimer);
          retryTimer = setTimeout(boot, 2500);
        } else if (!connected) {
          retry(3000);
        }
      });
    }

    function retry(ms) {
      clearTimeout(retryTimer);
      retryTimer = setTimeout(connect, ms);
    }

    function say(m) {
      try {
        if (conn && conn.open) { conn.send(JSON.stringify(m)); return true; }
      } catch { /* closing */ }
      return false;
    }

    function failWaiting(why) {
      for (const f of [...acks.values()]) f(why);
      for (const f of [...pongs.values()]) f(false);
    }

    function connect() {
      clearTimeout(retryTimer);
      if (connected) return;
      if (!peer || peer.destroyed) { boot(); return; }
      if (peer.disconnected) { peer.reconnect(); retry(2000); return; }
      if (!peer.open) { retry(1500); return; }
      if (conn) { const old = conn; conn = null; try { old.close(); } catch { /* never opened */ } }
      if ($('tHelp').hidden) setStatus('wait', everConnected ? 'Reconnecting…' : 'Connecting…');

      const c = conn = peer.connect(PREFIX + code.toLowerCase(), {
        reliable: true,
        serialization: 'raw',
        metadata: { name: me.name, kind: me.kind, did, v: BUILD },
      });
      const giveUp = setTimeout(() => {
        if (conn !== c || c.open) return;
        log('no answer from the screen');
        if (++misses < 2) { retry(0); return; }
        // Twice running: our line to the handshake server has probably gone
        // stale without saying so. Start again from nothing.
        misses = 0;
        conn = null;
        try { c.close(); } catch { /* never opened */ }
        try { peer.destroy(); } catch { /* already gone */ }
        boot();
      }, 10000);
      c.on('open', () => {
        clearTimeout(giveUp);
        if (conn !== c) { c.close(); return; }
        misses = 0;
        connected = true;
        everConnected = true;
        lastPong = performance.now();
        log('connected to the screen');
        setStatus('on', 'Connected');
        $('tHelp').hidden = true;
        if (document.hidden) say({ t: 'away' });
      });
      c.on('data', (d) => {
        if (typeof d !== 'string') return;
        let m;
        try { m = JSON.parse(d); } catch { return; }
        if (m.t === 'hello') {
          target = m;
          screenV = +m.v || 0;
          log('the screen is', String(m.name || 'unnamed') + ', version', screenV || 'older');
          if (connected && m.name) setStatus('on', 'Connected to ' + String(m.name).slice(0, 18));
          copy();
          // An older page on the other side misses fixes this one relies on.
          if (screenV < BUILD && !warnedOld) {
            warnedOld = true;
            toast('The page on your other device is out of date. Reload it there.', 6000);
          }
        } else if (m.t === 'pong') {
          lastPong = performance.now();
          const f = pongs.get(m.n);
          if (f) f(true);
        } else if (m.t === 'got' || m.t === 'bad') {
          const f = acks.get(m.id);
          if (f) f(m.t === 'got' ? 'ok' : 'bad');
        } else if (m.t === 'bye') {
          log('the screen let go of this device');
          if (conn === c) relink();
        }
      });
      c.on('iceStateChanged', (s) => log('link:', s));
      const down = (why) => {
        clearTimeout(giveUp);
        if (conn !== c) return;
        log('connection down (' + why + ')');
        conn = null;
        connected = false;
        failWaiting('lost');
        setStatus('wait', 'Reconnecting…');
        retry(1200);
      };
      c.on('close', () => down('closed'));
      c.on('error', (err) => down((err && err.type) || 'error'));
    }

    // Lets go of the current connection and makes a new one straight away.
    function relink() {
      const old = conn;
      conn = null;
      connected = false;
      failWaiting('lost');
      if (old) { try { old.close(); } catch { /* already closed */ } }
      setStatus('wait', 'Reconnecting…');
      connect();
    }

    // Is the screen really still there? A connection can die without either
    // end being told (a phone freezes the page while its photo picker is
    // open), so ask, and wait briefly for the answer.
    function probe(ms = 2500) {
      const c = conn;
      if (!connected || !c || !c.open) return Promise.resolve(false);
      if (screenV < 5) return Promise.resolve(!c.dataChannel || c.dataChannel.readyState === 'open');
      const n = ++pingN;
      return new Promise((res) => {
        const done = (ok) => { clearTimeout(timer); pongs.delete(n); res(ok); };
        const timer = setTimeout(() => done(false), ms);
        pongs.set(n, done);
        if (!say({ t: 'ping', n, h: document.hidden ? 1 : 0 })) done(false);
      });
    }

    // Makes sure there is a live connection, replacing one that has gone quiet.
    async function link(wait = 10000) {
      if (await probe()) return true;
      log('the screen is not answering; reconnecting');
      const t0 = performance.now();
      if (connected) relink(); else if (!conn) connect();
      while (performance.now() - t0 < wait) {
        await sleep(250);
        if (connected && (await probe(2000))) return true;
      }
      return false;
    }

    document.addEventListener('visibilitychange', async () => {
      if (document.hidden) { say({ t: 'away' }); return; }
      log('page back in view');
      lastPong = performance.now();
      setTimeout(() => { picking = false; }, 4000);
      if (!connected) { connect(); return; }
      if (sending || (await probe(3000))) return;
      if (!document.hidden && connected && !sending) {
        log('the connection went stale while away');
        relink();
      }
    });
    setInterval(() => {
      if (!connected) return;
      say({ t: 'ping', n: ++pingN, h: document.hidden ? 1 : 0 });
      // An up-to-date screen answers every ping, so silence means the
      // connection has died quietly.
      if (screenV >= 5 && !document.hidden && !sending && performance.now() - lastPong > 13000) {
        log('the screen has not answered for 13 s');
        relink();
      }
    }, 4000);
    addEventListener('pagehide', () => {
      try { if (conn) conn.close(); } catch { /* already closed */ }
      try { if (peer) peer.destroy(); } catch { /* already gone */ }
    });
    addEventListener('pageshow', (ev) => { if (ev.persisted && !connected) connect(); });
    addEventListener('online', () => { if (!connected) connect(); });

    // ── sending one file ──
    function drained(dc, stop) {
      return new Promise((res) => {
        const done = () => { dc.removeEventListener('bufferedamountlow', done); clearInterval(iv); res(); };
        dc.bufferedAmountLowThreshold = 1 << 20;
        dc.addEventListener('bufferedamountlow', done);
        const iv = setInterval(() => { if (stop() || dc.readyState !== 'open' || dc.bufferedAmount <= 1 << 20) done(); }, 120);
      });
    }

    // Resolves to 'ok', or to why not: 'read' (this device would not hand the
    // file over), 'lost' (the connection went), 'bad' (it arrived incomplete).
    async function sendEntry(e, onProgress) {
      const c = conn;
      if (!c || !c.open) return 'lost';
      const dc = c.dataChannel;
      const max = (c.peerConnection && c.peerConnection.sctp && c.peerConnection.sctp.maxMessageSize) || 16384;
      const CHUNK = max >= 65536 ? 65536 : 16000;
      const BLOCK = 1 << 20;
      const src = e.data || e.file;

      let verdict = null;
      let settle;
      const settled = new Promise((res) => { settle = (v) => { if (!verdict) { verdict = v; res(v); } }; });
      acks.set(e.id, settle);

      // Progress counts what has actually left this device, not what is queued.
      let queued = 0;
      let reading = false;
      let ended = false;
      let out = -1;
      let moved = performance.now();
      const tick = setInterval(() => {
        const now = performance.now();
        const gone = queued - dc.bufferedAmount;
        onProgress(clamp(gone / (src.size || 1), 0, 1));
        if (document.hidden || gone !== out) { out = gone; moved = now; }
        if (now - moved > (ended && !dc.bufferedAmount ? 15000 : 25000)) {
          log(reading ? 'reading the file stalled' : ended ? 'no receipt from the screen' : 'sending stalled');
          settle(reading ? 'read' : 'lost');
        }
      }, 250);

      // A file too big to hold is read a piece at a time. If the phone
      // refuses pieces, it is read straight through instead.
      let off = 0;
      let rd = null;
      const next = async () => {
        if (rd) {
          const { done, value } = await rd.read();
          return done ? null : value;
        }
        if (off >= src.size) return null;
        try {
          const b = new Uint8Array(await src.slice(off, off + BLOCK).arrayBuffer());
          if (!b.byteLength) throw named('EmptyRead');
          off += b.byteLength;
          return b;
        } catch (err) {
          if (off || typeof src.stream !== 'function') throw err;
          log('reading in pieces refused:', errText(err), '- reading straight through');
          rd = src.stream().getReader();
          return next();
        }
      };

      sending++;
      try {
        c.send(JSON.stringify({
          t: 'meta', id: e.id, name: e.file.name, size: src.size, mime: e.file.type,
          w: e.w, h: e.h, thumbSize: e.thumb ? e.thumb.size : 0,
        }));
        if (e.thumb) {
          const tb = await e.thumb.arrayBuffer();
          for (let o = 0; o < tb.byteLength; o += CHUNK) c.send(tb.slice(o, o + CHUNK));
        }
        while (!verdict) {
          reading = true;
          const p = next();
          p.catch(() => { /* reported through the race below */ });
          const block = await Promise.race([p, settled.then(() => null)]);
          reading = false;
          if (!block) break;
          for (let o = 0; o < block.byteLength && !verdict; o += CHUNK) {
            if (conn !== c || !c.open) { settle('lost'); break; }
            if (dc.bufferedAmount > 4 << 20) await drained(dc, () => !!verdict);
            const piece = block.slice(o, o + CHUNK).buffer;
            c.send(piece);
            queued += piece.byteLength;
          }
        }
        if (!verdict) {
          // Say how much was really sent; the screen checks it got exactly that.
          c.send(JSON.stringify({ t: 'end', id: e.id, size: queued }));
          ended = true;
        }
        return await settled;
      } catch (err) {
        log(reading ? 'could not read' : 'could not send', e.file.name + ':', errText(err), (err && err.message) || '');
        if (reading && !e.err) e.err = errText(err);
        return verdict || (reading ? 'read' : 'lost');
      } finally {
        clearInterval(tick);
        acks.delete(e.id);
        sending--;
      }
    }

    // A small preview travels ahead of the file so the screen can show the
    // picture the moment it's thrown.
    async function prep(e) {
      if (e.kind !== 'image') return;
      try {
        const bmp = await within(createImageBitmap(e.data || e.file), 8000);
        const s = Math.min(1, 720 / Math.max(bmp.width, bmp.height));
        const cv = el('canvas');
        cv.width = Math.max(1, Math.round(bmp.width * s));
        cv.height = Math.max(1, Math.round(bmp.height * s));
        cv.getContext('2d').drawImage(bmp, 0, 0, cv.width, cv.height);
        const blob = await new Promise((r) => cv.toBlob(r, 'image/jpeg', .72));
        if (blob) { e.thumb = blob; e.w = bmp.width; e.h = bmp.height; }
        if (bmp.close) bmp.close();
      } catch (err) {
        // The screen will show it once the whole file has arrived.
        log('no preview for', e.file.name + ':', errText(err));
      }
    }

    // ── the deck of things waiting to be thrown ──
    function release(e) {
      if (e.url) { URL.revokeObjectURL(e.url); e.url = null; }
      held -= e.mem;
      e.mem = 0;
      e.data = null;
    }

    function drop(e) {
      const i = queue.indexOf(e);
      if (i < 0) return;
      queue.splice(i, 1);
      if (e.el) e.el.remove();
      release(e);
    }

    // Takes hold of a picked file: copies it into memory if it fits, and
    // makes its preview from that copy, so the phone is asked for it only once.
    async function take(e) {
      if (!queue.includes(e)) return;
      const file = e.file;
      const t0 = performance.now();
      try {
        if (file.size <= MEM_EACH && held + file.size <= MEM_ALL) {
          const { buf, how } = await readWhole(file);
          e.data = new Blob([buf], { type: file.type });
          e.mem = buf.byteLength;
          held += e.mem;
          log('opened', file.name, '·', fmtSize(e.mem), 'in', Math.round(performance.now() - t0) + ' ms (' + how + ')',
            e.mem !== file.size ? '· the device had said ' + file.size + ' bytes' : '');
        } else {
          // Too big to hold. Check the device will at least start handing it over.
          let ok = false;
          try {
            ok = (await within(file.slice(0, 65536).arrayBuffer(), 20000)).byteLength > 0 || !file.size;
          } catch (err) {
            log('first piece refused:', errText(err));
          }
          if (!ok && typeof file.stream === 'function') {
            const rd = file.stream().getReader();
            const first = await within(rd.read(), 20000);
            rd.cancel().catch(() => { /* nothing to cancel */ });
            ok = !!(first.value && first.value.byteLength);
          }
          if (!ok) throw named('Unreadable');
          log(file.name, 'will be read as it is sent');
        }
      } catch (err) {
        e.err = errText(err);
        log('could not open', file.name + ':', e.err, (err && err.message) || '');
      }
      if (!e.err) {
        if (e.kind !== 'file') e.url = URL.createObjectURL(e.data || file);
        await prep(e);
        if (e.w && e.h) e.ar = clamp(e.w / e.h, .8, 1.78);
      }
      e.state = e.err ? 'failed' : 'ready';
      if (!queue.includes(e)) { release(e); return; }
      fill(e);
      shapeDeck();
      hint();
    }

    function addFiles(list) {
      const batch = [];
      for (const file of list) {
        const e = {
          id: 'f' + Date.now().toString(36) + '-' + ++uid, file, data: null, mem: 0,
          kind: kindOf(file.type, file.name), state: 'reading', err: null,
          url: null, thumb: null, w: 0, h: 0, ar: 4 / 3, el: null, busy: false,
        };
        log('picked', file.name, '·', file.type || 'no type', '·', fmtSize(file.size));
        queue.push(e);
        // One at a time: asked for many files at once, a phone tends to refuse some.
        e.ready = reads = reads.then(() => take(e)).catch((err) => {
          log('unexpected:', errText(err), (err && err.message) || '');
          e.err = e.err || errText(err);
          e.state = 'failed';
          fill(e);
          hint();
        });
        batch.push(e.ready);
      }
      renderDeck();
      return Promise.all(batch);
    }

    // Puts the right thing on a card: a soft pulse while the file is being
    // opened, then the picture, the video, or a plain file card.
    function fill(e) {
      const c = e.el;
      if (!c) return;
      c.classList.toggle('loading', e.state === 'reading');
      for (const n of [...c.children]) if (!n.classList.contains('sendveil')) n.remove();
      if (e.state === 'reading') return;
      const info = { name: e.file.name, size: (e.data || e.file).size };
      const shape = (w, h) => { if (w && h) { e.ar = clamp(w / h, .8, 1.78); shapeDeck(); } };
      const plain = (node) => { node.replaceWith(fileCard(info)); e.ar = 4 / 3; shapeDeck(); };
      let node;
      if (e.err || e.kind === 'file') {
        node = fileCard(info);
        if (e.err) {
          node.classList.add('failed');
          node.querySelector('span').textContent = 'Couldn’t be opened · ' + e.err;
        }
      } else if (e.kind === 'image') {
        node = new Image();
        node.alt = '';
        node.draggable = false;
        node.onload = () => shape(node.naturalWidth, node.naturalHeight);
        node.onerror = () => { log('this browser cannot show', e.file.name, '- sending it as a file'); plain(node); };
        node.src = e.url;
      } else {
        node = el('video');
        node.muted = true;
        node.playsInline = true;
        node.preload = 'metadata';
        node.onloadedmetadata = () => shape(node.videoWidth, node.videoHeight);
        node.onerror = () => plain(node);
        node.src = e.url + '#t=0.1';
      }
      c.prepend(node);
    }

    function buildCard(e) {
      e.el = el('div', 'card');
      fill(e);
      return e.el;
    }

    // Cards waiting underneath take the top card's shape, so only their edge peeks out.
    function shapeDeck() {
      const top = queue[0];
      if (!top) return;
      for (const e of queue.slice(0, 3)) if (e.el) e.el.style.aspectRatio = String(top.ar);
    }

    function copy() {
      const dest = target.kind === 'phone' ? 'your phone' : target.kind === 'tablet' ? 'your tablet' : target.name === 'Mac' ? 'your Mac' : 'your computer';
      $('tCopy').textContent = `Photos, videos and files go straight to ${dest}. Nothing is uploaded.`;
      $('tTitle').textContent = sent ? 'Throw Another' : 'Ready to Throw';
    }

    function renderDeck() {
      const has = queue.length > 0;
      $('tEmpty').hidden = has;
      $('tDeck').hidden = !has;
      copy();
      const top = queue.slice(0, 3);
      for (const node of [...deck.children]) {
        if (!node.classList.contains('leaving') && !top.some((e) => e.el === node)) node.remove();
      }
      top.forEach((e, i) => {
        if (!e.el) buildCard(e);
        e.el.dataset.depth = i;
        if (e.el.parentNode !== deck) deck.prepend(e.el);
      });
      shapeDeck();
      hint();
    }

    // What the top card wears while it is on its way: a ring that fills, and a word.
    // Quick sends never show it; it fades in only if the wait is worth explaining.
    function chip(card, text, p) {
      let v = card.querySelector('.sendveil');
      if (!text) { if (v) v.remove(); card.classList.remove('busy'); return; }
      if (!v) {
        v = el('div', 'sendveil');
        const ring = el('div', 'sendring');
        const num = el('span');
        num.append(el('b'), el('i'));
        ring.append(num);
        v.append(ring, el('em'));
        card.append(v);
        card.classList.add('busy');
      }
      const ring = v.firstChild;
      const known = typeof p === 'number';
      const pct = known ? Math.round(p * 100) : 24;
      ring.classList.toggle('spin', !known);
      ring.style.setProperty('--p', pct);
      ring.querySelector('b').textContent = known ? pct : '';
      ring.querySelector('i').textContent = known ? '%' : '';
      v.lastChild.textContent = text;
    }

    async function throwTop(fromY = 0) {
      const e = queue[0];
      if (!e || e.busy) return false;
      const card = e.el;
      const refuse = (text, ms) => {
        card.style.transform = '';
        card.classList.remove('nudge');
        void card.offsetWidth;
        card.classList.add('nudge');
        toast(text, ms);
        return false;
      };
      const unread = me.kind === 'computer' ? 'That one can’t be sent. Pick it again.' : 'That one can’t be sent. Pick it from Files instead.';
      if (e.err) return refuse(unread, 3600);
      // No screen has ever answered, or it has been looked for and not found.
      if (!connected && (!everConnected || !$('tHelp').hidden)) return refuse('Not connected to your screen yet');

      e.busy = true;
      if (navigator.vibrate) navigator.vibrate(12);
      const going = 'Sending to ' + (target.name || 'your screen');
      chip(card, going);
      card.style.transform = `translateY(${Math.min(-46, fromY)}px) scale(.965)`;

      const t0 = performance.now();
      await e.ready;
      let res = 'read';
      for (let go = 1; go <= 2 && !e.err; go++) {
        if (!connected) chip(card, 'Reconnecting…');
        if (!(await link())) { res = 'away'; break; }
        chip(card, going);
        res = await sendEntry(e, (p) => {
          if (performance.now() - t0 > 700) chip(card, going, p);
        });
        log('sent', e.file.name, '→', res, go > 1 ? '(second go)' : '');
        if (res === 'ok' || res === 'read') break;
        chip(card, 'Trying again…');
      }
      if (res !== 'ok') {
        e.busy = false;
        chip(card, null);
        card.style.transform = '';
        if (res === 'read') {
          e.err = e.err || 'Stalled';
          e.state = 'failed';
          fill(e);
          hint();
          toast(unread, 3600);
        } else {
          toast(res === 'away' ? 'Can’t reach your screen. Is its page still open?'
            : res === 'bad' ? 'It didn’t arrive in one piece. Try again.'
            : 'The connection dropped part-way. Try again.', 4200);
        }
        return false;
      }
      const hold = 260 - (performance.now() - t0);
      if (hold > 0) await sleep(hold);

      queue.shift();
      sent++;
      card.classList.add('leaving');
      card.style.transition = 'transform .42s cubic-bezier(.5, 0, .8, .25), opacity .42s ease-in';
      card.style.transform = `translateY(${-innerHeight}px) scale(.8)`;
      card.style.opacity = '.3';
      setTimeout(() => {
        card.remove();
        release(e);
        if (!queue.length) renderDeck();
      }, 440);
      if (queue.length) renderDeck();
      return true;
    }

    // ── swipe up ──
    let drag = null;
    deck.addEventListener('pointerdown', (ev) => {
      const e = queue[0];
      if (drag || ev.button || !e || e.busy || !e.el.contains(ev.target)) return;
      const now = performance.now();
      drag = { e, id: ev.pointerId, x: ev.clientX, y: ev.clientY, dy: 0, vy: 0, ly: ev.clientY, lt: now };
      e.el.classList.add('drag');
      try { e.el.setPointerCapture(ev.pointerId); } catch { /* pointer already gone */ }
    });
    deck.addEventListener('pointermove', (ev) => {
      if (!drag || ev.pointerId !== drag.id) return;
      const now = performance.now();
      const dt = now - drag.lt;
      if (dt > 0) {
        drag.vy = drag.vy * .6 + ((ev.clientY - drag.ly) / dt) * .4;
        drag.ly = ev.clientY;
        drag.lt = now;
      }
      drag.dy = ev.clientY - drag.y;
      const y = drag.dy < 0 ? drag.dy : drag.dy * .3;
      const x = (ev.clientX - drag.x) * .3;
      drag.e.el.style.transform = `translate(${x}px, ${y}px) rotate(${x * .04}deg) scale(${1 - Math.min(.05, Math.abs(y) / 4000)})`;
    });
    const endDrag = (ev) => {
      if (!drag || ev.pointerId !== drag.id) return;
      const d = drag;
      drag = null;
      d.e.el.classList.remove('drag');
      const paused = performance.now() - d.lt > 140;
      const flung = d.dy < -110 || (!paused && d.vy < -.55 && d.dy < -24);
      if (ev.type === 'pointerup' && flung) throwTop(d.dy);
      else d.e.el.style.transform = '';
    };
    deck.addEventListener('pointerup', endDrag);
    deck.addEventListener('pointercancel', endDrag);

    addEventListener('keydown', (ev) => {
      if (ev.key !== 'Enter' && ev.key !== 'ArrowUp') return;
      const t = ev.target;
      if (queue.length && !(t && t.closest && t.closest('button'))) throwTop();
    });

    // ── flick the phone ──
    const needsAsk = typeof DeviceMotionEvent !== 'undefined' && typeof DeviceMotionEvent.requestPermission === 'function';
    let flickOn = false;
    let needsTap = false;
    let grav = null;
    let hot = 0;
    let peak = 0;
    let lastT = 0;
    let lastFlick = 0;

    function hint() {
      const top = queue[0];
      const stuck = !!(top && top.err);
      const touch = matchMedia('(pointer: coarse)').matches;
      $('tDeck').classList.toggle('stuck', stuck);
      $('hintText').textContent = stuck ? `${mine} wouldn’t hand this one to the browser`
        : flickOn ? 'Swipe up, or flick your phone'
        : touch ? 'Swipe up to throw' : 'Drag up, or press Enter';
      $('enableFlick').hidden = stuck || !needsTap || flickOn;
      $('addMore').textContent = !stuck ? 'Add More' : me.kind === 'computer' ? 'Pick Again' : 'Pick from Files';
      $('dropTop').hidden = !stuck;
      const all = $('throwAll');
      all.hidden = stuck || queue.length < 2;
      all.textContent = `Throw All ${queue.length}`;
    }

    function onMotion(ev) {
      let m;
      const a = ev.acceleration;
      if (a && a.x != null) {
        m = Math.hypot(a.x, a.y, a.z);
      } else {
        const g = ev.accelerationIncludingGravity;
        if (!g || g.x == null) return;
        if (!grav) grav = { x: g.x, y: g.y, z: g.z };
        grav.x += (g.x - grav.x) * .1; grav.y += (g.y - grav.y) * .1; grav.z += (g.z - grav.z) * .1;
        m = Math.hypot(g.x - grav.x, g.y - grav.y, g.z - grav.z);
      }
      if (!flickOn) { flickOn = true; hint(); }
      const now = performance.now();
      const dt = Math.min(50, now - lastT);
      lastT = now;
      // A flick is a push that lasts; a knock on the table is one sharp sample.
      if (m > 9) { hot += dt; peak = Math.max(peak, m); } else { hot = 0; peak = 0; }
      if (hot >= 40 && peak > 14 && now - lastFlick > 1100) {
        hot = 0; peak = 0;
        const e = queue[0];
        if (e && !e.busy && !e.err && !drag && connected && !document.hidden) { lastFlick = now; throwTop(); }
      }
    }
    const listen = () => addEventListener('devicemotion', onMotion);

    if (needsAsk) {
      // Some browsers only hand out motion data after a tap. Asking up front
      // succeeds silently wherever it's already allowed.
      DeviceMotionEvent.requestPermission()
        .then((s) => { if (s === 'granted') listen(); })
        .catch(() => { needsTap = true; hint(); });
      $('enableFlick').addEventListener('click', () => {
        DeviceMotionEvent.requestPermission()
          .then((s) => {
            needsTap = false;
            if (s === 'granted') listen(); else toast('Motion is turned off for this site');
            hint();
          })
          .catch(() => toast('Motion isn’t available here'));
      });
    } else if (typeof DeviceMotionEvent !== 'undefined') {
      listen();
    }

    // ── picking files ──
    const pick = (input) => {
      lastInput = input;
      picking = true;
      // The page may be frozen while the picker is open; tell the screen not
      // to read the silence as this device having left.
      say({ t: 'away' });
      input.click();
    };
    $('pickPhotos').addEventListener('click', () => pick($('inPhotos')));
    $('pickFiles').addEventListener('click', () => pick($('inFiles')));
    $('addMore').addEventListener('click', () => pick(queue[0] && queue[0].err ? $('inFiles') : lastInput));
    $('dropTop').addEventListener('click', () => {
      const e = queue[0];
      if (e && !e.busy) { drop(e); renderDeck(); }
    });
    for (const id of ['inPhotos', 'inFiles']) {
      const input = $(id);
      input.addEventListener('change', async () => {
        picking = false;
        const files = [...input.files];
        log('the picker gave', files.length, files.length === 1 ? 'file' : 'files');
        if (!files.length) return;
        // A fresh pick replaces anything that couldn't be opened.
        for (const e of queue.filter((x) => x.err && !x.busy)) drop(e);
        await addFiles(files);
        // Cleared only once everything has been read, so the same file can be picked again.
        if (!picking) input.value = '';
      });
      input.addEventListener('cancel', () => { picking = false; log('the picker was closed without a choice'); });
    }
    $('throwAll').addEventListener('click', async () => {
      while (queue.length && (await throwTop())) await sleep(90);
    });
    $('vThrow').addEventListener('dragover', (ev) => ev.preventDefault());
    $('vThrow').addEventListener('drop', (ev) => {
      ev.preventDefault();
      if (ev.dataTransfer && ev.dataTransfer.files.length) addFiles([...ev.dataTransfer.files]);
    });

    const idle = () => !queue.length && !sending && !picking;
    checkVersion(idle);
    setInterval(() => { if (!document.hidden) checkVersion(idle); }, 600000);

    renderDeck();
    boot();
  }

  // ───────────────────────── join by code ─────────────────────────
  function startJoin() {
    $('vJoin').hidden = false;
    fiveTaps(document.querySelector('#vJoin .brand'));
    checkVersion(() => true);
    const input = $('joinCode');
    input.addEventListener('input', () => {
      const c = cleanCode(input.value);
      input.value = c.length > 4 ? prettyCode(c) : c;
      $('joinError').hidden = true;
    });
    $('joinForm').addEventListener('submit', (ev) => {
      ev.preventDefault();
      const c = cleanCode(input.value);
      if (!CODE_RE.test(c)) { $('joinError').hidden = false; input.focus(); return; }
      location.href = baseUrl() + '?r=' + c;
    });

    // Where the phone can read a code itself, that comes first and typing second.
    scanReady.then((ok) => {
      log('can scan:', ok);
      if (!ok) return;
      $('scanOpen').hidden = false;
      $('joinOr').hidden = false;
      $('joinGo').className = 'btn tinted large';
      $('joinCopy').textContent = 'Open this site on your computer, then scan the code it shows.';
      let busy = false;
      $('scanOpen').addEventListener('click', async () => {
        if (busy) return;
        busy = true;
        const c = await scanForCode();
        busy = false;
        if (c) location.replace(baseUrl() + '?r=' + c);
      });
    });
  }

  // ───────────────────────── which page is this? ─────────────────────────
  const q = new URLSearchParams(location.search);
  const scanned = cleanCode(q.get('r'));
  const remembered = cleanCode(store.get('throw.room'));
  const lastRoom = CODE_RE.test(remembered) ? remembered : '';

  if (CODE_RE.test(scanned)) {
    store.set('throw.room', scanned);
    startThrow(scanned);
  } else if (q.has('screen')) {
    startScreen();
  } else if (q.has('join') || q.has('r')) {
    startJoin();
  } else if (q.has('send') || handheld) {
    if (lastRoom) startThrow(lastRoom); else startJoin();
  } else {
    startScreen();
  }
})();
