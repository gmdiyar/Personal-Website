// Notebook behaviour: two sides (General / Personal), collapsible index
// (as in /imperical), mobile drawer, and the margin scroll-spy.

(() => {
  const sides = { general: document.getElementById('general'), personal: document.getElementById('personal') };
  // on pages with one side (the Lab) the tabs are plain links, so only buttons switch sides
  const tabs = [...document.querySelectorAll('.spine button[role="tab"]')];
  const menuBtn = document.getElementById('menu-btn');
  const active = () => sides[document.body.dataset.side];

  // ---- choose a side ----
  const setSide = (side, { scroll = true } = {}) => {
    if (!sides[side]) return;
    document.body.dataset.side = side;
    Object.entries(sides).forEach(([k, el]) => { if (el) el.hidden = k !== side; });
    tabs.forEach(t => t.setAttribute('aria-selected', String(t.dataset.side === side)));
    if (scroll) window.scrollTo({ top: 0, behavior: 'instant' });
    spy();
  };
  tabs.forEach(t => t.addEventListener('click', () => {
    history.replaceState(null, '', '#' + t.dataset.side);
    setSide(t.dataset.side);
  }));

  // a link like #p-gallery opens the side that holds it
  const sideOf = id => (id.startsWith('p-') ? 'personal' : 'general');
  const fromHash = () => {
    const id = location.hash.slice(1);
    if (!id) return;
    if (sides[id]) return setSide(id);
    if (document.body.dataset.side !== sideOf(id)) {
      // the target was hidden, so the browser could not jump to it; jump once it is shown
      setSide(sideOf(id), { scroll: false });
      requestAnimationFrame(() => document.getElementById(id)?.scrollIntoView({ behavior: 'instant' }));
    }
  };
  window.addEventListener('hashchange', fromHash);

  document.querySelectorAll('[data-top]').forEach(a => a.addEventListener('click', e => {
    e.preventDefault(); window.scrollTo(0, 0);
  }));

  // ---- index: each subject toggles its sub-list ----
  document.querySelectorAll('button.index-item').forEach(btn => {
    const sub = btn.nextElementSibling;
    if (!sub || !sub.classList.contains('sub')) return;
    btn.addEventListener('click', () => {
      const open = btn.getAttribute('aria-expanded') === 'true';
      btn.setAttribute('aria-expanded', String(!open));
      sub.classList.toggle('open', !open);
    });
  });

  // ---- phones: the General index slides in over a dimmed page ----
  const drawer = document.getElementById('g-index') || document.querySelector('#general .index');
  const scrim = document.createElement('div');
  scrim.className = 'scrim';
  document.body.append(scrim);
  const setDrawer = open => {
    if (!drawer) return;
    drawer.classList.toggle('open', open);
    scrim.classList.toggle('on', open);
    document.documentElement.classList.toggle('drawer-open', open);
    menuBtn?.setAttribute('aria-expanded', String(open));
    if (open) drawer.querySelector('.index-close, a, button')?.focus({ preventScroll: true });
  };
  const closeDrawer = () => setDrawer(false);
  menuBtn?.addEventListener('click', () => setDrawer(!drawer?.classList.contains('open')));
  scrim.addEventListener('click', closeDrawer);
  document.querySelectorAll('.index-close').forEach(b => b.addEventListener('click', closeDrawer));
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && drawer?.classList.contains('open')) { closeDrawer(); menuBtn?.focus(); } });
  document.querySelectorAll('.index').forEach(i => i.addEventListener('click', e => {
    if (e.target.closest('a')) closeDrawer();
  }));
  window.matchMedia('(min-width: 821px)').addEventListener('change', e => { if (e.matches) closeDrawer(); });

  // ---- scroll-spy for the visible side ----
  function spy() {
    const root = active();
    if (!root) return;
    const y = window.innerHeight * 0.3;
    const links = [...root.querySelectorAll('.toc-local a')];
    let cur = 0;
    links.forEach((a, i) => {
      const t = document.querySelector(a.getAttribute('href'));
      if (t && t.getBoundingClientRect().top < y) cur = i;
    });
    links.forEach((a, i) => a.classList.toggle('on', i === cur));

    const chapters = [...root.querySelectorAll('.toc > li, .form')];
    const btns = [...root.querySelectorAll('.index-item')];
    let ch = -1;
    chapters.forEach((li, i) => {
      const r = li.getBoundingClientRect();
      if (r.top < y && r.bottom > y) ch = i;
    });
    btns.forEach((b, i) => b.classList.toggle('active', i === ch));
  }
  window.addEventListener('scroll', spy, { passive: true });

  setSide(sides[location.hash.slice(1)] ? location.hash.slice(1) : 'general', { scroll: false });
  fromHash();
})();

// ---- full-screen viewer: on an entry's own page, click its picture (or any
//      picture added to the page) to see it edge to edge with its commentary.
//      Zoom with the wheel, a pinch, double-click, or + and −; drag to look
//      around; a mini map shows where you are. ←/→ step through, Esc closes,
//      N hides or shows the notes, 0 fits the picture again.
(() => {
  const PICS = '.wp img';
  const pics = () => [...document.querySelectorAll(PICS)].filter(p => !p.closest('a'));
  if (!pics().length) return;

  const v = document.createElement('div');
  v.className = 'viewer'; v.hidden = true;
  v.setAttribute('role', 'dialog'); v.setAttribute('aria-modal', 'true'); v.setAttribute('aria-label', 'Picture');
  v.innerHTML = `
    <img class="viewer-img" alt="" draggable="false">
    <div class="viewer-zoom" role="group" aria-label="Zoom">
      <button class="vz-out" aria-label="Zoom out">−</button>
      <button class="vz-level" aria-label="Fit to screen">100%</button>
      <button class="vz-in" aria-label="Zoom in">+</button>
    </div>
    <button class="viewer-close" aria-label="Close">×</button>
    <button class="viewer-prev" aria-label="Previous">‹</button>
    <button class="viewer-next" aria-label="Next">›</button>
    <div class="viewer-info"><div class="viewer-cap"></div><div class="viewer-note"></div></div>
    <div class="viewer-map" aria-hidden="true"><img alt="" draggable="false"><span></span></div>
    <button class="viewer-notes-btn" aria-pressed="true">Notes</button>`;
  document.body.append(v);
  const q = s => v.querySelector(s);
  const img = q('.viewer-img'), cap = q('.viewer-cap'), note = q('.viewer-note'), notesBtn = q('.viewer-notes-btn');
  const map = q('.viewer-map'), mapImg = q('.viewer-map img'), mapBox = q('.viewer-map span'), level = q('.vz-level');
  let list = [], i = 0, opener = null, idle;

  // ---- zoom state: the picture is laid out to fit the screen (fit), then
  //      moved by (tx, ty) and scaled by s from its top-left corner ----
  let fit = { x: 0, y: 0, w: 1, h: 1 }, s = 1, tx = 0, ty = 0, maxS = 4;
  const vw = () => v.clientWidth, vh = () => v.clientHeight;

  function layout() {
    const nw = img.naturalWidth || 1, nh = img.naturalHeight || 1;
    const k = Math.min(vw() / nw, vh() / nh);
    fit = { w: nw * k, h: nh * k, x: (vw() - nw * k) / 2, y: (vh() - nh * k) / 2 };
    Object.assign(img.style, { left: fit.x + 'px', top: fit.y + 'px', width: fit.w + 'px', height: fit.h + 'px' });
    maxS = Math.max(4, 2.5 / k);              // at least 4×, or 2.5× the file's own pixels
    s = 1; tx = ty = 0; apply();
  }
  function clamp() {
    const W = fit.w * s, H = fit.h * s;
    tx = W <= vw() ? (fit.w - W) / 2 : Math.min(-fit.x, Math.max(vw() - fit.x - W, tx));
    ty = H <= vh() ? (fit.h - H) / 2 : Math.min(-fit.y, Math.max(vh() - fit.y - H, ty));
  }
  function apply(animate) {
    clamp();
    img.classList.toggle('glide', !!animate);
    img.style.transform = `translate(${tx}px, ${ty}px) scale(${s})`;
    const zoomed = s > 1.001;
    v.classList.toggle('zoomed', zoomed);
    level.textContent = Math.round(s * 100) + '%';
    q('.vz-out').disabled = !zoomed; q('.vz-in').disabled = s >= maxS - 0.001;
    // the mini map: the visible part of the picture, as a box over a thumbnail
    if (zoomed) {
      const x0 = (-fit.x - tx) / (fit.w * s), y0 = (-fit.y - ty) / (fit.h * s);
      const x1 = (vw() - fit.x - tx) / (fit.w * s), y1 = (vh() - fit.y - ty) / (fit.h * s);
      const c = t => Math.min(1, Math.max(0, t));
      Object.assign(mapBox.style, {
        left: c(x0) * 100 + '%', top: c(y0) * 100 + '%', width: (c(x1) - c(x0)) * 100 + '%', height: (c(y1) - c(y0)) * 100 + '%',
      });
    }
  }
  // zoom to scale n, keeping the screen point (cx, cy) still
  function zoomTo(n, cx = vw() / 2, cy = vh() / 2, animate) {
    n = Math.min(maxS, Math.max(1, n));
    const ux = (cx - fit.x - tx) / s, uy = (cy - fit.y - ty) / s;
    s = n; tx = cx - fit.x - ux * s; ty = cy - fit.y - uy * s;
    apply(animate);
  }
  // centre the view on a point of the picture given as fractions (0–1)
  function centreOn(fx, fy, animate) {
    tx = vw() / 2 - fit.x - fx * fit.w * s; ty = vh() / 2 - fit.y - fy * fit.h * s;
    apply(animate);
  }

  // ---- open, step, close ----
  const show = n => {
    i = (n + list.length) % list.length;
    const pic = list[i], wp = pic.closest('.wp'), own = pic.matches('.wp-pic');
    const src = pic.dataset.full ? new URL(pic.dataset.full, location.href).href : (pic.currentSrc || pic.src);
    const title = wp.querySelector('.wp-title')?.textContent.trim() || '', by = wp.querySelector('.wp-by')?.textContent.trim() || '';
    img.alt = pic.alt || title;
    img.onload = layout;
    img.src = src; mapImg.src = src;
    if (img.complete && img.naturalWidth) layout();
    // the entry's own picture: title, then who and when, and the commentary; any other picture: its caption
    cap.innerHTML = '';
    if (own && title) {
      const t = document.createElement('i'); t.textContent = title;
      cap.append(t, by ? ', ' + by : '');
    } else if (!own) cap.textContent = pic.closest('figure')?.querySelector('figcaption')?.textContent.trim() || '';
    const n2 = own ? wp.querySelector('.wp-note') : null;
    note.innerHTML = n2 ? n2.innerHTML : '';
    note.hidden = !n2 || !n2.textContent.trim();
    notesBtn.hidden = !cap.textContent && note.hidden;
    q('.viewer-prev').hidden = q('.viewer-next').hidden = list.length < 2;
  };
  const wake = () => { v.classList.remove('idle'); clearTimeout(idle); idle = setTimeout(() => v.classList.add('idle'), 2500); };
  const open = pic => {
    list = pics(); opener = pic;
    v.hidden = false; document.documentElement.classList.add('viewing');
    show(list.indexOf(pic));
    requestAnimationFrame(() => v.classList.add('on'));
    v.requestFullscreen?.().catch(() => {});
    q('.viewer-close').focus({ preventScroll: true });
    wake();
  };
  const close = () => {
    if (v.hidden) return;
    v.classList.remove('on', 'zoomed'); v.hidden = true; document.documentElement.classList.remove('viewing');
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    opener?.focus?.({ preventScroll: true });
  };
  const toggleNotes = () => {
    const off = v.classList.toggle('no-notes');
    notesBtn.setAttribute('aria-pressed', String(!off));
  };

  pics().forEach(p => {
    p.tabIndex = 0; p.setAttribute('role', 'button'); p.setAttribute('aria-label', 'View full screen' + (p.alt ? ': ' + p.alt : ''));
    p.addEventListener('click', () => open(p));
    p.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open(p); } });
  });
  window.addEventListener('keydown', e => {
    if (v.hidden) return;
    e.stopImmediatePropagation();
    const step = 80;
    if (e.key === 'Escape') { if (s > 1.001) zoomTo(1, undefined, undefined, true); else close(); }
    else if (e.key === '+' || e.key === '=') zoomTo(s * 1.5, undefined, undefined, true);
    else if (e.key === '-' || e.key === '_') zoomTo(s / 1.5, undefined, undefined, true);
    else if (e.key === '0') zoomTo(1, undefined, undefined, true);
    else if (s > 1.001 && e.key.startsWith('Arrow')) {   // zoomed: arrows look around
      tx += { ArrowLeft: step, ArrowRight: -step }[e.key] || 0; ty += { ArrowUp: step, ArrowDown: -step }[e.key] || 0; apply(true);
    }
    else if (e.key === 'ArrowRight') show(i + 1);
    else if (e.key === 'ArrowLeft') show(i - 1);
    else if (e.key.toLowerCase() === 'n') toggleNotes();
    else return;
    e.preventDefault(); wake();
  }, true);
  document.addEventListener('fullscreenchange', () => { if (!document.fullscreenElement && !v.hidden) close(); });
  window.addEventListener('resize', () => { if (!v.hidden) layout(); });
  q('.viewer-close').onclick = close;
  q('.viewer-prev').onclick = () => show(i - 1);
  q('.viewer-next').onclick = () => show(i + 1);
  q('.vz-in').onclick = () => zoomTo(s * 1.5, undefined, undefined, true);
  q('.vz-out').onclick = () => zoomTo(s / 1.5, undefined, undefined, true);
  level.onclick = () => zoomTo(1, undefined, undefined, true);
  notesBtn.onclick = toggleNotes;

  // ---- wheel, drag, pinch, swipe, double-click ----
  v.addEventListener('wheel', e => {
    if (e.target.closest('.viewer-note')) return;   // let long notes scroll
    e.preventDefault(); wake();
    zoomTo(s * Math.exp(-e.deltaY * (e.deltaMode ? 0.05 : 0.0018)), e.clientX, e.clientY);
  }, { passive: false });

  const pts = new Map();
  let start = null, pinch = null, moved = false, clickTimer = null, lastTap = 0;
  v.addEventListener('pointerdown', e => {
    if (e.target.closest('button, .viewer-note, .viewer-map')) return;
    pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
    try { v.setPointerCapture(e.pointerId); } catch {}
    if (pts.size === 1) { start = { x: e.clientX, y: e.clientY, tx, ty, onImg: e.target === img }; moved = false; }
    if (pts.size === 2) {
      const [a, b] = [...pts.values()];
      pinch = { d: Math.hypot(a.x - b.x, a.y - b.y), s }; moved = true;
    }
  });
  v.addEventListener('pointermove', e => {
    wake();
    if (!pts.has(e.pointerId)) return;
    pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pinch && pts.size === 2) {
      const [a, b] = [...pts.values()];
      zoomTo(pinch.s * Math.hypot(a.x - b.x, a.y - b.y) / pinch.d, (a.x + b.x) / 2, (a.y + b.y) / 2);
      return;
    }
    if (!start) return;
    const dx = e.clientX - start.x, dy = e.clientY - start.y;
    if (Math.abs(dx) + Math.abs(dy) > 4) moved = true;
    if (s > 1.001) { tx = start.tx + dx; ty = start.ty + dy; v.classList.add('panning'); apply(); }
  });
  const up = e => {
    if (!pts.has(e.pointerId)) return;
    pts.delete(e.pointerId);
    v.classList.remove('panning');
    if (pts.size < 2) pinch = null;
    if (pts.size) { const [p] = pts.values(); start = { x: p.x, y: p.y, tx, ty }; return; }
    const dx = e.clientX - (start?.x ?? e.clientX), onImg = !!start?.onImg;
    start = null;
    if (s <= 1.001 && moved && Math.abs(dx) > 50 && e.pointerType !== 'mouse') { show(i + (dx < 0 ? 1 : -1)); return; }   // swipe
    if (moved || !onImg) return;
    // a tap on the picture: twice zooms in or out, once (after a moment) hides or shows the notes
    const now = Date.now();
    if (now - lastTap < 300) {
      clearTimeout(clickTimer); lastTap = 0;
      if (s > 1.001) zoomTo(1, undefined, undefined, true); else zoomTo(Math.min(3, maxS), e.clientX, e.clientY, true);
    } else {
      lastTap = now;
      clickTimer = setTimeout(() => { if (s <= 1.001 && (cap.innerHTML || !note.hidden)) toggleNotes(); }, 300);
    }
  };
  v.addEventListener('pointerup', up);
  v.addEventListener('pointercancel', up);

  // the mini map: click or drag on it to move the view there
  const mapAt = e => {
    const r = mapImg.getBoundingClientRect();
    centreOn(Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)), Math.min(1, Math.max(0, (e.clientY - r.top) / r.height)));
  };
  let mapDrag = false;
  map.addEventListener('pointerdown', e => { mapDrag = true; try { map.setPointerCapture(e.pointerId); } catch {} mapAt(e); e.stopPropagation(); });
  map.addEventListener('pointermove', e => { if (mapDrag) mapAt(e); });
  map.addEventListener('pointerup', () => { mapDrag = false; });
  map.addEventListener('pointercancel', () => { mapDrag = false; });
})();
