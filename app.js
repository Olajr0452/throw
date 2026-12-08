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
    p.setAttribute('fill', '#090b11');
    svg.append(p);
    return svg;
  }

  // ───────────────────────── the screen ─────────────────────────
  function startScreen() {
    const device = $('device');
    const lights = $('lights');
    const strip = $('strip');
    const main = $('vMain');
    $('vScreen').hidden = false;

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

    function renderPair() {
      $('pairCode').textContent = prettyCode(code);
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
      btn.textContent = showPair ? 'Hide QR code' : 'Show QR code';
    }

    // The ring of marching lights is drawn to the frame's real pixel size so
    // the dashes tile exactly around the corners.
    function drawLights() {
      const w = device.offsetWidth + 14;
      const h = device.offsetHeight + 14;
      if (w < 40 || h < 40) return;
      const rad = (parseFloat(getComputedStyle(device).borderTopLeftRadius) || 0) + 5;
      const per = 2 * (w - 4 + h - 4 - 4 * rad) + 2 * Math.PI * rad;
      const len = Math.max(24, Math.round(per / 24) * 24);
      lights.setAttribute('viewBox', `0 0 ${w} ${h}`);
      for (const r of lights.querySelectorAll('rect')) {
        r.setAttribute('x', 2); r.setAttribute('y', 2);
        r.setAttribute('width', w - 4); r.setAttribute('height', h - 4);
        r.setAttribute('rx', rad); r.setAttribute('pathLength', len);
      }
    }
    new ResizeObserver(drawLights).observe(device);

    // ── connection to the handshake server ──
    function open() {
      peer = new Peer(PREFIX + code.toLowerCase(), { debug: 0 });
      peer.on('open', () => {
        sameIdTries = 0;
        store.set('throw.screenCode', code);
        renderPair();
        update();
      });
      peer.on('connection', onConn);
      peer.on('disconnected', () => {
        update();
        setTimeout(() => { if (peer && !peer.destroyed && peer.disconnected) peer.reconnect(); }, 1500);
      });
      peer.on('error', (err) => {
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
        inc: null,
        seen: performance.now(),
        pings: false,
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
        showPair = false;
        conn.send(JSON.stringify({ t: 'hello', name: me.name, kind: me.kind }));
        update();
      });
      conn.on('data', (d) => onData(conn, st, d));
      const gone = () => {
        if (!conns.has(conn)) return;
        conns.delete(conn);
        if (st.inc) { failIncoming(st.inc); st.inc = null; }
        update();
      };
      conn.on('close', gone);
      conn.on('error', gone);
    }

    // ── receiving ──
    function onData(conn, st, d) {
      st.seen = performance.now();
      if (typeof d === 'string') {
        let m;
        try { m = JSON.parse(d); } catch { return; }
        if (m.t === 'ping') { st.pings = true; return; }
        if (m.t === 'meta') beginIncoming(st, m);
        else if (m.t === 'end') endIncoming(conn, st, m);
        return;
      }
      const inc = st.inc;
      if (!inc) return;
      const buf = d instanceof ArrayBuffer ? d : d && d.buffer ? d.buffer.slice(d.byteOffset, d.byteOffset + d.byteLength) : null;
      if (!buf) return;
      if (inc.thumbLeft > 0) {
        inc.thumbParts.push(buf);
        inc.thumbLeft -= buf.byteLength;
        if (inc.thumbLeft <= 0) {
          inc.item.thumbUrl = URL.createObjectURL(new Blob(inc.thumbParts, { type: 'image/jpeg' }));
          inc.thumbParts = null;
          arrive(inc.item);
        }
        return;
      }
      inc.parts.push(buf);
      inc.got += buf.byteLength;
      const item = inc.item;
      if (inc.got > item.size) { failIncoming(inc); st.inc = null; return; }
      item.progress = item.size ? inc.got / item.size : 1;
      const now = performance.now();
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
      };
      lastKind = st.kind;
      st.inc = { item, thumbLeft: clamp(m.thumbSize | 0, 0, 4e6), thumbParts: [], parts: [], got: 0 };
      // Pictures wait for their preview so they can fly in looking like themselves.
      if (!st.inc.thumbLeft && item.kind !== 'image') arrive(item);
    }

    function endIncoming(conn, st, m) {
      const inc = st.inc;
      if (!inc || inc.item.sid !== String(m.id)) return;
      st.inc = null;
      const item = inc.item;
      if (inc.got !== item.size) {
        conn.send(JSON.stringify({ t: 'bad', id: m.id }));
        failIncoming(inc);
        return;
      }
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
      flyIn(item);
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
    new ResizeObserver(sizeShot).observe(main);

    function renderMain() {
      const item = current;
      main.textContent = '';
      const bd = $('backdrop');
      if (!item) { bd.style.backgroundImage = 'none'; $('vName').textContent = ''; return; }
      item.progEl = null;
      const demote = () => { item.kind = 'file'; refresh(item); };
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
      const pic = item.kind === 'image' ? item.thumbUrl || item.url : null;
      bd.style.backgroundImage = pic ? `url("${pic}")` : 'none';
      $('vName').textContent = item.name;
      $('saveOne').disabled = !item.done;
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
        device.classList.remove('catch');
        void device.offsetWidth;
        device.classList.add('catch');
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
    async function share(list) {
      if (!handheldScreen || !navigator.canShare) return false;
      const files = list.map((it) => new File([it.blob], it.name || 'file', { type: it.blob.type }));
      if (!navigator.canShare({ files })) return false;
      try { await navigator.share({ files }); return true; } catch (err) { return err && err.name === 'AbortError'; }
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
    $('saveOne').addEventListener('click', async () => {
      if (current && current.done && !(await share([current]))) save(current);
    });
    $('saveAll').addEventListener('click', async () => {
      const ready = items.filter((i) => i.done);
      if (!ready.length || (await share(ready))) return;
      for (const it of ready) { save(it); await sleep(300); }
    });

    $('showCode').addEventListener('click', () => { showPair = !showPair; update(); });
    addEventListener('keydown', (ev) => {
      if (!current || (ev.key !== 'ArrowLeft' && ev.key !== 'ArrowRight')) return;
      const next = items[items.indexOf(current) + (ev.key === 'ArrowRight' ? 1 : -1)];
      if (next) select(next);
    });
    addEventListener('online', update);
    addEventListener('offline', update);

    // A sender pings every few seconds. One that has gone quiet (tab closed,
    // phone locked) is dropped, so the page never claims a device that left.
    setInterval(() => {
      const now = performance.now();
      for (const [c, st] of conns) {
        if (st.pings && now - st.seen > 12000) { try { c.close(); } catch { /* already closed */ } }
      }
    }, 3000);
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

    const me = deviceInfo();
    let did = cleanCode(store.get('throw.did'));
    if (did.length !== 8) { did = newCode(); store.set('throw.did', did); }

    let peer = null;
    let conn = null;
    let connected = false;
    let retryTimer = 0;
    let target = { kind: 'computer' };
    let sent = 0;
    let uid = 0;
    let lastInput = $('inPhotos');
    const queue = [];
    const acks = new Map();

    function setStatus(cls, text) {
      $('tStatus').className = 'status ' + cls;
      $('tStatusText').textContent = text;
    }

    function toast(text) {
      const t = $('toast');
      t.textContent = text;
      t.classList.add('show');
      clearTimeout(toast.timer);
      toast.timer = setTimeout(() => t.classList.remove('show'), 2600);
    }

    // ── connection ──
    function boot() {
      peer = new Peer({ debug: 0 });
      peer.on('open', () => { if (!connected) connect(); });
      peer.on('disconnected', () => {
        setTimeout(() => { if (peer && !peer.destroyed && peer.disconnected) peer.reconnect(); }, 1500);
      });
      peer.on('error', (err) => {
        if (err.type === 'peer-unavailable') {
          setStatus('off', 'Screen not found');
          $('tHelp').hidden = false;
          retry(3000);
        } else if (peer.destroyed) {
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

    function connect() {
      clearTimeout(retryTimer);
      if (connected) return;
      if (!peer || peer.destroyed) { boot(); return; }
      if (peer.disconnected) { peer.reconnect(); retry(2000); return; }
      if (!peer.open) { retry(1500); return; }
      if (conn) { const old = conn; conn = null; try { old.close(); } catch { /* never opened */ } }
      if ($('tHelp').hidden) setStatus('wait', 'Connecting…');

      const c = conn = peer.connect(PREFIX + code.toLowerCase(), {
        reliable: true,
        serialization: 'raw',
        metadata: { name: me.name, kind: me.kind, did },
      });
      const giveUp = setTimeout(() => { if (conn === c && !c.open) retry(0); }, 12000);
      c.on('open', () => {
        clearTimeout(giveUp);
        if (conn !== c) { c.close(); return; }
        connected = true;
        setStatus('on', 'Connected');
        $('tHelp').hidden = true;
      });
      c.on('data', (d) => {
        if (typeof d !== 'string') return;
        let m;
        try { m = JSON.parse(d); } catch { return; }
        if (m.t === 'hello') { target = m; copy(); }
        else if (m.t === 'got' || m.t === 'bad') { const f = acks.get(m.id); if (f) f(m.t === 'got'); }
      });
      const down = () => {
        clearTimeout(giveUp);
        if (conn !== c) return;
        conn = null;
        connected = false;
        for (const f of acks.values()) f(false);
        setStatus('wait', 'Reconnecting…');
        retry(1200);
      };
      c.on('close', down);
      c.on('error', down);
    }

    document.addEventListener('visibilitychange', () => { if (!document.hidden && !connected) connect(); });
    setInterval(() => {
      if (connected && conn && conn.open) { try { conn.send('{"t":"ping"}'); } catch { /* closing */ } }
    }, 4000);
    addEventListener('pagehide', () => {
      try { if (conn) conn.close(); } catch { /* already closed */ }
      try { if (peer) peer.destroy(); } catch { /* already gone */ }
    });
    addEventListener('pageshow', (ev) => { if (ev.persisted && !connected) connect(); });
    addEventListener('online', () => { if (!connected) connect(); });

    // ── sending one file ──
    function drained(dc) {
      return new Promise((res) => {
        const done = () => { dc.removeEventListener('bufferedamountlow', done); clearInterval(iv); res(); };
        dc.bufferedAmountLowThreshold = 1 << 20;
        dc.addEventListener('bufferedamountlow', done);
        const iv = setInterval(() => { if (dc.readyState !== 'open' || dc.bufferedAmount <= 1 << 20) done(); }, 120);
      });
    }

    async function sendEntry(e, onProgress) {
      const c = conn;
      if (!c || !c.open) return false;
      const dc = c.dataChannel;
      const max = (c.peerConnection && c.peerConnection.sctp && c.peerConnection.sctp.maxMessageSize) || 16384;
      const CHUNK = max >= 65536 ? 65536 : 16000;
      const BLOCK = 1 << 20;
      const file = e.file;
      const acked = new Promise((res) => acks.set(e.id, res));
      // Progress counts what has actually left this device, not what is queued.
      let queued = 0;
      const tick = setInterval(() => onProgress(clamp((queued - dc.bufferedAmount) / (file.size || 1), 0, 1)), 200);
      try {
        c.send(JSON.stringify({
          t: 'meta', id: e.id, name: file.name, size: file.size, mime: file.type,
          w: e.w, h: e.h, thumbSize: e.thumb ? e.thumb.size : 0,
        }));
        if (e.thumb) {
          const tb = await e.thumb.arrayBuffer();
          for (let o = 0; o < tb.byteLength; o += CHUNK) c.send(tb.slice(o, o + CHUNK));
        }
        for (let off = 0; off < file.size; off += BLOCK) {
          const block = await file.slice(off, off + BLOCK).arrayBuffer();
          for (let o = 0; o < block.byteLength; o += CHUNK) {
            if (conn !== c || !c.open) return false;
            if (dc.bufferedAmount > 4 << 20) await drained(dc);
            const piece = block.slice(o, o + CHUNK);
            c.send(piece);
            queued += piece.byteLength;
          }
        }
        c.send(JSON.stringify({ t: 'end', id: e.id }));
        return await acked;
      } catch {
        return false;
      } finally {
        clearInterval(tick);
        acks.delete(e.id);
      }
    }

    // A small preview travels ahead of the file so the screen can show the
    // picture the moment it's thrown.
    async function prep(e) {
      if (e.kind !== 'image') return;
      try {
        const bmp = await createImageBitmap(e.file);
        const s = Math.min(1, 720 / Math.max(bmp.width, bmp.height));
        const cv = el('canvas');
        cv.width = Math.max(1, Math.round(bmp.width * s));
        cv.height = Math.max(1, Math.round(bmp.height * s));
        cv.getContext('2d').drawImage(bmp, 0, 0, cv.width, cv.height);
        const blob = await new Promise((r) => cv.toBlob(r, 'image/jpeg', .72));
        if (blob) { e.thumb = blob; e.w = bmp.width; e.h = bmp.height; }
        if (bmp.close) bmp.close();
      } catch { /* the screen will show it once the whole file has arrived */ }
    }

    // ── the deck of things waiting to be thrown ──
    function addFiles(list) {
      for (const file of list) {
        const e = { id: 'f' + ++uid, file, kind: kindOf(file.type, file.name), url: null, thumb: null, w: 0, h: 0, ar: 4 / 3, el: null, busy: false };
        if (e.kind !== 'file') e.url = URL.createObjectURL(file);
        e.ready = prep(e);
        queue.push(e);
      }
      renderDeck();
    }

    function buildCard(e) {
      const c = el('div', 'card');
      const shape = (w, h) => { if (w && h) { e.ar = clamp(w / h, .8, 1.78); shapeDeck(); } };
      const plain = (node) => { node.replaceWith(fileCard(e.file)); e.ar = 4 / 3; shapeDeck(); };
      if (e.kind === 'image') {
        const im = new Image();
        im.alt = '';
        im.draggable = false;
        im.onload = () => shape(im.naturalWidth, im.naturalHeight);
        im.onerror = () => plain(im);
        im.src = e.url;
        c.append(im);
      } else if (e.kind === 'video') {
        const v = el('video');
        v.muted = true;
        v.playsInline = true;
        v.preload = 'metadata';
        v.onloadedmetadata = () => shape(v.videoWidth, v.videoHeight);
        v.onerror = () => plain(v);
        v.src = e.url + '#t=0.1';
        c.append(v);
      } else {
        c.append(fileCard(e.file));
      }
      return c;
    }

    // Cards waiting underneath take the top card's shape, so only their edge peeks out.
    function shapeDeck() {
      const top = queue[0];
      if (!top) return;
      for (const e of queue.slice(0, 3)) if (e.el) e.el.style.aspectRatio = String(top.ar);
    }

    function copy() {
      const dest = target.kind === 'phone' ? 'your phone' : target.kind === 'tablet' ? 'your tablet' : 'the laptop';
      $('tCopy').textContent = `Pick one or more. They go straight to ${dest} and are never uploaded.`;
      $('tTitle').textContent = sent ? 'Throw another one.' : 'Throw something.';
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
        if (!e.el) e.el = buildCard(e);
        e.el.dataset.depth = i;
        if (e.el.parentNode !== deck) deck.prepend(e.el);
      });
      shapeDeck();
      const all = $('throwAll');
      all.hidden = queue.length < 2;
      all.textContent = `Throw all ${queue.length}`;
      hint();
    }

    function chip(card, text) {
      let c = card.querySelector('.sendchip');
      if (!text) { if (c) c.remove(); return; }
      if (!c) { c = el('div', 'sendchip'); card.append(c); }
      c.textContent = text;
    }

    async function throwTop(fromY = 0) {
      const e = queue[0];
      if (!e || e.busy) return false;
      const card = e.el;
      if (!connected) {
        card.style.transform = '';
        card.classList.remove('nudge');
        void card.offsetWidth;
        card.classList.add('nudge');
        toast('Not connected to your screen yet');
        return false;
      }
      e.busy = true;
      if (navigator.vibrate) navigator.vibrate(12);
      chip(card, 'Sending…');
      card.style.transform = `translateY(${Math.min(-46, fromY)}px) scale(.965)`;

      const t0 = performance.now();
      await e.ready;
      const ok = await sendEntry(e, (p) => {
        if (performance.now() - t0 > 700) chip(card, `Sending… ${Math.round(p * 100)}%`);
      });
      if (!ok) {
        e.busy = false;
        chip(card, null);
        card.style.transform = '';
        toast('That one didn’t go through. Try again.');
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
        if (e.url) URL.revokeObjectURL(e.url);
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
      const touch = matchMedia('(pointer: coarse)').matches;
      $('hintText').textContent = flickOn ? 'Swipe up, or flick your phone' : touch ? 'Swipe up to throw' : 'Drag up, or press Enter';
      $('enableFlick').hidden = !needsTap || flickOn;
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
        if (e && !e.busy && !drag && connected && !document.hidden) { lastFlick = now; throwTop(); }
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
    const pick = (input) => { lastInput = input; input.click(); };
    $('pickPhotos').addEventListener('click', () => pick($('inPhotos')));
    $('pickFiles').addEventListener('click', () => pick($('inFiles')));
    $('addMore').addEventListener('click', () => lastInput.click());
    for (const id of ['inPhotos', 'inFiles']) {
      $(id).addEventListener('change', (ev) => {
        addFiles([...ev.target.files]);
        ev.target.value = '';
      });
    }
    $('throwAll').addEventListener('click', async () => {
      while (queue.length && (await throwTop())) await sleep(90);
    });
    $('vThrow').addEventListener('dragover', (ev) => ev.preventDefault());
    $('vThrow').addEventListener('drop', (ev) => {
      ev.preventDefault();
      if (ev.dataTransfer && ev.dataTransfer.files.length) addFiles([...ev.dataTransfer.files]);
    });

    renderDeck();
    boot();
  }

  // ───────────────────────── join by code ─────────────────────────
  function startJoin() {
    $('vJoin').hidden = false;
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
