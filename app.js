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
  const BUILD = 10;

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
  // reading and allow another, or hold a photo back for a few seconds while it
  // fetches it from its cloud copy, so several ways are tried, patiently.
  const named = (name, msg) => { const err = new Error(msg || name); err.name = name; return err; };
  const within = (p, ms) => Promise.race([p, sleep(ms).then(() => { throw named('TimedOut'); })]);
  const errLine = (err) => errText(err) + (err && err.message && err.message !== errText(err) ? ' (' + err.message + ')' : '');
  const WAYS = [
    ['reader', (f) => new Promise((res, rej) => {
      const fr = new FileReader();
      fr.onload = () => res(fr.result);
      fr.onerror = () => rej(fr.error || named('ReadFailed'));
      fr.onabort = () => rej(named('ReadAborted'));
      fr.readAsArrayBuffer(f);
    })],
    ['buffer', (f) => f.arrayBuffer()],
    ['stream', async (f) => {
      const rd = f.stream().getReader();
      const parts = [];
      let n = 0;
      for (;;) {
        const { done, value } = await rd.read();
        if (done) break;
        parts.push(value);
        n += value.byteLength;
      }
      const out = new Uint8Array(n);
      let o = 0;
      for (const p of parts) { out.set(p, o); o += p.byteLength; }
      return out.buffer;
    }],
    ['response', (f) => new Response(f).arrayBuffer()],
    ['fetch', async (f) => {
      const u = URL.createObjectURL(f);
      try { return await (await fetch(u)).arrayBuffer(); } finally { URL.revokeObjectURL(u); }
    }],
  ];
  async function readWhole(file, pauses = [0, 600, 1500, 3000, 5000]) {
    let first = null;
    for (const pause of pauses) {
      if (pause) await sleep(pause);
      for (const [how, fn] of WAYS) {
        if (how === 'stream' && typeof file.stream !== 'function') continue;
        let err;
        try {
          const buf = await within(Promise.resolve().then(() => fn(file)), (pause ? 8000 : 20000) + file.size / 50000);
          if (buf && (buf.byteLength || !file.size)) return { buf, how: pause ? how + ' after ' + pause + ' ms' : how };
          err = named('EmptyRead');
        } catch (e) {
          err = e;
        }
        // The first refusal says the most; the last is usually just fetch giving up.
        if (!first) first = err;
        log('read', how, 'refused:', errLine(err));
      }
    }
    throw first || named('Unreadable');
  }

  // Reads a file a piece at a time, as far as it really goes: a phone may
  // claim one size for a file and hand over another, and then refuses any
  // read that runs past the true end.
  async function readPieces(file) {
    const STEP = 1 << 20;
    const read = async (a, b) => new Uint8Array(await within(file.slice(a, b).arrayBuffer(), 15000));
    const parts = [];
    let off = 0;
    while (off < file.size) {
      const want = Math.min(STEP, file.size - off);
      let got = null;
      try { got = await read(off, off + want); } catch { got = null; }
      if (got && got.byteLength === want) { parts.push(got); off += want; continue; }
      if (got && got.byteLength) { parts.push(got); off += got.byteLength; break; }
      // This piece won't come whole: find how far into it the file goes.
      let lo = 0;
      let hi = want;
      while (hi - lo > 1) {
        const mid = (lo + hi) >> 1;
        let ok = false;
        try { ok = (await read(off, off + mid)).byteLength === mid; } catch { ok = false; }
        if (ok) lo = mid; else hi = mid;
      }
      if (lo) { parts.push(await read(off, off + lo)); off += lo; }
      break;
    }
    const out = new Uint8Array(off);
    let o = 0;
    for (const p of parts) { out.set(p, o); o += p.byteLength; }
    return out;
  }

  const u32 = (b, i) => b[i] * 16777216 + (b[i + 1] << 16) + (b[i + 2] << 8) + b[i + 3];
  // Video, HEIC and M4A files are a chain of boxes that each give their own
  // length, so where the file really ends can be read from a few headers.
  async function boxLength(file) {
    let o = 0;
    for (let i = 0; i < 4000 && o < file.size; i++) {
      let h;
      try { h = new Uint8Array(await within(file.slice(o, o + 16).arrayBuffer(), 8000)); } catch { return i ? o : 0; }
      if (h.byteLength < 8) return i ? o : 0;
      const type = String.fromCharCode(h[4], h[5], h[6], h[7]);
      if (!/^[\x20-\x7e\xa9]{4}$/.test(type)) return i ? o : 0;
      if (!i && type !== 'ftyp') return 0;
      let size = u32(h, 0);
      if (size === 1) size = h.byteLength >= 16 ? u32(h, 8) * 4294967296 + u32(h, 12) : 0;
      else if (size === 0) return file.size;
      if (size < 8) return 0;
      o += size;
    }
    return o;
  }
  // Is this the whole of a file, for the kinds whose ending can be checked?
  function complete(b) {
    const n = b.byteLength;
    if (n < 16) return false;
    const at = (i, str) => i >= 0 && [...str].every((ch, k) => b[i + k] === ch.charCodeAt(0));
    if (b[0] === 0xff && b[1] === 0xd8) {
      let end = n;
      while (end > 2 && b[end - 1] === 0) end--;
      return (b[end - 2] === 0xff && b[end - 1] === 0xd9) || at(n - 4, 'SEFT'); // Samsung keeps extras after the picture
    }
    if (at(0, '\x89PNG')) return at(n - 8, 'IEND');
    if (at(0, 'GIF8')) return b[n - 1] === 0x3b;
    if (at(0, 'RIFF')) { const len = (b[4] | b[5] << 8 | b[6] << 16 | b[7] << 24) >>> 0; return len + 8 === n || len + 9 === n; }
    if (at(0, '%PDF')) return new TextDecoder().decode(b.subarray(Math.max(0, n - 48))).includes('%%EOF');
    if (at(4, 'ftyp')) {
      let o = 0;
      while (o + 8 <= n) {
        let size = u32(b, o);
        if (size === 1) size = u32(b, o + 8) * 4294967296 + u32(b, o + 12);
        else if (size === 0) return true;
        if (size < 8) return false;
        o += size;
      }
      return o === n;
    }
    return false;
  }
  // A photo the browser can still draw, redrawn at full size as a JPEG.
  async function redraw(file) {
    const u = URL.createObjectURL(file);
    try {
      const im = new Image();
      await within(new Promise((res, rej) => { im.onload = res; im.onerror = () => rej(named('Undrawable')); im.src = u; }), 15000);
      const w = im.naturalWidth;
      const h = im.naturalHeight;
      if (!w || !h) throw named('Undrawable');
      const s = Math.min(1, Math.sqrt(36e6 / (w * h)));
      const cv = el('canvas');
      cv.width = Math.round(w * s);
      cv.height = Math.round(h * s);
      cv.getContext('2d').drawImage(im, 0, 0, cv.width, cv.height);
      const out = await new Promise((r) => cv.toBlob(r, 'image/jpeg', .93));
      if (!out) throw named('Undrawable');
      return await out.arrayBuffer();
    } finally {
      URL.revokeObjectURL(u);
    }
  }

  // A worker made from a few lines of code, for jobs that should not hold up
  // the page, or that must keep time while the page is hidden.
  function workerFrom(src) {
    try { return new Worker(URL.createObjectURL(new Blob([src], { type: 'text/javascript' }))); } catch { return null; }
  }
  // A clock that keeps going while the tab is in the background: browsers slow
  // a hidden page's own timers to as little as once a minute, but not a worker's.
  function steadyEvery(ms, fn) {
    const w = workerFrom(`setInterval(() => postMessage(0), ${ms | 0});`);
    if (w) w.onmessage = fn; else setInterval(fn, ms);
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

  // ── file-type icons ──
  // A page with a folded corner in the colour of its kind, a white sign for
  // what it holds, and its extension along the bottom, in the manner of
  // Apple's document icons.
  const TYPES = [
    // kind, extensions, types, colour (top, bottom)
    ['image', /^(jpe?g|png|gif|webp|avif|heic|heif|bmp|tiff?|dng|raw|cr2|nef|arw)$/, /^image\//, '#3ad8c6', '#0a9fa4'],
    ['video', /^(mp4|mov|m4v|webm|mkv|avi|3gp|wmv|flv|mts)$/, /^video\//, '#bd6dff', '#7637e8'],
    ['audio', /^(mp3|m4a|aac|wav|flac|ogg|oga|opus|aiff?|amr|wma|mid|midi)$/, /^audio\//, '#ff7193', '#ef3963'],
    ['pdf', /^pdf$/, /pdf/, '#ff6c61', '#e0322a'],
    ['doc', /^(docx?|pages|rtf|odt)$/, /word|opendocument\.text|rtf/, '#60a2ff', '#2a69f0'],
    ['sheet', /^(xlsx?|xlsm|csv|tsv|numbers|ods)$/, /sheet|excel|csv/, '#45d67e', '#16a34e'],
    ['slides', /^(pptx?|key|odp)$/, /presentation|powerpoint/, '#ffb94f', '#ff8500'],
    ['archive', /^(zip|rar|7z|tar|gz|tgz|bz2|xz)$/, /zip|compressed|x-tar|x-7z|x-rar/, '#c6b398', '#8f7b61'],
    ['app', /^(apk|aab|xapk|ipa|dmg|pkg|exe|msi|deb|rpm)$/, /android\.package|msdownload|apple-diskimage/, '#7d89ff', '#4639d4'],
    ['code', /^(js|mjs|ts|tsx|jsx|json|html?|css|scss|py|rb|go|rs|java|kt|swift|c|cc|cpp|h|cs|php|sh|sql|xml|ya?ml|toml|dart|vue)$/, /javascript|json|xml|x-sh|x-python/, '#64738d', '#323f56'],
    ['book', /^(epub|mobi|azw3?|fb2|ibooks)$/, /epub/, '#ecaa60', '#bf651b'],
    ['font', /^(ttf|otf|woff2?)$/, /font/, '#4b4b50', '#1c1c1e'],
    ['design', /^(psd|ai|fig|sketch|xd|svg|eps|indd|blend|obj|stl|fbx|glb|gltf)$/, /photoshop|illustrator|svg/, '#ff82da', '#d23aa4'],
    ['contact', /^(vcf|vcard)$/, /vcard/, '#8798b0', '#53647c'],
    ['calendar', /^ics$/, /calendar/, '#ff9070', '#ec5533'],
    ['text', /^(txt|md|markdown|log|ini|cfg|srt|vtt|rtx)$/, /^text\//, '#ababb4', '#73737d'],
  ];
  const GENERIC = ['file', null, null, '#b4b4bc', '#83838d'];
  const DOT = 'fill="#fff" stroke="none"';
  const GLYPHS = { // each drawn in a 24-unit square, in white
    image: `<rect x="3" y="4.5" width="18" height="15" rx="3"/><circle cx="9" cy="9.8" r="1.9" ${DOT}/><path d="M3.6 17.6 9 12.4l3.9 3.8 2.9-2.8 4.6 4.4"/>`,
    video: `<rect x="2.5" y="5" width="19" height="14" rx="3.5"/><path d="M10.2 9.1v5.8l4.9-2.9z" fill="#fff"/>`,
    audio: `<path d="M9 17.5V6.2l10.5-2.2v11.3"/><circle cx="6.4" cy="17.6" r="2.7" ${DOT}/><circle cx="16.9" cy="15.4" r="2.7" ${DOT}/>`,
    pdf: `<path d="M6 5.5h12M6 9.5h12M6 13.5h7"/><path d="M5.5 19c1.6-2.6 2.8 1.7 4.6-.8s2.4 1.5 4.2-.6 2 1 4.2-.4"/>`,
    doc: `<path d="M5 5.5h14M5 9.5h14M5 13.5h14M5 17.5h9"/>`,
    sheet: `<rect x="3" y="4" width="18" height="16" rx="2.5"/><path d="M3 9.5h18M3 14.8h18M9.6 4v16"/>`,
    slides: `<rect x="3" y="4" width="18" height="12" rx="2.2"/><path d="M8 12.5V10M12 12.5V7.8M16 12.5v-1.6M12 16v3.6M8.8 20h6.4"/>`,
    archive: `<path d="M12 2.6h2.4M9.6 5.2H12M12 7.8h2.4M9.6 10.4H12" stroke-width="2.2"/><rect x="8.6" y="13" width="6.8" height="8.4" rx="2.2"/><path d="M12 15.8v2.8"/>`,
    app: `<path d="M12 3 20 7.5v9L12 21l-8-4.5v-9z"/><path d="M4.3 7.6 12 12l7.7-4.4M12 12v8.8"/>`,
    code: `<path d="M8.5 7.5 4 12l4.5 4.5M15.5 7.5 20 12l-4.5 4.5M13.4 5.5l-2.8 13"/>`,
    book: `<path d="M3.5 5.5c3-1.2 6-1.1 8.5.8 2.5-1.9 5.5-2 8.5-.8v13c-3-1.2-6-1.1-8.5.8-2.5-1.9-5.5-2-8.5-.8z"/><path d="M12 6.3v13"/>`,
    font: `<text x="12" y="17.4" text-anchor="middle" font-size="14.5" font-weight="700" ${DOT} font-family="-apple-system, BlinkMacSystemFont, Inter, sans-serif">Aa</text>`,
    design: `<path d="M12 3 18.5 13 16 20.5H8L5.5 13z"/><path d="M12 3v7.4"/><circle cx="12" cy="12" r="1.7" ${DOT}/>`,
    contact: `<circle cx="12" cy="8.8" r="3.6"/><path d="M5 20c.9-3.9 3.7-6 7-6s6.1 2.1 7 6"/>`,
    calendar: `<rect x="3" y="5" width="18" height="15.5" rx="2.6"/><path d="M3 10h18M8 3v4M16 3v4"/>`,
    text: `<path d="M5 6h14M5 10h14M5 14h14M5 18h7"/>`,
    file: `<path d="M6 7.5h12M6 11.5h12M6 15.5h8"/>`,
  };
  function typeOf(name, mime) {
    const ext = extOf(name).toLowerCase();
    return TYPES.find((t) => t[1].test(ext)) || (mime && TYPES.find((t) => t[2].test(mime))) || GENERIC;
  }
  let iconN = 0;
  const PAGE = 'M9 0h31l20 20v47a9 9 0 0 1-9 9H9a9 9 0 0 1-9-9V9a9 9 0 0 1 9-9z';
  function typeIcon(name, mime, small) {
    const [kind, , , top, bottom] = typeOf(name, mime);
    const id = 'fi' + ++iconN;
    const ext = extOf(name);
    const label = small ? '' : `<text x="30" y="68.5" text-anchor="middle" font-size="${ext.length > 4 ? 7.6 : 9.4}" font-weight="700" letter-spacing=".5" fill="#fff" fill-opacity=".94" font-family="-apple-system, BlinkMacSystemFont, Inter, sans-serif">${ext}</text>`;
    const box = el('span', 'ficon');
    box.dataset.kind = kind;
    box.innerHTML = `<svg viewBox="0 0 60 76" aria-hidden="true">
      <defs>
        <linearGradient id="${id}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${top}"/><stop offset="1" stop-color="${bottom}"/></linearGradient>
        <linearGradient id="${id}g" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#fff" stop-opacity=".3"/><stop offset=".45" stop-color="#fff" stop-opacity="0"/></linearGradient>
      </defs>
      <path d="${PAGE}" fill="url(#${id})"/>
      <path d="${PAGE}" fill="url(#${id}g)"/>
      <path d="M40 0v12.5a7.5 7.5 0 0 0 7.5 7.5H60z" fill="#000" fill-opacity=".14" transform="translate(-1.2 1.6)"/>
      <path d="M40 0v12.5a7.5 7.5 0 0 0 7.5 7.5H60z" fill="#fff" fill-opacity=".55"/>
      <g transform="translate(15.4 ${small ? 23.6 : 22.4}) scale(1.22)" fill="none" stroke="#fff" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${GLYPHS[kind]}</g>
      ${label}
    </svg>`;
    return box;
  }

  function fileCard(f) {
    const c = el('div', 'filecard');
    const b = el('b'); b.textContent = f.name;
    const s = el('span'); s.textContent = fmtSize(f.size);
    c.append(typeIcon(f.name, f.mime || f.type || ''), b, s);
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

    // The page proves the code is still its own with a private token kept
    // beside it, so after a sleep, a Wi-Fi blip or a reload it gets the same
    // code back, instead of a new one that would strand a phone knowing the old.
    let token = store.get('throw.screenToken') || '';
    if (!/^[a-z0-9]{20,40}$/.test(token)) {
      token = Array.from(crypto.getRandomValues(new Uint32Array(4)), (n) => n.toString(36).padStart(7, '0')).join('');
      store.set('throw.screenToken', token);
    }

    let peer = null;
    let openTimer = 0;
    let claimSince = 0;  // when the code first turned out to be held by another session
    let owner = true;    // this tab is the one showing the code (only one tab may)
    let waiting = null;  // a request to take over once the tab showing it closes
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
      const online = owner && !!peer && peer.open && !peer.disconnected && !peer.destroyed;
      const natural = items.length ? 'view' : !owner ? 'elsewhere' : conns.size ? 'ready' : 'pair';
      if (natural === 'pair' || !owner) showPair = false;
      device.dataset.state = showPair ? 'pair' : natural;
      device.dataset.live = conns.size ? '1' : '0';

      const st = $('sStatus');
      const tx = $('sStatusText');
      if (!owner) {
        st.className = 'status';
        tx.textContent = 'Showing in another tab';
      } else if (!online) {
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
      btn.hidden = natural === 'pair' || !owner;
      btn.textContent = showPair ? 'Hide QR Code' : 'Show QR Code';
      $('showSaved').hidden = !put.length;
    }

    // ── connection to the handshake server ──
    function open() {
      clearTimeout(openTimer);
      if (!owner) return;
      const p = peer = new Peer(PREFIX + code.toLowerCase(), { debug: 0, token });
      p.on('open', () => {
        if (peer !== p) return;
        log('ready as', prettyCode(code));
        claimSince = 0;
        store.set('throw.screenCode', code);
        renderPair();
        update();
      });
      p.on('connection', (c) => {
        if (peer === p) onConn(c);
        else { try { c.close(); } catch { /* never opened */ } }
      });
      p.on('disconnected', () => {
        if (peer !== p) return;
        log('handshake line dropped');
        update();
        setTimeout(() => back(p), 1500);
      });
      p.on('error', (err) => {
        if (peer !== p) return;
        log('handshake error:', err.type || errText(err));
        if (err.type === 'unavailable-id') {
          // Someone else holds the code. With the token that is almost never
          // a stranger: it is an older copy of this page the server has not
          // let go of yet. Keep asking for it; take a new code only after
          // three minutes, because a new code strands the phone.
          const now = Date.now();
          if (!claimSince) claimSince = now;
          peer = null;
          try { p.destroy(); } catch { /* already gone */ }
          if (now - claimSince > 180000) {
            log('giving up on', prettyCode(code), '- taking a new code');
            code = newCode();
            claimSince = 0;
            renderPair();
          }
          openTimer = setTimeout(open, Math.min(8000, 1500 + (now - claimSince) / 10));
        } else if (p.destroyed) {
          peer = null;
          openTimer = setTimeout(open, 3000);
        }
        update();
      });
    }

    // Back on the line after it dropped, keeping the same code.
    function back(p) {
      if (!owner || peer !== p || p.destroyed || !p.disconnected) return;
      try { p.reconnect(); } catch (err) { log('could not reconnect:', errText(err)); }
    }

    // In the background the browser slows this page's timers, the server stops
    // hearing from it and hangs up, and the phone finds nobody there. A
    // worker's clock keeps the line warm instead.
    steadyEvery(4000, () => {
      const p = peer;
      if (!owner || !p || p.destroyed) return;
      if (p.disconnected) { back(p); return; }
      if (p.open) { try { p.socket.send({ type: 'HEARTBEAT' }); } catch { /* line closing */ } }
    });

    // Only one tab may show the code at a time; two would fight over it. A
    // second tab steps aside, takes over when the first one closes, or takes
    // over straight away when asked to.
    function ask(mode) {
      if (waiting) { waiting.abort(); waiting = null; }
      const opts = mode === 'try' ? { ifAvailable: true } : mode === 'steal' ? { steal: true } : { signal: (waiting = new AbortController()).signal };
      navigator.locks.request('throw-screen', opts, (lock) => {
        if (!lock) { stepAside(); ask('wait'); return undefined; }
        waiting = null;
        takeOver();
        return new Promise(() => { /* held for as long as this page is open */ });
      }).catch(() => {
        // Another tab took over (or a wait was called off, while not showing anyway).
        if (owner) { log('another tab took over'); stepAside(); ask('wait'); }
      });
    }
    function stepAside() {
      owner = false;
      clearTimeout(openTimer);
      const p = peer;
      peer = null;
      // Closing the connections sends the phones looking again, and they find the other tab.
      if (p) { try { p.destroy(); } catch { /* already gone */ } }
      conns.clear();
      update();
    }
    function takeOver() {
      owner = true;
      // The tab that had it may have moved on to another code.
      const saved = cleanCode(store.get('throw.screenCode'));
      if (CODE_RE.test(saved) && saved !== code) code = saved;
      renderPair();
      update();
      open();
    }
    $('useHere').addEventListener('click', () => ask('steal'));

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
        thumbUrl: null, url: null, done: false, shown: false, // thumbUrl: a photo's preview, or a video's poster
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
      const src = item.kind === 'image' ? item.thumbUrl || item.url : item.kind === 'video' ? item.thumbUrl : null;
      b.classList.toggle('vid', item.kind === 'video');
      if (src) {
        const im = new Image();
        im.alt = '';
        im.draggable = false;
        im.src = src;
        b.append(im);
      } else {
        const s = el('span', 'mini');
        s.append(typeIcon(item.name, item.mime, true));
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
      if ((item.kind === 'image' || item.kind === 'video') && item.w && item.h) {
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
      const pic = item.kind === 'image' ? item.thumbUrl || item.url : item.kind === 'video' ? item.thumbUrl : null;
      bd.style.backgroundImage = pic ? `url("${pic}")` : 'none';
      $('vName').textContent = item.name;
      $('saveOne').disabled = !item.done;

      if (!item.done && item.ring) {
        // Still arriving, and worth watching: its preview out of focus, the ring over it.
        const under = (item.kind === 'image' || item.kind === 'video') && item.thumbUrl && item.w && item.h;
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
        if (item.thumbUrl) node.poster = item.thumbUrl;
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
        // Something newer already took the stage while this one was in the air.
        if (current && items.indexOf(current) > items.indexOf(item)) { cheer(); return; }
        select(item);
        cheer();
      };
      if (document.hidden || matchMedia('(prefers-reduced-motion: reduce)').matches) { land(); return; }

      const t = fitRect(item);
      const fly = el('div', 'flyer');
      Object.assign(fly.style, { left: t.left + 'px', top: t.top + 'px', width: t.width + 'px', height: t.height + 'px' });
      if (item.kind === 'image' || (item.kind === 'video' && item.thumbUrl)) {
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
    addEventListener('pagehide', () => {
      const p = peer;
      peer = null;
      try { if (p) p.destroy(); } catch { /* already gone */ }
    });
    addEventListener('pageshow', (ev) => { if (ev.persisted) { conns.clear(); update(); if (owner) open(); } });

    renderPair();
    update();
    if (navigator.locks && navigator.locks.request) ask('try'); else open();
  }

  // ───────────────────────── the thrower ─────────────────────────
  function startThrow(code) {
    const deck = $('deck');
    $('vThrow').hidden = false;
    $('helpHost').textContent = siteName();
    $('helpCode').textContent = prettyCode(code);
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
    let thrown = 0;
    let uid = 0;
    let held = 0;          // bytes of picked files being kept in memory
    let reads = Promise.resolve();
    let lastInput = $('inPhotos');
    const queue = [];      // the stack on screen, waiting to be thrown
    const outbox = [];     // thrown, and on their way, one at a time
    const acks = new Map();
    const pongs = new Map();

    // The pill at the top tells the whole story of a throw: connected, then a
    // ring that fills while it travels, then a tick when it has landed.
    const arc = document.querySelector('#tStatus .arc');
    let line = ['wait', 'Connecting…']; // how the connection is doing
    let runDone = 0;       // landed so far in this run of throws, for "2 of 4"
    let curP = 0;          // how much of the one in flight has gone
    let shownP = 0;
    let sentNote = '';
    let sentTimer = 0;
    let settling = false;  // just finished; a moment's grace in case more is thrown
    function setStatus(cls, text) {
      line = [cls, text];
      paintStatus();
    }
    function paintStatus() {
      let cls;
      let text;
      if (outbox.length && !connected) {
        cls = 'wait'; text = everConnected ? 'Reconnecting…' : 'Connecting…';
      } else if (outbox.length || settling) {
        const n = runDone + outbox.length;
        cls = 'sending';
        text = n > 1 ? `Sending ${Math.min(n, runDone + 1)} of ${n}` : `Sending ${Math.round(curP * 100)}%`;
      } else if (sentNote) {
        cls = 'sent'; text = sentNote;
      } else {
        [cls, text] = line;
      }
      const st = $('tStatus');
      if (st.className !== 'status ' + cls) st.className = 'status ' + cls;
      $('tStatusText').textContent = text;
      if (cls === 'sending' && curP !== shownP) {
        // A new file starts its ring from empty at once rather than winding back.
        if (curP < shownP) { arc.style.transition = 'none'; arc.getBoundingClientRect(); }
        arc.style.strokeDashoffset = String(100 - curP * 100);
        if (curP < shownP) requestAnimationFrame(() => { arc.style.transition = ''; });
        shownP = curP;
      }
    }
    function flashSent(n) {
      sentNote = n > 1 ? n + ' Sent' : 'Sent';
      if (navigator.vibrate) navigator.vibrate([10, 60, 14]);
      clearTimeout(sentTimer);
      sentTimer = setTimeout(() => { sentNote = ''; paintStatus(); }, 1900);
      paintStatus();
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
          // Nobody has the code right now: the computer's page is closed,
          // asleep or still starting. Keep looking; it connects the moment it's back.
          misses = 0;
          setStatus('wait', 'Waiting for computer');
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
      // A link that drops and doesn't come back within a few seconds is gone,
      // even if nobody says so (a laptop that sleeps or closes its page).
      let iceTimer = 0;
      c.on('iceStateChanged', (s) => {
        log('link:', s);
        clearTimeout(iceTimer);
        if (s !== 'disconnected' && s !== 'failed') return;
        iceTimer = setTimeout(() => {
          const now = c.peerConnection && c.peerConnection.iceConnectionState;
          if (conn !== c || (now !== 'disconnected' && now !== 'failed' && now !== 'closed')) return;
          log('link lost');
          down('link lost');
          try { c.close(); } catch { /* already closed */ }
        }, s === 'failed' ? 0 : 4000);
      });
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
      const src = e.data || e.src || e.file;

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
      let beat = moved;
      const tick = setInterval(() => {
        const now = performance.now();
        const gone = queued - dc.bufferedAmount;
        onProgress(clamp(gone / (src.size || 1), 0, 1));
        // A long gap between ticks means this page was frozen (a phone does
        // that to a page in the background), not that the link is stuck.
        if (now - beat > 3000 || gone !== out) { out = gone; moved = now; }
        beat = now;
        // Nothing has left this phone for a while although it is waiting to: the link is dead.
        const limit = reading ? 25000 : ended && !dc.bufferedAmount ? 15000 : 10000;
        if (now - moved > limit) {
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
          t: 'meta', id: e.id, name: e.name || e.file.name, size: src.size, mime: e.mime || e.file.type,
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
    // picture the moment it's thrown. The card on this phone shows the same
    // preview, never the full photo: a 12-megapixel picture is far too heavy
    // to drag around smoothly.
    const THUMB = 960;
    let thumbWorker;
    let thumbN = 0;
    const thumbJobs = new Map();
    function shrinkAside(blob) {
      if (thumbWorker === undefined) {
        const able = typeof OffscreenCanvas === 'function' && 'convertToBlob' in OffscreenCanvas.prototype && typeof createImageBitmap === 'function';
        thumbWorker = able ? workerFrom(`self.onmessage = async (ev) => {
          const { n, blob, max } = ev.data;
          try {
            const bmp = await createImageBitmap(blob);
            const s = Math.min(1, max / Math.max(bmp.width, bmp.height));
            const w = Math.max(1, Math.round(bmp.width * s));
            const h = Math.max(1, Math.round(bmp.height * s));
            const cv = new OffscreenCanvas(w, h);
            const g = cv.getContext('2d');
            g.imageSmoothingQuality = 'high';
            g.drawImage(bmp, 0, 0, w, h);
            const out = await cv.convertToBlob({ type: 'image/jpeg', quality: 0.76 });
            postMessage({ n, blob: out, w: bmp.width, h: bmp.height });
            if (bmp.close) bmp.close();
          } catch (err) {
            postMessage({ n, err: (err && err.name) || 'Error' });
          }
        };`) : null;
        if (thumbWorker) thumbWorker.onmessage = (ev) => { const f = thumbJobs.get(ev.data.n); if (f) f(ev.data); };
      }
      if (!thumbWorker) return Promise.resolve(null);
      const n = ++thumbN;
      const job = new Promise((res, rej) => {
        thumbJobs.set(n, (d) => (d.err ? rej(named(d.err)) : res(d)));
        thumbWorker.postMessage({ n, blob, max: THUMB });
      });
      return within(job, 15000).finally(() => thumbJobs.delete(n));
    }
    async function shrink(blob) {
      try {
        const d = await shrinkAside(blob);
        if (d) return d;
      } catch (err) {
        log('preview worker refused:', errText(err), '- making it here instead');
      }
      const bmp = await within(createImageBitmap(blob), 8000);
      const s = Math.min(1, THUMB / Math.max(bmp.width, bmp.height));
      const cv = el('canvas');
      cv.width = Math.max(1, Math.round(bmp.width * s));
      cv.height = Math.max(1, Math.round(bmp.height * s));
      cv.getContext('2d').drawImage(bmp, 0, 0, cv.width, cv.height);
      const out = await new Promise((r) => cv.toBlob(r, 'image/jpeg', .76));
      const d = out && { blob: out, w: bmp.width, h: bmp.height };
      if (bmp.close) bmp.close();
      return d;
    }
    // A video's poster: one frame from just after the start, and its length.
    function poster(e) {
      return new Promise((res) => {
        const v = el('video');
        let over = false;
        const end = (out) => {
          if (over) return;
          over = true;
          clearTimeout(timer);
          v.removeAttribute('src');
          try { v.load(); } catch { /* nothing loaded */ }
          res(out);
        };
        const timer = setTimeout(() => end(null), 9000);
        v.muted = true;
        v.playsInline = true;
        v.preload = 'auto';
        v.onloadedmetadata = () => {
          e.dur = Number.isFinite(v.duration) ? v.duration : 0;
          v.currentTime = Math.min(.6, (e.dur || 2) / 4);
        };
        v.onseeked = () => {
          const w = v.videoWidth;
          const h = v.videoHeight;
          if (!w || !h) { end(null); return; }
          const s = Math.min(1, THUMB / Math.max(w, h));
          const cv = el('canvas');
          cv.width = Math.max(1, Math.round(w * s));
          cv.height = Math.max(1, Math.round(h * s));
          try { cv.getContext('2d').drawImage(v, 0, 0, cv.width, cv.height); } catch { end(null); return; }
          cv.toBlob((blob) => end(blob ? { blob, w, h } : null), 'image/jpeg', .76);
        };
        v.onerror = () => end(null);
        v.src = e.url;
      });
    }
    async function prep(e) {
      if (e.kind === 'file') return;
      try {
        const d = e.kind === 'image' ? await shrink(e.data || e.file) : await poster(e);
        if (d) {
          e.thumb = d.blob;
          e.turl = URL.createObjectURL(d.blob);
          e.w = d.w;
          e.h = d.h;
        }
      } catch (err) {
        // The screen will show it once the whole file has arrived.
        log('no preview for', e.file.name + ':', errText(err));
      }
    }

    // ── the deck of things waiting to be thrown ──
    function release(e) {
      if (e.url) { URL.revokeObjectURL(e.url); e.url = null; }
      if (e.turl) { URL.revokeObjectURL(e.turl); e.turl = null; }
      held -= e.mem;
      e.mem = 0;
      e.data = null;
      e.src = null;
    }

    function drop(e) {
      const i = queue.indexOf(e);
      if (i < 0) return;
      queue.splice(i, 1);
      if (e.el) e.el.remove();
      release(e);
    }

    // Still wanted: in the stack, or thrown and waiting to go.
    const live = (e) => queue.includes(e) || outbox.includes(e);

    const fits = (n) => n <= MEM_EACH && held + n <= MEM_ALL;

    // Will the phone at least start handing this over?
    async function startsOK(blob) {
      try {
        if ((await within(blob.slice(0, 65536).arrayBuffer(), 20000)).byteLength > 0 || !blob.size) return true;
      } catch (err) {
        log('first piece refused:', errLine(err));
      }
      if (typeof blob.stream !== 'function') return false;
      try {
        const rd = blob.stream().getReader();
        const first = await within(rd.read(), 20000);
        rd.cancel().catch(() => { /* nothing to cancel */ });
        return !!(first.value && first.value.byteLength);
      } catch (err) {
        log('first piece refused again:', errLine(err));
        return false;
      }
    }

    // When the phone won't hand a file over in the usual ways, three more:
    // a video or HEIC photo states its own true length, which may not be the
    // size the phone claimed; any file can be read a piece at a time as far
    // as it really goes, kept only if it checks out complete; and a photo the
    // browser can still draw is redrawn and sent as a JPEG.
    async function rescue(e, first) {
      const file = e.file;
      log('trying other ways to open', file.name, '·', file.size, 'bytes · changed', new Date(file.lastModified || 0).toISOString());
      if (/^(mp4|mov|m4v|3gp|heic|heif|avif|m4a)$/i.test(extOf(file.name)) || /mp4|quicktime|heic|heif|avif|3gpp/.test(file.type)) {
        const len = await boxLength(file).catch(() => 0);
        log('its own length:', len || 'unknown', '· the phone said', file.size);
        if (len > 0 && len < file.size) {
          const part = file.slice(0, len, file.type);
          if (fits(len)) {
            const r = await readWhole(part).catch(() => null);
            if (r) return { buf: r.buf, how: 'its true length' };
          } else if (await startsOK(part)) {
            return { src: part, how: 'its true length' };
          }
        }
      }
      if (fits(file.size)) {
        const got = await readPieces(file).catch(() => null);
        log('read in pieces:', got ? got.byteLength : 0, 'of', file.size, 'bytes', got && got.byteLength ? (complete(got) ? '(complete)' : '(not complete)') : '');
        if (got && got.byteLength && (got.byteLength === file.size || complete(got))) return { buf: got.buffer, how: 'in pieces' };
      }
      if (e.kind === 'image') {
        const buf = await redraw(file).catch((err) => { log('redraw refused:', errLine(err)); return null; });
        if (buf) {
          e.name = file.name.replace(/\.[a-z0-9]{1,5}$/i, '') + '.jpg';
          e.mime = 'image/jpeg';
          return { buf, how: 'redrawn as JPEG' };
        }
      }
      throw first;
    }

    // Takes hold of a picked file: copies it into memory if it fits, and
    // makes its preview from that copy, so the phone is asked for it only once.
    async function take(e) {
      if (!live(e)) return;
      const file = e.file;
      const t0 = performance.now();
      const keep = ({ buf, how }) => {
        e.data = new Blob([buf], { type: e.mime || file.type });
        e.mem = buf.byteLength;
        held += e.mem;
        log('opened', file.name, '·', fmtSize(e.mem), 'in', Math.round(performance.now() - t0) + ' ms (' + how + ')',
          e.mem !== file.size ? '· the device had said ' + file.size + ' bytes' : '');
      };
      try {
        if (fits(file.size)) {
          // The usual ways once; then the other ways; then the usual ways again,
          // patiently, for a photo still on its way down from the cloud.
          let r;
          try {
            r = await readWhole(file, [0]);
          } catch (err) {
            r = (await rescue(e, err).catch(() => null)) || (await readWhole(file, [800, 2000, 4000]).catch(() => null));
            if (!r) throw err;
          }
          keep(r);
        } else if (await startsOK(file)) {
          log(file.name, 'will be read as it is sent');
        } else {
          const r = await rescue(e, named('Unreadable'));
          if (r.src) { e.src = r.src; log(file.name, 'will be read as it is sent (' + r.how + ')'); } else keep(r);
        }
      } catch (err) {
        e.err = errText(err);
        log('could not open', file.name + ':', errLine(err));
      }
      if (!e.err) {
        if (e.kind !== 'file') e.url = URL.createObjectURL(e.data || e.src || file);
        await prep(e);
        if (e.w && e.h) e.ar = clamp(e.w / e.h, .8, 1.78);
      }
      e.state = e.err ? 'failed' : 'ready';
      if (!live(e)) { release(e); return; }
      fill(e);
      shapeDeck();
      hint();
    }

    // Asks the phone for a file it refused once more (a photo still coming
    // down from the cloud is often there a few seconds later).
    function reopen(e) {
      if (!queue.includes(e)) return;
      e.err = null;
      e.name = e.mime = e.src = null;
      e.state = 'reading';
      fill(e);
      hint();
      e.ready = reads = reads.then(() => take(e)).catch((err) => {
        e.err = e.err || errText(err);
        e.state = 'failed';
        fill(e);
        hint();
      });
    }

    function addFiles(list) {
      const batch = [];
      for (const file of list) {
        const e = {
          id: 'f' + Date.now().toString(36) + '-' + ++uid, file, data: null, mem: 0,
          kind: kindOf(file.type, file.name), state: 'reading', err: null,
          url: null, thumb: null, turl: null, dur: 0, w: 0, h: 0, ar: 4 / 3, el: null,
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
    const noun = (e) => (e.kind === 'image' ? 'photo' : e.kind === 'video' ? 'video' : 'file');
    const clock = (s) => Math.floor(s / 60) + ':' + String(Math.round(s % 60) % 60).padStart(2, '0');

    function fill(e) {
      const c = e.el;
      if (!c) return;
      c.classList.toggle('loading', e.state === 'reading');
      c.textContent = '';
      if (e.state === 'reading') return;
      const info = { name: e.name || e.file.name, size: (e.data || e.src || e.file).size, mime: e.mime || e.file.type };
      const shape = (w, h) => { if (w && h && !e.w) { e.ar = clamp(w / h, .8, 1.78); shapeDeck(); } };
      const plain = (node) => {
        node.replaceWith(fileCard(info));
        const tag = c.querySelector('.dur');
        if (tag) tag.remove();
        e.ar = 4 / 3;
        shapeDeck();
      };
      let node;
      if (e.err || e.kind === 'file') {
        node = fileCard(info);
        if (e.err) {
          node.classList.add('failed');
          node.querySelector('span').textContent = `Couldn’t open this ${noun(e)}`;
          const again = el('button', 'btn tinted again');
          again.type = 'button';
          again.textContent = 'Try Again';
          again.addEventListener('click', () => reopen(e));
          node.append(again);
        }
      } else if (e.turl || e.kind === 'image') {
        node = new Image();
        node.alt = '';
        node.draggable = false;
        node.decoding = 'async';
        node.onload = () => shape(node.naturalWidth, node.naturalHeight);
        node.onerror = () => { log('this browser cannot show', e.file.name, '- sending it as a file'); plain(node); };
        node.src = e.turl || e.url;
      } else {
        // A video this browser can't draw a frame of: its icon, and its length if known.
        node = fileCard(info);
        if (e.dur) node.querySelector('span').textContent = fmtSize(info.size) + ' · ' + clock(e.dur);
        e.ar = 4 / 3;
      }
      c.append(node);
      if (e.kind === 'video' && !e.err && e.turl) {
        const tag = el('span', 'dur');
        tag.textContent = e.dur ? clock(e.dur) : 'Video';
        c.append(tag);
      }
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
      $('tTitle').textContent = sent || thrown ? 'Throw Another' : 'Ready to Throw';
    }

    function renderDeck() {
      // The stack stays up while the last card is still flying off it.
      const has = queue.length > 0 || !!deck.querySelector('.leaving');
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
        if (e.el.parentNode !== deck) deck.prepend(e.el); // stacking comes from data-depth
      });
      shapeDeck();
      hint();
    }

    // ── throwing ──
    // The card leaves the moment it is thrown, at the speed the finger gave
    // it; the file follows in the background while the next card is already
    // up. The pill at the top shows the trip. Anything that fails to arrive
    // drops back onto the stack.
    function nudge(card) {
      card.style.transform = '';
      card.classList.remove('nudge');
      void card.offsetWidth;
      card.classList.add('nudge');
    }

    function throwTop(from = {}) {
      const e = queue[0];
      if (!e || !e.el) return false;
      const unread = me.kind === 'computer' ? 'That one can’t be sent. Pick it again.' : 'That one can’t be sent. Try again, or pick it from Files.';
      if (e.err) { nudge(e.el); toast(unread, 3600); return false; }
      // No screen has ever answered, or it is being looked for and not found.
      if (!connected && (!everConnected || !$('tHelp').hidden)) {
        nudge(e.el);
        toast(everConnected || !$('tHelp').hidden ? 'Your computer isn’t answering yet. Is its page open?' : 'Still connecting to your computer…');
        return false;
      }
      if (navigator.vibrate) navigator.vibrate(12);
      queue.shift();
      thrown++;
      fling(e, from);
      renderDeck();
      outbox.push(e);
      paintStatus();
      pump();
      return true;
    }

    function fling(e, from) {
      const card = e.el;
      e.el = null;
      card.classList.remove('drag', 'back', 'nudge');
      card.classList.add('leaving');
      card.style.transition = 'none';
      const x = from.x || 0;
      const y = from.y || 0;
      const r = from.r || 0;
      const s = from.s || 1;
      const speed = clamp(-(from.vy || -1.9), 1.5, 5); // px per ms, upwards
      const travel = y + card.getBoundingClientRect().bottom + 40;
      const dur = clamp((1.5 * travel) / speed, 260, 520);
      const gone = () => {
        if (!card.parentNode) return;
        card.remove();
        if (!queue.length) renderDeck();
      };
      if (matchMedia('(prefers-reduced-motion: reduce)').matches) { gone(); return; }
      const run = card.animate([
        { transform: `translate(${x}px, ${y}px) rotate(${r}deg) scale(${s})`, opacity: 1 },
        { transform: `translate(${x * 1.5}px, ${y - travel}px) rotate(${r * 1.7}deg) scale(${s * .88})`, opacity: .35 },
      ], { duration: dur, easing: 'cubic-bezier(.32, .5, .62, 1)', fill: 'forwards' });
      run.onfinish = gone;
      setTimeout(gone, dur + 250);
    }

    // Sends what has been thrown, one at a time, in the order it was thrown.
    let pumping = false;
    async function pump() {
      if (pumping) return;
      pumping = true;
      runDone = 0;
      clearTimeout(sentTimer);
      sentNote = '';
      const back = [];
      for (;;) {
        while (outbox.length) {
          const e = outbox[0];
          curP = 0;
          paintStatus();
          const res = await deliver(e);
          outbox.shift();
          if (res === 'ok') {
            runDone++;
            sent++;
            release(e);
          } else {
            back.push([e, res]);
            // The screen can't be reached at all: the rest won't get there either.
            if (res === 'away') for (const r of outbox.splice(0)) back.push([r, 'away']);
          }
        }
        // A short grace, so a quick run of throws reads as one trip, not a flicker.
        if (!runDone) break;
        settling = true;
        curP = 1;
        paintStatus();
        await sleep(450);
        settling = false;
        if (!outbox.length) break;
      }
      pumping = false;
      if (runDone) flashSent(runDone);
      if (back.length) returnToDeck(back);
      paintStatus();
      copy();
    }

    async function deliver(e) {
      await e.ready;
      if (e.err) return 'read';
      let res = 'away';
      for (let go = 1; go <= 2; go++) {
        if (!(await link(go === 1 ? 20000 : 12000))) { res = 'away'; break; }
        curP = 0;
        paintStatus();
        res = await sendEntry(e, (p) => { curP = p; paintStatus(); });
        log('sent', e.file.name, '→', res, go > 1 ? '(second go)' : '');
        if (res === 'ok' || res === 'read') break;
      }
      return res;
    }

    function returnToDeck(list) {
      for (let i = list.length - 1; i >= 0; i--) {
        const [e, res] = list[i];
        if (res === 'read') { e.err = e.err || 'Stalled'; e.state = 'failed'; }
        e.el = null;
        queue.unshift(e);
      }
      renderDeck();
      for (const [e] of list) if (e.el) e.el.classList.add('back');
      const res = list[0][1];
      const what = list.length > 1 ? 'They’re' : 'It’s';
      toast(res === 'read' ? `Couldn’t open that ${noun(list[0][0])}. Try again, or pick it from Files.`
        : res === 'away' ? `Couldn’t reach your computer. ${what} back in your stack.`
        : `That didn’t arrive in one piece. ${what} back in your stack.`, 4600);
    }

    // ── swipe up ──
    // The card follows the finger once per frame, however many touch events
    // arrive, and the card underneath rises as the top one goes.
    let drag = null;
    let dragFrame = 0;
    function paintDrag(d = drag) {
      dragFrame = 0;
      if (!d || !d.e.el) return;
      d.y = d.dy < 0 ? d.dy : d.dy * .28; // pulling down gives a little, then resists
      d.x = d.dx * .32;
      d.r = d.x * .045;
      d.s = 1 - Math.min(.04, Math.abs(d.y) / 5000);
      d.e.el.style.transform = `translate3d(${d.x}px, ${d.y}px, 0) rotate(${d.r}deg) scale(${d.s})`;
      deck.style.setProperty('--lift', clamp(-d.y / 240, 0, 1).toFixed(3));
    }
    deck.addEventListener('pointerdown', (ev) => {
      const e = queue[0];
      if (drag || ev.button || !e || !e.el || !e.el.contains(ev.target) || ev.target.closest('button')) return;
      drag = { e, id: ev.pointerId, x0: ev.clientX, y0: ev.clientY, dx: 0, dy: 0, x: 0, y: 0, r: 0, s: 1, trail: [[ev.timeStamp, ev.clientY]] };
      e.el.classList.remove('back', 'nudge');
      e.el.classList.add('drag');
      deck.classList.add('dragging');
      try { e.el.setPointerCapture(ev.pointerId); } catch { /* pointer already gone */ }
    });
    deck.addEventListener('pointermove', (ev) => {
      const d = drag;
      if (!d || ev.pointerId !== d.id) return;
      d.dx = ev.clientX - d.x0;
      d.dy = ev.clientY - d.y0;
      d.trail.push([ev.timeStamp, ev.clientY]);
      while (d.trail.length > 2 && ev.timeStamp - d.trail[0][0] > 90) d.trail.shift();
      if (!dragFrame) dragFrame = requestAnimationFrame(() => paintDrag());
    });
    const endDrag = (ev) => {
      const d = drag;
      if (!d || ev.pointerId !== d.id) return;
      drag = null;
      cancelAnimationFrame(dragFrame);
      paintDrag(d); // settle on where the finger let go
      deck.classList.remove('dragging');
      deck.style.removeProperty('--lift');
      if (!d.e.el) return;
      d.e.el.classList.remove('drag');
      // How fast the finger was moving over its last few hundredths of a second.
      const [t0, y0] = d.trail[0];
      const still = ev.timeStamp - d.trail[d.trail.length - 1][0] > 90;
      const vy = still ? 0 : (ev.clientY - y0) / Math.max(16, ev.timeStamp - t0);
      const flung = d.dy < -105 || (vy < -.45 && d.dy < -18);
      if (ev.type === 'pointerup' && flung && throwTop({ x: d.x, y: d.y, r: d.r, s: d.s, vy })) return;
      d.e.el.style.transform = ''; // springs back into place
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
      $('hintText').textContent = stuck ? `${mine} wouldn’t let the browser open this one`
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
        if (e && !e.err && !drag && connected && !document.hidden) { lastFlick = now; throwTop(); }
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
      if (e) { drop(e); renderDeck(); }
    });
    for (const id of ['inPhotos', 'inFiles']) {
      const input = $(id);
      input.addEventListener('change', async () => {
        picking = false;
        const files = [...input.files];
        log('the picker gave', files.length, files.length === 1 ? 'file' : 'files');
        if (!files.length) return;
        // A fresh pick replaces anything that couldn't be opened.
        for (const e of queue.filter((x) => x.err)) drop(e);
        await addFiles(files);
        // Cleared only once everything has been read, so the same file can be picked again.
        if (!picking) input.value = '';
      });
      input.addEventListener('cancel', () => { picking = false; log('the picker was closed without a choice'); });
    }
    $('throwAll').addEventListener('click', async () => {
      // One after another, quick enough to read as a single gesture.
      while (queue.length && throwTop()) await sleep(150);
    });
    $('vThrow').addEventListener('dragover', (ev) => ev.preventDefault());
    $('vThrow').addEventListener('drop', (ev) => {
      ev.preventDefault();
      if (ev.dataTransfer && ev.dataTransfer.files.length) addFiles([...ev.dataTransfer.files]);
    });

    const idle = () => !queue.length && !outbox.length && !sending && !picking;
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
