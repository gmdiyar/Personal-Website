// Site editor. Runs only when served by _admin/server.py on this computer.
// The page is loaded into an iframe with its scripts switched off, edited as
// a live DOM, then written back to disk as clean HTML.
(() => {
  'use strict';

  const TOKEN = document.querySelector('meta[name="admin-token"]').content;
  const $ = s => document.querySelector(s);
  const $$ = s => [...document.querySelectorAll(s)];
  const frame = $('#frame');

  let page = 'index.html';
  let pageDepth = 0;
  let doc = null;            // the edited document (inside the iframe)
  let sel = null;            // selected element
  let editing = null;        // element currently being text-edited
  let editStart = '';
  let savedRange = null;
  let originalSide = null;   // body[data-side] as written in the file
  let viewSide = 'general';
  let clip = null;           // cut/copied HTML
  let justMoved = false;
  let replacing = false;     // next library click swaps the selected image
  let dirty = false;
  let themeDirty = false;
  let fontDirty = false;
  let past = [];
  let future = [];
  let hoverEl = null;

  // CSS only present while editing; removed on save
  const EDIT_CSS = `
    html { scroll-behavior: auto !important; }
    body[data-admin-side="personal"] #general { display: none !important; }
    body[data-admin-side="personal"] #personal { display: grid !important; }
    body[data-admin-side="general"] #personal { display: none !important; }
    .sub { display: grid !important; }
    .w-link { display: none !important; }
    a, button { cursor: default; }
    .admin-hover { outline: 1px dashed #2563eb !important; outline-offset: -1px !important; }
    .admin-sel { outline: 2px solid #2563eb !important; outline-offset: -2px !important; }
    [contenteditable="true"] { outline: 2px solid #d97706 !important; outline-offset: 2px !important; cursor: text !important; }
    .admin-empty {
      min-height: 30px; outline: 1px dashed #9ca3af !important; outline-offset: -1px;
      background-image: repeating-linear-gradient(45deg, rgba(37,99,235,.06) 0 8px, transparent 8px 16px) !important;
    }
    .admin-sel { cursor: grab; }
    body.admin-dragmode, body.admin-dragmode * { cursor: grabbing !important; user-select: none !important; }
    body.admin-nodrop, body.admin-nodrop * { cursor: not-allowed !important; }
    body.admin-samples [data-sample] { outline: 2px dashed #d97706 !important; outline-offset: 2px; }
    #personal .section, .songs .form { display: block !important; }
    .form-head::after { content: none !important; }
    .works:empty { outline: 1px dashed #9ca3af; outline-offset: 4px; }
    .works:empty::before { content: "Empty: add works in the Works tab"; display: block; padding: 20px; color: #6b6e67; font: 13px system-ui, sans-serif; text-align: center; }
    .admin-dragging, .admin-dragging * { opacity: .35 !important; pointer-events: none !important; }
  `;

  // ======================================================================
  // helpers
  // ======================================================================
  async function api(method, url, body, type) {
    const headers = { 'X-Admin-Token': TOKEN };
    if (type) headers['Content-Type'] = type;
    const r = await fetch(url, { method, body, headers });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error || r.statusText);
    return j;
  }
  const writeFile = (path, text) =>
    api('POST', '/__api/file?path=' + encodeURIComponent(path), text, 'text/plain; charset=utf-8');

  let toastTimer;
  function toast(msg, err) {
    const t = $('#toast');
    t.textContent = msg; t.classList.toggle('err', !!err); t.hidden = false;
    clearTimeout(toastTimer); toastTimer = setTimeout(() => (t.hidden = true), err ? 5000 : 2200);
  }

  function setDirty(v) {
    dirty = v;
    const s = $('#status'), d = dirty || themeDirty || fontDirty;
    s.textContent = d ? 'Unsaved changes' : 'Saved';
    s.classList.toggle('dirty', d);
  }

  const rel = path => '../'.repeat(pageDepth) + path;
  const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const VOID = /^(IMG|BR|HR|INPUT|META|LINK|SOURCE|AREA|COL|EMBED|TRACK|WBR)$/;

  function label(el) {
    let s = el.tagName.toLowerCase();
    if (el.id) s += '#' + el.id;
    const c = [...el.classList].filter(c => !c.startsWith('admin-'))[0];
    if (c) s += '.' + c;
    return s;
  }

  function rgbToHex(v) {
    const m = String(v).match(/rgba?\(([\d.]+)[ ,]+([\d.]+)[ ,]+([\d.]+)(?:[ ,/]+([\d.]+))?/);
    if (!m) return /^#[0-9a-f]{6}$/i.test(v) ? v : (/^#[0-9a-f]{3}$/i.test(v) ? '#' + [...v.slice(1)].map(c => c + c).join('') : '#000000');
    if (m[4] !== undefined && +m[4] === 0) return '#ffffff';
    return '#' + [m[1], m[2], m[3]].map(n => (+n).toString(16).padStart(2, '0')).join('');
  }

  // ======================================================================
  // loading and saving
  // ======================================================================
  async function renderDoc(text, { scrollY = 0 } = {}) {
    const d = new DOMParser().parseFromString(text, 'text/html');
    d.querySelectorAll('script').forEach(s => {
      s.setAttribute('data-admin-type', s.getAttribute('type') ?? '__none__');
      s.setAttribute('type', 'text/x-admin-disabled');
    });
    const base = d.createElement('base');
    base.setAttribute('href', '/' + page.slice(0, page.lastIndexOf('/') + 1));
    base.setAttribute('data-admin', '');
    d.head.prepend(base);
    const st = d.createElement('style');
    st.setAttribute('data-admin', ''); st.textContent = EDIT_CSS;
    d.head.append(st);
    const tp = d.createElement('style');
    tp.setAttribute('data-admin', ''); tp.id = 'admin-theme-preview';
    d.head.append(tp);
    const fp = d.createElement('style');
    fp.setAttribute('data-admin', ''); fp.id = 'admin-font-preview';
    d.head.append(fp);
    const viewer = d.createElement('script');
    viewer.setAttribute('type', 'module'); viewer.setAttribute('src', '/js/stl-viewer.js'); viewer.setAttribute('data-admin', '');
    d.head.append(viewer);
    d.querySelectorAll('details:not([open])').forEach(x => { x.setAttribute('open', ''); x.setAttribute('data-admin-opened', ''); });

    await new Promise(res => { frame.onload = res; frame.srcdoc = '<!DOCTYPE html>\n' + d.documentElement.outerHTML; });
    doc = frame.contentDocument;
    sel = null; editing = null; hoverEl = null;
    wireFrame();
    const hasSides = !!(doc.getElementById('general') && doc.getElementById('personal'));
    $$('[data-side]').forEach(b => (b.disabled = !hasSides));
    if (hasSides) applySide(viewSide);
    updateThemePreview();
    markEmpty();
    renderInspector();
    fillPageTab();
    showLabUI();
    showGrid();
    if (!$('#tab-works').hidden) renderWorks();
    placeHandle();
    doc.defaultView.scrollTo(0, scrollY);
  }

  async function loadPage(path) {
    if ((dirty || themeDirty || fontDirty) && !confirm('Discard unsaved changes?')) { $('#page-select').value = page; return false; }
    const { exists, text } = await api('GET', '/__api/file?path=' + encodeURIComponent(path));
    if (!exists) { toast('Page not found: ' + path, true); return false; }
    page = path; pageDepth = path.split('/').length - 1;
    originalSide = new DOMParser().parseFromString(text, 'text/html').body.getAttribute('data-side');
    viewSide = originalSide === 'personal' ? 'personal' : 'general';
    await renderDoc(text);
    await loadTheme();
    await loadFont();
    past = [snapshot()]; future = [];
    frameSig = frameSignature();
    knownPages = formOfPage() ? pagePaths(doc) : new Set();
    themeDirty = false; setDirty(false);
    $('#page-select').value = path;
    $('#view-live').href = '/' + path;
    return true;
  }

  function cleanTree(root) {
    root.querySelectorAll('[data-admin]').forEach(n => n.remove());
    root.querySelectorAll('stl-viewer').forEach(v => { v.innerHTML = ''; });
    for (const el of [root, ...root.querySelectorAll('*')]) {
      [...el.classList].filter(c => c.startsWith('admin-')).forEach(c => el.classList.remove(c));
      if (el.getAttribute('class') === '') el.removeAttribute('class');
      if (el.getAttribute('style') === '') el.removeAttribute('style');
      el.removeAttribute('contenteditable');
      if (el.hasAttribute('data-admin-opened')) { el.removeAttribute('open'); el.removeAttribute('data-admin-opened'); }
      if (el.hasAttribute('data-admin-type')) {
        const t = el.getAttribute('data-admin-type');
        if (t === '__none__') el.removeAttribute('type'); else el.setAttribute('type', t);
        el.removeAttribute('data-admin-type');
      }
    }
    return root;
  }

  function serialize() {
    const html = cleanTree(doc.documentElement.cloneNode(true));
    const body = html.querySelector('body');
    body.removeAttribute('data-admin-side');
    if (originalSide === null) body.removeAttribute('data-side'); else body.setAttribute('data-side', originalSide);
    return '<!DOCTYPE html>\n' + html.outerHTML + '\n';
  }

  // Stylesheets and scripts carry a ?v= number so browsers fetch the new copy after a change.
  // A page saved from an older copy, or one that was never bumped (The Lab, new entries), could
  // keep an old number and look out of step with the rest of the site. On every save and every
  // new page, each shared file gets the highest number found on this page, the home page or
  // any Personal page, so all pages always load the same current styles.
  async function keepNewestAssets(html, path = page) {
    try {
      const key = f => f.split('/').pop();
      const newest = {};
      const scan = t => { for (const m of t.matchAll(/([\w./-]+\.(?:css|js))\?v=(\d+)/g)) newest[key(m[1])] = Math.max(newest[key(m[1])] || 0, +m[2]); };
      for (const f of [path, 'index.html', 'personal/literature.html', 'personal/art.html']) {
        const { exists, text } = await api('GET', '/__api/file?path=' + encodeURIComponent(f));
        if (exists) scan(text);
      }
      return html.replace(/([\w./-]+\.(?:css|js))\?v=(\d+)/g, (all, f, v) => (newest[key(f)] > +v ? `${f}?v=${newest[key(f)]}` : all));
    } catch { return html; }
  }

  async function save() {
    if (editing) finishEdit();
    try {
      if (themeDirty) {
        ensureThemeLink();
        await writeFile('css/theme.css', themeCSS());
        themeDirty = false;
      }
      if (fontDirty) await saveFont();
      if (dirty) {
        labBeforeSave();
        await ensureLinks();
        await writeFile(page, await keepNewestAssets(serialize()));
        try { await syncEntryPages(); } catch (e) { setDirty(false); toast('Saved, but the entries’ own pages were not all updated: ' + e.message, true); return; }
        try { await syncRegister(); } catch (e) { toast('Saved, but The Lab list was not updated: ' + e.message, true); return setDirty(false); }
      }
      setDirty(false);
      toast('Saved');
    } catch (e) {
      toast('Save failed: ' + e.message, true);
    }
  }

  // ======================================================================
  // history
  // ======================================================================
  function snapshot() {
    const body = cleanTree(doc.body.cloneNode(true));
    const head = doc.head.cloneNode(true);
    head.querySelectorAll('[data-admin]').forEach(n => n.remove());
    return {
      head: head.innerHTML,
      body: body.innerHTML,
      attrs: [...doc.body.attributes].filter(a => a.name !== 'class' || a.value.replace(/admin-\S+/g, '').trim()).map(a => [a.name, a.value]),
    };
  }

  // the frame's shape: which children the body, the two sides and the top bar hold, in order
  let frameSig = '';
  function frameSignature() {
    if (!doc || !doc.body) return '';
    return [doc.body, ...doc.querySelectorAll('.main, .spine, .spine-tabs')].map(p =>
      [...p.children].filter(k => !k.hasAttribute('data-admin'))
        .map(k => k.tagName + '#' + (k.id || '') + '.' + [...k.classList].filter(c => !c.startsWith('admin-')).join('.')).join('|')
    ).join('\n');
  }

  function record() {
    if (frameSig && past.length && frameSignature() !== frameSig) {
      restore(past[past.length - 1]);
      toast('That would have broken the page frame (the columns or the top bar), so it was undone.', true);
      return false;
    }
    setTimeout(placeHandle, 0);
    past.push(snapshot());
    if (past.length > 150) past.shift();
    future = [];
    markEmpty();
    setDirty(true);
    renderLabPanel();
    renderSamples();
  }

  function restore(s) {
    if (editing) { editing.removeAttribute('contenteditable'); editing = null; }
    const keep = [...doc.head.querySelectorAll('[data-admin]')];
    const curHead = doc.head.cloneNode(true);
    curHead.querySelectorAll('[data-admin]').forEach(n => n.remove());
    if (curHead.innerHTML !== s.head) { doc.head.innerHTML = s.head; keep.forEach(n => n.hasAttribute('href') ? doc.head.prepend(n) : doc.head.append(n)); }
    doc.body.innerHTML = s.body;
    [...doc.body.attributes].forEach(a => doc.body.removeAttribute(a.name));
    s.attrs.forEach(([n, v]) => doc.body.setAttribute(n, v));
    if (doc.getElementById('general')) applySide(viewSide);
    const entry = isEntryPage(page) && doc.querySelector('.wp');
    if (entry) paintPage(doc, designOf(entry).tone);
    sel = null; hoverEl = null;
    frameSig = frameSignature();
    markEmpty(); renderInspector(); fillPageTab(); placeHandle();
    if (!$('#tab-works').hidden) renderWorks();
    setDirty(true);
  }
  function undo() { if (past.length > 1) { future.push(past.pop()); restore(past[past.length - 1]); } }
  function redo() { if (future.length) { const s = future.pop(); past.push(s); restore(s); } }

  // ======================================================================
  // the canvas
  // ======================================================================
  function applySide(side) {
    viewSide = side;
    doc.body.setAttribute('data-admin-side', side);
    if (originalSide !== null) doc.body.setAttribute('data-side', side);
    $$('.topbar [data-side]').forEach(b => b.classList.toggle('on', b.dataset.side === side));
    markEmpty();
  }

  const CONTAINERS = new Set(['OL', 'UL', 'SECTION', 'ARTICLE', 'MAIN', 'ASIDE', 'NAV', 'FIGURE', 'BLOCKQUOTE', 'P',
    'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'LI', 'TD', 'TH', 'HEADER', 'FOOTER', 'DL', 'DD', 'DT', 'FIGCAPTION']);
  function markEmpty() {
    if (!doc) return;
    doc.querySelectorAll('.admin-empty').forEach(e => e.classList.remove('admin-empty'));
    if (!$('#guides').checked) return;
    doc.body.querySelectorAll('*').forEach(el => {
      if (el.children.length || el.textContent.trim() || el.closest('svg')) return;
      if (VOID.test(el.tagName) || /^(SCRIPT|STYLE|IFRAME|VIDEO|AUDIO|CANVAS|TEXTAREA|SELECT|BUTTON|PICTURE|OBJECT)$/.test(el.tagName)) return;
      if (CONTAINERS.has(el.tagName) || (el.tagName === 'DIV' && el.offsetHeight === 0)) el.classList.add('admin-empty');
    });
  }

  function pick(t) {
    if (t && t.nodeType !== 1) t = t.parentElement;
    if (!t || t === doc.documentElement) return doc.body;
    if (t.closest('[data-admin]')) return doc.body;
    return t.closest('stl-viewer') || t.closest('a.icon-link') || t.closest('svg') || t;
  }

  function hover(el) {
    if (hoverEl) hoverEl.classList.remove('admin-hover');
    hoverEl = el && el !== doc.body && el !== sel ? el : null;
    if (hoverEl) hoverEl.classList.add('admin-hover');
  }

  function select(el) {
    if (el && !el.isConnected) el = null;
    if (editing && editing !== el) finishEdit();
    if (sel) sel.classList.remove('admin-sel');
    sel = el && el !== doc.documentElement ? el : null;
    if (sel) { sel.classList.remove('admin-hover'); sel.classList.add('admin-sel'); }
    renderInspector();
    placeHandle();
  }

  function startEdit(el) {
    if (!el || VOID.test(el.tagName) || el.tagName === 'svg' || el === doc.body) return;
    if (el.matches('a.icon-link')) { select(el); openTab('element'); $('#icon-href').focus(); return; }
    if (editing && editing !== el) finishEdit();
    select(el);
    editing = el; editStart = el.innerHTML;
    el.setAttribute('contenteditable', 'true');
    el.focus();
    placeHandle();
  }

  function finishEdit() {
    if (!editing) return;
    const el = editing; editing = null; savedRange = null;
    el.removeAttribute('contenteditable');
    if (el.innerHTML !== editStart) record();
    renderInspector();
  }

  function wireFrame() {
    const win = doc.defaultView;
    doc.addEventListener('mouseover', e => { if (!drag || !drag.started) hover(pick(e.target)); });
    doc.addEventListener('mouseleave', () => hover(null));
    doc.addEventListener('click', e => {
      if (editing && editing.contains(e.target)) return;
      e.preventDefault(); e.stopPropagation();
      if (justMoved) { justMoved = false; return; }
      select(pick(e.target));
    }, true);
    doc.addEventListener('dblclick', e => {
      if (editing && editing.contains(e.target)) return;
      e.preventDefault();
      const t = pick(e.target);
      if (t.tagName === 'IMG') { select(t); replaceImage(); return; }
      startEdit(t);
    }, true);
    doc.addEventListener('mousedown', onPointerDownFrame, true);
    win.addEventListener('scroll', placeHandle, { passive: true });
    win.addEventListener('resize', placeHandle);
    doc.addEventListener('keydown', onKey);
    doc.addEventListener('submit', e => e.preventDefault(), true);
    doc.addEventListener('input', () => { if (editing) setDirty(true); });
    doc.addEventListener('paste', e => {
      if (!editing) return;
      e.preventDefault();
      doc.execCommand('insertText', false, e.clipboardData.getData('text/plain'));
    });
    doc.addEventListener('selectionchange', () => {
      const s = doc.getSelection();
      if (editing && s.rangeCount && editing.contains(s.anchorNode)) savedRange = s.getRangeAt(0).cloneRange();
    });
    doc.addEventListener('dragover', e => {
      if ([...e.dataTransfer.types].includes('Files')) { e.preventDefault(); hover(pick(e.target)); }
    });
    doc.addEventListener('drop', async e => {
      if (!e.dataTransfer.files.length) return;
      e.preventDefault();
      const target = pick(e.target);
      hover(null);
      const paths = await upload(e.dataTransfer.files);
      let where = target.classList.contains('admin-empty') || target === doc.body ? 'last' : 'after';
      let anchor = target === doc.body ? defaultContainer() : target;
      for (const p of paths) {
        const el = insertHTML(mediaHTML(p), where, anchor, false);
        if (el) { anchor = el; where = 'after'; }
      }
      record();
    });
    win.addEventListener('beforeunload', e => e.stopImmediatePropagation());
  }

  // ======================================================================
  // moving things: drag to reorder within the page's flow (never free offsets),
  // resize with a snapped handle, and treat lists as lists
  // ======================================================================
  let drag = null;
  const STRUCTURAL = (el) => !el || el.nodeType !== 1 || el === doc.body || el === doc.documentElement || el.matches('.main, .side, main.content, .column, .spine, .spine-tabs');
  // The page's frame: the top bar, the rug strips, and the three columns of each side.
  // A frame container's own children are fixed; things move only inside a column.
  const FRAME_PARENT = (p) => !p || p === doc.documentElement || p === doc.body || p.matches('.main, .side, .spine, .spine-tabs');
  const FRAME_EL = (el) => !el || el.nodeType !== 1 || STRUCTURAL(el) || FRAME_PARENT(el.parentElement)
    || el.matches('nav.index, aside.right, .divider, .rug, footer.end, .menu-btn, .index-close, .spine [role="tab"], .spine .sep, .spine-end, .wp, .wp-head, .wp-body');
  const REGION = (el) => (el && el.closest ? el.closest('nav.index, main.content, aside.right') : null);
  const FRAME_MSG = 'That is part of the page frame (the columns, top bar and rugs), so it stays put. Change it in the Code tab if you really mean to.';
  const isInline = (el) => (doc.defaultView.getComputedStyle(el).display || '').startsWith('inline');
  const sigOf = (el) => el.tagName + '.' + ([...el.classList].filter(c => !c.startsWith('admin-'))[0] || '');
  const LIST_CLASSES = ['gallery', 'sculptures', 'forms', 'paths', 'lab', 'toc', 'secs', 'index-links', 'glosses', 'now', 'toc-local', 'readers', 'conventions', 'sub', 'index', 'icon-links', 'tags', 'lab-rows', 'pillars', 'shelf', 'records'];

  function dominantSig(p) {
    const counts = {};
    [...p.children].filter(k => !k.hasAttribute('data-admin')).forEach(k => { const g = sigOf(k); counts[g] = (counts[g] || 0) + 1; });
    let best = null, n = 0;
    for (const [g, c] of Object.entries(counts)) if (c > n) { best = g; n = c; }
    return { sig: best, count: n };
  }
  function isListContainer(p) {
    if (!p || p.nodeType !== 1 || p === doc.body) return false;
    if (/^(UL|OL|DL)$/.test(p.tagName)) return true;
    const d = dominantSig(p);
    if (LIST_CLASSES.some(c => p.classList.contains(c))) return d.count >= 1;
    return d.count >= 3 || (d.count >= 2 && /flex|grid/.test(doc.defaultView.getComputedStyle(p).display));
  }
  // the list entry an element belongs to (an <li>, or one of a run of look-alike siblings)
  function listItemOf(el) {
    let depth = 0;
    for (let n = el; n && n !== doc.body && depth < 4; n = n.parentElement, depth++) {
      if (FRAME_EL(n)) return null;
      if (n.tagName === 'LI') return n;
      if (n.tagName === 'TD' || n.tagName === 'TH') continue; // in a table, the row is the item
      if (n.tagName === 'TR') return n.parentElement && n.parentElement.tagName === 'TBODY' ? n : null;
      const p = n.parentElement;
      if (STRUCTURAL(n) || n.tagName === 'SECTION' || !isListContainer(p)) continue;
      if (/^(UL|OL|DL)$/.test(p.tagName) || sigOf(n) === dominantSig(p).sig) return n;
    }
    return null;
  }
  // the only thing inside a list entry stands for the entry (drag or delete the whole <li>)
  const promote = (el) => {
    const p = el && el.parentElement;
    return p && p.tagName === 'LI' && p.children.length === 1 && p.textContent.trim() === el.textContent.trim() ? p : el;
  };
  const itemSiblings = (it) => [...it.parentElement.children].filter(k => (it.tagName === 'LI' ? k.tagName === 'LI' : sigOf(k) === sigOf(it)));

  // separators that are elements (old-style dividers) never pile up or dangle
  const isSep = (n) => n && n.nodeType === 1 && !n.hasAttribute('data-admin') && n.matches('.dash.thin, .sep');
  function tidySeparators(parent) {
    if (!parent || parent.nodeType !== 1 || parent === doc.documentElement) return;
    let prevSep = true;
    [...parent.children].filter(k => !k.hasAttribute('data-admin')).forEach(k => {
      if (isSep(k)) { if (prevSep) k.remove(); else prevSep = true; } else prevSep = false;
    });
    const rest = [...parent.children].filter(k => !k.hasAttribute('data-admin'));
    for (let i = rest.length - 1; i >= 0 && isSep(rest[i]); i--) rest[i].remove();
  }

  // editor-only layers that live beside <body>, so undo never touches them
  function overlay(id) {
    let e = doc.getElementById(id);
    if (!e) { e = doc.createElement('div'); e.id = id; e.setAttribute('data-admin', ''); e.setAttribute('aria-hidden', 'true'); doc.documentElement.append(e); }
    return e;
  }

  function flowIsRow(el) {
    const p = el.parentElement; if (!p) return false;
    const cs = doc.defaultView.getComputedStyle(p);
    if (cs.display.includes('flex')) return !cs.flexDirection.startsWith('column');
    if (cs.display.includes('grid')) return cs.gridTemplateColumns.split(' ').filter(Boolean).length > 1;
    if (cs.columnCount && cs.columnCount !== 'auto' && +cs.columnCount > 1) return false;
    return isInline(el);
  }

  // where would the dragged element land if dropped at (x, y)?
  function dropTarget(x, y) {
    const d = rawDropTarget(x, y);
    if (!d) return null;
    const parent = d.where === 'inside' ? d.ref : d.ref.parentElement;
    const home = REGION(drag.el);
    // never into the frame itself, and never out of the column it lives in
    if (!home || FRAME_PARENT(parent) || REGION(d.where === 'inside' ? d.ref : parent) !== home) return { invalid: true };
    return d;
  }

  function rawDropTarget(x, y) {
    const el = drag.el;
    let t = pick(doc.elementFromPoint(x, y));
    if (!t || t === doc.documentElement || el.contains(t)) return null;
    // a list entry stays a list entry: snap to entries of the same kind
    if (listItemOf(el) === el) {
      let n = t;
      while (n && n !== doc.body && !(listItemOf(n) === n && (n.tagName === 'LI' ? el.tagName === 'LI' : sigOf(n) === sigOf(el))) && n.parentElement !== el.parentElement) n = n.parentElement;
      if (n && n !== doc.body) t = n;
      else if (el.tagName === 'LI') return null;
    }
    if (t.classList.contains('admin-empty') && !VOID.test(t.tagName)) return { ref: t, where: 'inside' };
    // a block dragged over a list lands before or after the whole list, never inside one of its entries
    if (el.tagName !== 'LI' && !el.closest('li') && t.closest('li')) t = t.closest('li').closest('ul, ol') || t;
    if (!isInline(el)) while (t && t !== doc.body && isInline(t) && !STRUCTURAL(t.parentElement)) t = t.parentElement;
    // over a container's empty margin: snap to its nearest child (repeat through nested frame/columns)
    for (let guard = 0; guard < 5 && t && (STRUCTURAL(t) || t.matches('nav.index, aside.right')); guard++) {
      const kids = [...t.children].filter(k => !k.hasAttribute('data-admin') && k !== el && k.getClientRects().length);
      if (!kids.length) return { ref: t, where: 'inside' };
      let best = null, bd = Infinity;
      for (const k of kids) {
        const r = k.getBoundingClientRect();
        const dy = y < r.top ? r.top - y : y > r.bottom ? y - r.bottom : 0;
        const dx = x < r.left ? r.left - x : x > r.right ? x - r.right : 0;
        if (dy * 2 + dx < bd) { bd = dy * 2 + dx; best = k; }
      }
      t = best;
    }
    if (!t || t === el || el.contains(t)) return null;
    const r = t.getBoundingClientRect(), row = flowIsRow(t);
    const before = row ? x < r.left + r.width / 2 : y < r.top + r.height / 2;
    return { ref: t, where: before ? 'before' : 'after', row };
  }

  function showDrop(d) {
    const ind = overlay('admin-drop');
    if (!d) { ind.style.display = 'none'; return; }
    const r = d.ref.getBoundingClientRect();
    const base = 'position:fixed;z-index:2147483646;pointer-events:none;display:block;border-radius:2px;';
    if (d.where === 'inside') ind.style.cssText = base + `left:${r.left}px;top:${r.top}px;width:${r.width}px;height:${Math.max(r.height, 28)}px;outline:2px dashed #2563eb;outline-offset:-2px;background:rgba(37,99,235,.10)`;
    else if (d.row) ind.style.cssText = base + `left:${(d.where === 'before' ? r.left : r.right) - 2}px;top:${r.top}px;width:4px;height:${r.height}px;background:#2563eb;box-shadow:0 0 0 2px rgba(255,255,255,.85)`;
    else ind.style.cssText = base + `left:${r.left}px;top:${(d.where === 'before' ? r.top : r.bottom) - 2}px;width:${r.width}px;height:4px;background:#2563eb;box-shadow:0 0 0 2px rgba(255,255,255,.85)`;
  }

  function onPointerDownFrame(e) {
    if (e.button !== 0 || editing) return;
    if (e.target.id === 'admin-handle') return;
    const t = pick(e.target);
    if (!t || t === doc.body) return;
    const el = promote(sel && sel !== doc.body && sel.contains(t) ? sel : t);
    if (FRAME_EL(el)) return;
    e.preventDefault();
    drag = { el, sx: e.clientX, sy: e.clientY, started: false, drop: null };
    doc.addEventListener('mousemove', onDragMove);
    doc.addEventListener('mouseup', onDragEnd);
  }
  function onDragMove(e) {
    if (!drag) return;
    if (!drag.started) {
      if (Math.abs(e.clientX - drag.sx) + Math.abs(e.clientY - drag.sy) < 6) return;
      drag.started = true; hover(null);
      drag.el.classList.add('admin-dragging');
      doc.body.classList.add('admin-dragmode');
      placeHandle();
    }
    const d = dropTarget(e.clientX, e.clientY);
    drag.drop = d && !d.invalid ? d : null;
    showDrop(drag.drop);
    const no = overlay('admin-nodrop');
    doc.body.classList.toggle('admin-nodrop', !!(d && d.invalid));
    no.style.cssText = d && d.invalid
      ? `position:fixed;z-index:2147483647;left:${e.clientX + 14}px;top:${e.clientY + 12}px;padding:3px 8px;background:#b42318;color:#fff;font:600 12px/1.2 system-ui,sans-serif;border-radius:4px;pointer-events:none;display:block`
      : 'display:none';
    no.textContent = 'Can’t drop here';
    const win = doc.defaultView, edge = 56;
    if (e.clientY < edge) win.scrollBy(0, -16); else if (e.clientY > win.innerHeight - edge) win.scrollBy(0, 16);
  }
  function endDragUI() {
    doc.removeEventListener('mousemove', onDragMove);
    doc.removeEventListener('mouseup', onDragEnd);
    if (drag) drag.el.classList.remove('admin-dragging');
    doc.body.classList.remove('admin-dragmode', 'admin-nodrop');
    showDrop(null);
    overlay('admin-nodrop').style.display = 'none';
  }
  function onDragEnd() {
    const d = drag; endDragUI(); drag = null;
    if (!d || !d.started) return;
    justMoved = true; setTimeout(() => { justMoved = false; }, 60);
    if (!d.drop) { placeHandle(); return; }
    const el = d.el, from = el.parentElement;
    if (el.style.position === 'relative') ['position', 'left', 'top', 'right', 'bottom'].forEach(p => el.style.removeProperty(p));
    if (d.drop.where === 'inside') d.drop.ref.append(el); else d.drop.ref[d.drop.where](el);
    tidySeparators(from); tidySeparators(el.parentElement);
    record(); select(el);
  }
  function cancelDrag() { endDragUI(); drag = null; placeHandle(); }

  // ---------- resizing with a snapped corner handle ----------
  // a picture in a frame is sized and placed as one: the <figure>, not the <img> inside it
  const boxTarget = () => (sel && sel.tagName === 'IMG' && sel.parentElement && sel.parentElement.tagName === 'FIGURE' ? sel.parentElement : sel);
  function resizeTarget() {
    if (!sel || editing || STRUCTURAL(sel)) return null;
    if (sel.closest('.pillar, .wp-media')) return null;   // a pillar's picture fills it; Framing decides what shows
    if (sel.tagName === 'IMG' && sel.parentElement && sel.parentElement.tagName === 'FIGURE') return sel.parentElement;
    if (/^(IMG|VIDEO|IFRAME|STL-VIEWER)$/.test(sel.tagName)) return sel;
    if (/^(FIGURE|DIV|ASIDE|BLOCKQUOTE|PRE|TABLE|ARTICLE|UL|OL|P|H1|H2|H3|H4)$/.test(sel.tagName) && !isInline(sel)) return sel;
    return null;
  }
  function placeHandle() {
    if (!doc || !doc.documentElement) return;
    const h = overlay('admin-handle');
    const t = resizeTarget();
    if (!t || (drag && drag.started) || !t.isConnected) { h.style.display = 'none'; return; }
    const r = t.getBoundingClientRect();
    h.style.cssText = `position:fixed;z-index:2147483647;left:${r.right - 9}px;top:${r.bottom - 9}px;width:18px;height:18px;box-sizing:border-box;background:#2563eb;border:2px solid #fff;border-radius:4px;box-shadow:0 1px 5px rgba(0,0,0,.35);cursor:ew-resize;display:block`;
    h.title = 'Drag to resize (Shift: no snapping)';
    if (!h._wired) { h._wired = true; h.addEventListener('mousedown', startResize); }
  }
  function startResize(e) {
    e.preventDefault(); e.stopPropagation();
    const t = resizeTarget(); if (!t) return;
    const parent = t.parentElement, cs = doc.defaultView.getComputedStyle(parent);
    const pw = parent.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
    const startW = t.getBoundingClientRect().width, sx = e.clientX;
    const badge = overlay('admin-badge');
    const mm = (ev) => {
      let pct = ((startW + ev.clientX - sx) / pw) * 100;
      const step = $('#snap').checked && !ev.shiftKey ? 5 : 1;
      pct = Math.max(5, Math.min(100, Math.round(pct / step) * step));
      t.style.width = pct + '%';
      if (t.tagName === 'IMG') t.style.height = 'auto';
      const r = t.getBoundingClientRect();
      badge.style.cssText = `position:fixed;z-index:2147483647;left:${Math.min(r.right + 12, doc.defaultView.innerWidth - 60)}px;top:${r.bottom - 12}px;padding:3px 8px;background:#2563eb;color:#fff;font:600 12px/1.2 system-ui,sans-serif;border-radius:4px;pointer-events:none;display:block`;
      badge.textContent = pct + '%';
      placeHandle(); setDirty(true);
    };
    const mu = () => {
      doc.removeEventListener('mousemove', mm); doc.removeEventListener('mouseup', mu);
      badge.style.display = 'none';
      justMoved = true; setTimeout(() => { justMoved = false; }, 60);
      record(); renderInspector();
    };
    doc.addEventListener('mousemove', mm); doc.addEventListener('mouseup', mu);
  }

  function showGrid() {
    if (!doc || !doc.documentElement) return;
    const g = overlay('admin-grid');
    g.style.cssText = $('#gridlines').checked
      ? 'position:fixed;inset:0;z-index:2147483600;pointer-events:none;display:block;background-image:linear-gradient(to right, rgba(37,99,235,.20) 1px, transparent 1px),linear-gradient(to bottom, rgba(37,99,235,.20) 1px, transparent 1px),linear-gradient(to right, rgba(37,99,235,.07) 1px, transparent 1px),linear-gradient(to bottom, rgba(37,99,235,.07) 1px, transparent 1px);background-size:64px 64px,64px 64px,8px 8px,8px 8px'
      : 'display:none';
  }

  // ---------- list entries ----------
  function removeItem(it) {
    if (FRAME_EL(it)) { toast(FRAME_MSG, true); return; }
    const sibs = itemSiblings(it), i = sibs.indexOf(it);
    const next = sibs[i + 1] || sibs[i - 1] || null;
    const parent = it.parentElement;
    select(null); it.remove(); tidySeparators(parent); record();
    if (next && next.isConnected) select(next);
  }
  function firstTextLeaf(el) {
    const w = doc.createTreeWalker(el, NodeFilter.SHOW_TEXT, { acceptNode: n => (n.textContent.trim() ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP) });
    const t = w.nextNode();
    return t ? t.parentElement : null;
  }

  // ---------- tidy up: leftovers from the old free dragging, stray dividers ----------
  function tidyLayout() {
    if (!doc) return;
    let fixed = 0;
    doc.body.querySelectorAll('[style]').forEach(el => {
      const st = el.style;
      if (st.position === 'relative') { ['position', 'left', 'top', 'right', 'bottom'].forEach(p => st.removeProperty(p)); fixed++; }
      if (!(el.getAttribute('style') || '').trim()) el.removeAttribute('style');
    });
    doc.body.querySelectorAll('*').forEach(el => { if (el.querySelector(':scope > .dash.thin, :scope > .sep')) tidySeparators(el); });
    record(); renderInspector();
    toast(fixed ? `Tidied ${fixed} element${fixed > 1 ? 's' : ''}. Save to keep it.` : 'Nothing to tidy: the layout is clean.');
  }

  function onKey(e) {
    const mod = e.ctrlKey || e.metaKey;
    const k = e.key.toLowerCase();
    if (mod && k === 's') { e.preventDefault(); save(); return; }
    if (drag && drag.started && e.key === 'Escape') { e.preventDefault(); cancelDrag(); return; }
    if (editing) { if (e.key === 'Escape') { e.preventDefault(); finishEdit(); } return; }
    const t = e.target;
    if (t && (t.matches?.('input, textarea, select') || t.isContentEditable)) return;
    if (mod && k === 'z') { e.preventDefault(); e.shiftKey ? redo() : undo(); }
    else if (mod && k === 'y') { e.preventDefault(); redo(); }
    else if (mod && k === 'c' && sel) { e.preventDefault(); copySel(); }
    else if (mod && k === 'x' && sel) { e.preventDefault(); cutSel(); }
    else if (mod && k === 'v' && clip) { e.preventDefault(); paste($('#insert-where').value); }
    else if ((e.key === 'Delete' || e.key === 'Backspace') && sel) { e.preventDefault(); delSel(); }
    else if (e.key === 'Escape') select(null);
    else if (e.key === 'Enter' && sel) { e.preventDefault(); startEdit(sel); }
  }
  document.addEventListener('keydown', onKey);

  // ======================================================================
  // structure operations
  // ======================================================================
  function defaultContainer() {
    const root = doc.getElementById(viewSide) || doc.body;
    return root.querySelector('.wp-body') || root.querySelector('.column') || root.querySelector('main') || root;
  }

  function insertHTML(html, where, anchor, doRecord = true) {
    const tpl = doc.createElement('template');
    tpl.innerHTML = html.trim();
    const nodes = [...tpl.content.childNodes];
    const first = nodes.find(n => n.nodeType === 1);
    anchor = anchor || sel;
    if (!anchor || anchor === doc.body) { anchor = defaultContainer(); where = 'last'; }
    if ((where === 'before' || where === 'after') && FRAME_PARENT(anchor.parentElement)) {
      if (anchor.matches('nav.index, aside.right')) where = 'last';
      else { anchor = defaultContainer(); where = 'last'; }
    }
    if ((where === 'first' || where === 'last') && FRAME_PARENT(anchor)) { anchor = defaultContainer(); where = 'last'; }
    if ((where === 'first' || where === 'last') && VOID.test(anchor.tagName)) where = 'after';
    if (where === 'before') anchor.before(...nodes);
    else if (where === 'after') anchor.after(...nodes);
    else if (where === 'first') anchor.prepend(...nodes);
    else anchor.append(...nodes);
    if (doRecord) record();
    if (first) { select(first); first.scrollIntoView({ block: 'center' }); }
    return first;
  }

  const outer = el => cleanTree(el.cloneNode(true)).outerHTML;
  function copySel() { if (!sel || sel === doc.body) return; clip = outer(sel); renderInspector(); toast('Copied. Select a spot, then paste.'); }
  function cutSel() { if (!sel || sel === doc.body) return; if (FRAME_EL(promote(sel))) { toast(FRAME_MSG, true); return; } clip = outer(sel); const s = sel; select(null); s.remove(); record(); toast('Cut. Select a spot, then paste.'); }
  function paste(where) { if (clip) insertHTML(clip, where); }
  function delSel() {
    if (!sel || sel === doc.body) return;
    const target = promote(sel);
    if (FRAME_EL(target)) { toast(FRAME_MSG, true); return; }
    if (listItemOf(target) === target) { removeItem(target); return; }
    const parent = target.parentElement;
    const next = target.nextElementSibling || target.previousElementSibling || (parent !== doc.body ? parent : null);
    // a line break that only separated this from the next line ("link<br>") goes with it
    let n = target.nextSibling; while (n && n.nodeType === 3 && !n.textContent.trim()) n = n.nextSibling;
    const brAfter = n && n.nodeType === 1 && n.tagName === 'BR' && isInline(target) ? n : null;
    select(null); target.remove(); if (brAfter) brAfter.remove(); tidySeparators(parent); record();
    if (next && next.isConnected && next !== brAfter) select(next);
  }

  // ======================================================================
  // inspector
  // ======================================================================
  const PROPS = {
    'style-layout': [
      ['display', 'display', 'list:block,inline-block,flex,grid,inline,none'],
      ['position', 'position', 'list:static,relative,absolute,sticky'],
      ['width', 'width'], ['max-width', 'max width'], ['height', 'height'], ['min-height', 'min height'],
      ['top', 'top offset'], ['left', 'left offset'], ['z-index', 'layer'], ['object-fit', 'image fit', 'list:cover,contain,fill,none'],
      ['grid-template-columns', 'grid columns'], ['gap', 'gap'], ['justify-content', 'justify', 'list:flex-start,center,flex-end,space-between'],
      ['align-items', 'align items', 'list:start,center,end,stretch'],
    ],
    'style-type': [
      ['font-family', 'font', "list:inherit,'Frank Ruhl Libre', serif,Georgia, serif,system-ui, sans-serif,ui-monospace, monospace"],
      ['font-size', 'size'], ['font-weight', 'weight', 'list:300,400,500,700,900'], ['font-style', 'style', 'list:normal,italic'],
      ['color', 'text colour', 'color'], ['background-color', 'background', 'color'],
      ['text-align', 'align', 'list:left,center,right,justify'], ['line-height', 'line height'],
      ['letter-spacing', 'letter spacing'], ['text-transform', 'case', 'list:none,uppercase,lowercase,capitalize'],
      ['text-decoration', 'decoration', 'list:none,underline,line-through'], ['background-image', 'background image'],
    ],
    'style-box': [
      ['margin', 'margin'], ['padding', 'padding'], ['margin-top', 'margin top'], ['margin-bottom', 'margin bottom'],
      ['border', 'border'], ['border-radius', 'rounded corners'], ['box-shadow', 'shadow'], ['opacity', 'opacity'],
      ['transform', 'transform'], ['filter', 'filter'], ['overflow', 'overflow', 'list:visible,hidden,auto'], ['float', 'float', 'list:none,left,right'],
    ],
  };
  const propInputs = [];
  const STEP_PROPS = new Set(['width', 'max-width', 'height', 'min-height', 'top', 'left', 'gap', 'margin', 'padding', 'margin-top', 'margin-bottom', 'border-radius', 'font-size', 'letter-spacing', 'line-height']);
  const SNAP_PX = new Set(['width', 'max-width', 'height', 'min-height', 'gap', 'margin', 'padding', 'margin-top', 'margin-bottom', 'border-radius']);
  const snapPx = (v) => v.replace(/(-?\d*\.?\d+)px/g, (m, n) => Math.round(parseFloat(n) / 4) * 4 + 'px');
  function buildProps() {
    for (const [box, list] of Object.entries(PROPS)) {
      const host = $('#' + box);
      for (const [prop, name, kind] of list) {
        const l = document.createElement('label'); l.className = 'prop';
        l.innerHTML = `${esc(name)}<span class="in"></span>`;
        const inp = document.createElement('input'); inp.type = 'text'; inp.spellcheck = false;
        if (kind && kind.startsWith('list:')) {
          const dl = document.createElement('datalist'); dl.id = 'dl-' + prop;
          kind.slice(5).split(/,(?![^']*'[^,]*$)(?=\s*[^ ])/).forEach(v => { const o = document.createElement('option'); o.value = v.trim(); dl.append(o); });
          document.body.append(dl); inp.setAttribute('list', dl.id);
        }
        l.querySelector('.in').append(inp);
        let pickr = null;
        if (kind === 'color') {
          pickr = document.createElement('input'); pickr.type = 'color';
          l.querySelector('.in').append(pickr);
          pickr.addEventListener('input', () => { inp.value = pickr.value; setProp(prop, pickr.value); });
          pickr.addEventListener('change', () => record());
        }
        inp.addEventListener('input', () => setProp(prop, inp.value));
        inp.addEventListener('change', () => {
          if ($('#snap').checked && SNAP_PX.has(prop)) { inp.value = snapPx(inp.value); setProp(prop, inp.value); }
          record(); refreshRawStyle(); placeHandle();
        });
        if (STEP_PROPS.has(prop)) inp.addEventListener('keydown', (ev) => {
          if (ev.key !== 'ArrowUp' && ev.key !== 'ArrowDown') return;
          ev.preventDefault();
          const dir = ev.key === 'ArrowUp' ? 1 : -1, big = ev.shiftKey;
          let v = inp.value.trim() || (inp.placeholder || '').trim();
          if (!/\d/.test(v)) v = '0px';
          inp.value = v.replace(/(-?\d*\.?\d+)(px|%|rem|em)?/g, (m, num, unit) => {
            const u = unit || 'px', step = u === 'px' ? (big ? 16 : 4) : u === '%' ? (big ? 10 : 1) : (big ? 1 : 0.25);
            return Math.round((parseFloat(num) + dir * step) * 100) / 100 + u;
          });
          setProp(prop, inp.value); placeHandle();
          clearTimeout(inp._rec); inp._rec = setTimeout(() => { record(); refreshRawStyle(); }, 500);
        });
        host.append(l);
        propInputs.push({ prop, inp, pickr });
      }
    }
  }
  function setProp(prop, v) {
    if (!sel) return;
    if (v.trim()) sel.style.setProperty(prop, v.trim()); else sel.style.removeProperty(prop);
    setDirty(true);
  }
  function refreshProps() {
    if (!sel) return;
    const cs = doc.defaultView.getComputedStyle(sel);
    for (const { prop, inp, pickr } of propInputs) {
      inp.value = sel.style.getPropertyValue(prop);
      inp.placeholder = (cs.getPropertyValue(prop) || '').slice(0, 40);
      if (pickr) pickr.value = rgbToHex(inp.value || cs.getPropertyValue(prop));
    }
  }
  const refreshRawStyle = () => { if (sel) $('#raw-style').value = sel.getAttribute('style') || ''; };

  function imgTarget() {
    if (!sel) return null;
    if (sel.tagName === 'IMG') return sel;
    if (sel.closest('.pillar')) return sel.closest('.pillar').querySelector('img');
    if (/^(FIGURE|PICTURE|A|DIV)$/.test(sel.tagName)) { const imgs = sel.querySelectorAll('img'); if (imgs.length === 1) return imgs[0]; }
    return null;
  }

  function renderInspector() {
    $('#no-sel').hidden = !!sel;
    $('#sel-ui').hidden = !sel;
    $('#paste-row').hidden = !clip;
    if (!sel) return;

    const item = listItemOf(sel);
    $('#list-box').hidden = !item;
    if (item) {
      const sibs = itemSiblings(item);
      $('#list-pos').textContent = (sibs.indexOf(item) + 1) + ' of ' + sibs.length;
      $('#li-select').hidden = item === sel;
    }
    const box = boxTarget();
    $$('[data-chip]').forEach(b => b.classList.toggle('on', (box.style.getPropertyValue(b.dataset.chip) || '') === b.dataset.val));
    const fl = box.style.float, centred = box.style.marginLeft === 'auto' && box.style.marginRight === 'auto';
    $$('[data-place]').forEach(b => b.classList.toggle('on', b.dataset.place === (fl && fl !== 'none' ? 'float-' + fl : centred ? 'center' : 'none')));

    const crumbs = $('#crumbs'); crumbs.innerHTML = '';
    const chain = []; for (let n = sel; n && n !== doc.documentElement; n = n.parentElement) chain.unshift(n);
    chain.slice(-6).forEach(n => {
      const b = document.createElement('button'); b.textContent = label(n); b.title = label(n);
      b.onclick = () => select(n); crumbs.append(b);
    });

    $('#act-edit').textContent = editing === sel ? '✓ Done editing' : '✎ Edit text';
    const model = modelTarget();
    $('#model-box').hidden = !model;
    if (model) {
      $('#model-color').value = model.getAttribute('color') || '#e9e5dc';
      $('#model-up').value = (model.getAttribute('up') || 'z').toLowerCase();
      $('#model-spin').checked = model.getAttribute('spin') !== 'off';
      showLight(model);
    }
    const img = model ? null : imgTarget();
    renderIconBox();
    renderSevBox();
    $('#img-box').hidden = !img;
    if (img) $('#img-alt').value = img.getAttribute('alt') || '';
    renderFramer();

    refreshProps(); refreshRawStyle();

    const attrs = $('#attrs'); attrs.innerHTML = '';
    for (const a of [...sel.attributes]) {
      if (a.name === 'style' || a.name === 'contenteditable' || a.name.startsWith('data-admin')) continue;
      const value = a.name === 'class' ? a.value.split(/\s+/).filter(c => c && !c.startsWith('admin-')).join(' ') : a.value;
      if (a.name === 'class' && !value) continue;
      const row = document.createElement('div'); row.className = 'attr';
      row.innerHTML = `<code title="${esc(a.name)}">${esc(a.name)}</code><input type="text"><button title="Remove">×</button>`;
      const inp = row.querySelector('input'); inp.value = value;
      inp.onchange = () => {
        if (a.name === 'class') { const keep = [...sel.classList].filter(c => c.startsWith('admin-')); sel.setAttribute('class', [inp.value, ...keep].join(' ').trim()); }
        else sel.setAttribute(a.name, inp.value);
        record();
      };
      row.querySelector('button').onclick = () => {
        if (a.name === 'class') { const keep = [...sel.classList].filter(c => c.startsWith('admin-')); sel.setAttribute('class', keep.join(' ')); }
        else sel.removeAttribute(a.name);
        record(); renderInspector();
      };
      attrs.append(row);
    }

    const kids = $('#children'); kids.innerHTML = '';
    [...sel.children].forEach(c => {
      const b = document.createElement('button');
      const txt = c.textContent.trim().slice(0, 30);
      b.textContent = label(c) + (txt ? '  “' + txt + '”' : '');
      b.onclick = () => select(c); kids.append(b);
    });
    if (!sel.children.length) kids.innerHTML = '<span class="hint">No child elements.</span>';

    $('#inner-html').value = sel === doc.body ? cleanTree(sel.cloneNode(true)).innerHTML : outer(sel);
  }

  // inspector controls
  $('#act-edit').onclick = () => (editing === sel ? finishEdit() : startEdit(sel));
  $('#act-parent').onclick = () => { if (sel && sel.parentElement && sel !== doc.body) select(sel.parentElement); };
  $('#act-up').onclick = () => { const p = sel?.previousElementSibling; if (p) { p.before(sel); record(); sel.scrollIntoView({ block: 'center' }); } };
  $('#act-down').onclick = () => { const n = sel?.nextElementSibling; if (n) { n.after(sel); record(); sel.scrollIntoView({ block: 'center' }); } };
  $('#act-dup').onclick = () => {
    if (!sel || sel === doc.body) return;
    const c = cleanTree(sel.cloneNode(true));
    [c, ...c.querySelectorAll('[id]')].forEach(n => n.removeAttribute('id'));
    sel.after(c); record(); select(c);
  };
  $('#act-cut').onclick = cutSel;
  $('#act-copy').onclick = copySel;
  $('#act-del').onclick = delSel;
  $$('[data-paste]').forEach(b => (b.onclick = () => paste(b.dataset.paste)));

  $$('[data-cmd]').forEach(b => {
    b.addEventListener('mousedown', e => e.preventDefault());
    b.addEventListener('click', () => {
      if (!editing) { toast('Double-click some text first, then format it.'); return; }
      let arg = null;
      if (b.dataset.cmd === 'createLink') {
        arg = prompt('Link to (a web address, a page like notes.html, or #section-id):');
        if (!arg) return;
      }
      execInEditor(b.dataset.cmd, arg);
    });
  });
  function execInEditor(cmd, arg) {
    editing.focus();
    if (savedRange) { const s = doc.getSelection(); s.removeAllRanges(); s.addRange(savedRange); }
    doc.execCommand('styleWithCSS', false, true);
    doc.execCommand(cmd, false, arg);
    setDirty(true);
  }
  $('#fmt-color').addEventListener('change', e => editing ? execInEditor('foreColor', e.target.value) : toast('Double-click some text first.'));
  $('#fmt-bg').addEventListener('change', e => editing ? execInEditor('hiliteColor', e.target.value) : toast('Double-click some text first.'));

  $('#img-alt').onchange = e => { const i = imgTarget(); if (i) { i.setAttribute('alt', e.target.value); record(); } };
  $('#img-replace').onclick = replaceImage;

  // ---- framing: which part of a pillar's picture shows, and how close ----
  // Kept on the picture itself as object-position + scale. Both use the same
  // percentages, so the picture always covers its pillar, whatever its shape.
  const frameTarget = () => { const i = imgTarget(); return i && (i.closest('.pillar') || i.matches('.wp[data-template="banner"] .wp-pic')) ? i : null; };
  const FRAMERS = [$('#framer-desk'), $('#framer-phone')];
  function readFraming(img) {
    const p = (img.style.objectPosition || '').split(/\s+/).map(parseFloat);
    return { x: Number.isFinite(p[0]) ? p[0] : 50, y: Number.isFinite(p[1]) ? p[1] : 50, z: Math.max(1, parseFloat(img.style.scale) || 1) };
  }
  function paintFraming(img, f) {
    const at = `${+f.x.toFixed(1)}% ${+f.y.toFixed(1)}%`;
    img.style.objectPosition = at;
    if (f.z > 1) { img.style.scale = String(+f.z.toFixed(2)); img.style.transformOrigin = at; }
    else { img.style.removeProperty('scale'); img.style.removeProperty('transform-origin'); }
  }
  function showFraming(f) {
    FRAMERS.forEach(b => paintFraming(b.firstElementChild, f));
    $('#frame-zoom').value = f.z;
    $('#frame-zoom-val').textContent = Math.round(f.z * 100) + '%';
  }
  function setFraming(f) {
    const img = frameTarget(); if (!img) return;
    const c = v => Math.min(100, Math.max(0, v));
    const g = { x: c(f.x), y: c(f.y), z: Math.min(4, Math.max(1, f.z)) };
    paintFraming(img, g); showFraming(g); refreshRawStyle(); setDirty(true);
  }
  function renderFramer() {
    const img = frameTarget();
    $('#frame-box').hidden = !img;
    if (!img) return;
    // the shapes a pillar takes: a tall column on a computer, a wide band on a phone
    const wp = img.closest('.wp');
    if (wp) {   // a page's banner: wide on a computer, nearly square on a phone
      const i = { s: 0, l: 2 }[wp.dataset.size] ?? 1;
      FRAMERS[0].style.aspectRatio = `1200 / ${[280, 400, 560][i]}`;
      FRAMERS[1].style.aspectRatio = `335 / ${[220, 320, 440][i]}`;
    } else {
      const n = img.closest('.pillars')?.querySelectorAll('.pillar').length || 6;
      FRAMERS[0].style.aspectRatio = `${(1920 - 10 * (n + 1)) / n} / 840`;
      FRAMERS[1].style.aspectRatio = `378 / ${(730 - 6 * (n + 1)) / n}`;
    }
    FRAMERS[0].style.width = wp ? '190px' : '100px';
    FRAMERS[1].style.width = wp ? '90px' : '180px';
    FRAMERS.forEach(b => { if (b.firstElementChild.src !== img.src) b.firstElementChild.src = img.src; });
    showFraming(readFraming(img));
  }
  // moves the picture by dx, dy pixels inside one of the two previews
  function panFraming(box, from, dx, dy) {
    const pic = box.firstElementChild; if (!pic.naturalWidth) return;
    const w = box.clientWidth, h = box.clientHeight;
    const k = Math.max(w / pic.naturalWidth, h / pic.naturalHeight) * from.z;
    const spareX = pic.naturalWidth * k - w, spareY = pic.naturalHeight * k - h;
    setFraming({ z: from.z, x: spareX > 1 ? from.x - dx / spareX * 100 : from.x, y: spareY > 1 ? from.y - dy / spareY * 100 : from.y });
  }
  FRAMERS.forEach(box => {
    let start = null;
    box.addEventListener('pointerdown', e => {
      const img = frameTarget(); if (!img || e.button) return;
      box.setPointerCapture(e.pointerId);
      start = { x: e.clientX, y: e.clientY, f: readFraming(img), moved: false };
    });
    box.addEventListener('pointermove', e => {
      if (!start) return;
      start.moved = true;
      panFraming(box, start.f, e.clientX - start.x, e.clientY - start.y);
    });
    const end = () => { if (start?.moved) record(); start = null; };
    box.addEventListener('pointerup', end);
    box.addEventListener('pointercancel', end);
    box.addEventListener('keydown', e => {
      const d = { ArrowLeft: [-2, 0], ArrowRight: [2, 0], ArrowUp: [0, -2], ArrowDown: [0, 2] }[e.key], img = frameTarget();
      if (!d || !img) return;
      e.preventDefault(); e.stopPropagation();
      panFraming(box, readFraming(img), ...d); record();
    });
  });
  $('#frame-zoom').oninput = e => { const i = frameTarget(); if (i) setFraming({ ...readFraming(i), z: +e.target.value }); };
  $('#frame-zoom').onchange = () => record();
  $('#frame-reset').onclick = () => { if (frameTarget()) { setFraming({ x: 50, y: 50, z: 1 }); record(); } };

  function replaceImage() { replacing = true; openTab('images'); toast('Pick or upload an image to swap it in.'); }

  const curItem = () => (sel ? listItemOf(sel) : null);
  $('#li-select').onclick = () => { const it = curItem(); if (it) select(it); };
  $('#li-up').onclick = () => { const it = curItem(); if (!it) return; const sb = itemSiblings(it), i = sb.indexOf(it); if (i > 0) { sb[i - 1].before(it); record(); select(sel); it.scrollIntoView({ block: 'nearest' }); } };
  $('#li-down').onclick = () => { const it = curItem(); if (!it) return; const sb = itemSiblings(it), i = sb.indexOf(it); if (i < sb.length - 1) { sb[i + 1].after(it); record(); select(sel); it.scrollIntoView({ block: 'nearest' }); } };
  $('#li-add').onclick = () => {
    const it = curItem(); if (!it) return;
    const c = cleanTree(it.cloneNode(true));
    [c, ...c.querySelectorAll('[id]')].forEach(n => n.removeAttribute('id'));
    it.after(c); record(); select(c);
    const leaf = firstTextLeaf(c); if (leaf) startEdit(leaf);
    toast('Added a copy below. Type over it.');
  };
  $('#li-del').onclick = () => { const it = curItem(); if (it) removeItem(it); };

  $$('[data-chip]').forEach(b => (b.onclick = () => {
    if (!sel) return;
    const t = boxTarget(), prop = b.dataset.chip, v = b.dataset.val;
    if (v) t.style.setProperty(prop, v); else t.style.removeProperty(prop);
    if (prop === 'width' && t.tagName === 'IMG') { if (v) t.style.height = 'auto'; else t.style.removeProperty('height'); }
    record(); renderInspector();
  }));
  $$('[data-place]').forEach(b => (b.onclick = () => {
    if (!sel) return;
    const t = boxTarget(), st = t.style, m = b.dataset.place;
    st.removeProperty('float'); st.removeProperty('margin-left'); st.removeProperty('margin-right');
    if (m === 'center') { if (isInline(t)) st.display = 'block'; st.marginLeft = 'auto'; st.marginRight = 'auto'; }
    if (m.startsWith('float-')) {
      const side = m.slice(6);
      st.float = side;
      if (side === 'left') st.marginRight = '24px'; else st.marginLeft = '24px';
      if (!st.marginBottom) st.marginBottom = '8px';
      if (!st.width) st.width = '40%';
    }
    if (m === 'none' && t.tagName === 'IMG' && st.display === 'block') st.removeProperty('display');
    record(); renderInspector();
  }));
  $('#tidy').onclick = tidyLayout;
  $('#raw-style').onchange = e => {
    if (!sel) return;
    e.target.value.trim() ? sel.setAttribute('style', e.target.value.trim()) : sel.removeAttribute('style');
    record(); refreshProps();
  };
  $('#attr-add').onclick = () => {
    const n = $('#attr-new-name').value.trim(), v = $('#attr-new-value').value;
    if (!sel || !/^[a-zA-Z_:][-a-zA-Z0-9_:.]*$/.test(n)) { toast('Type an attribute name, e.g. href or id.', true); return; }
    sel.setAttribute(n, v); $('#attr-new-name').value = ''; $('#attr-new-value').value = '';
    record(); renderInspector();
  };
  $('#apply-html').onclick = () => {
    if (!sel) return;
    const v = $('#inner-html').value;
    if (sel === doc.body) { doc.body.innerHTML = v; record(); select(null); return; }
    const tpl = doc.createElement('template'); tpl.innerHTML = v.trim();
    const nodes = [...tpl.content.childNodes];
    const first = nodes.find(n => n.nodeType === 1);
    const old = sel; select(null); old.replaceWith(...nodes); record();
    if (first) select(first);
  };

  // ======================================================================
  // add blocks
  // ======================================================================
  const uid = base => (viewSide === 'personal' ? 'p-' : 'g-') + base + '-' + Math.random().toString(36).slice(2, 6);


  // ======================================================================
  // the lab: report templates, blocks, report details, and the register
  // ======================================================================
  const W = '<p>Write here.</p>';
  const labTable = (cols, rows) => `<table class="lab-table"><thead><tr>${cols.map(c => `<th>${c}</th>`).join('')}</tr></thead><tbody class="lab-rows">${(rows || [cols.map(() => '—')]).map(r => `<tr>${r.map(v => `<td>${v}</td>`).join('')}</tr>`).join('')}</tbody></table>`;
  const SEV_NAMES = ['Critical', 'High', 'Medium', 'Low', 'Info'];
  const LB = {
    term: () => '<pre class="term"><code><span class="p">$ </span>command\noutput</code></pre>',
    code: (head = 'Language') => `<div class="codeblock"><div class="codehead"><span>${head}</span><span>file</span></div><pre class="code"><code>code</code></pre></div>`,
    http: () => '<div class="pair"><div><span class="label">Request</span><pre class="code"><code>GET / HTTP/1.1\nHost: target.test</code></pre></div><div><span class="label">Response</span><pre class="code"><code>HTTP/1.1 200 OK</code></pre></div></div>',
    diff: () => '<pre class="code diff"><code><span class="del">- before</span>\n<span class="add">+ after</span></code></pre>',
    hash: () => '<p><code class="hash">sha256: —</code></p>',
    steps: () => '<ol class="steps"><li>Step</li><li>Step</li></ol>',
    timeline: () => '<ol class="timeline"><li><time>00:00</time>Event</li><li><time>00:00</time>Event</li></ol>',
    finding: (n, sev = 'High') => `<article class="finding ${sev.toLowerCase()}" id="f-${String(n).padStart(2, '0')}"><header><span class="fid">F-${String(n).padStart(2, '0')}</span><h3>Finding title</h3><span class="sev sev-${sev.toLowerCase()}">${sev}</span></header><dl class="lab-meta compact"><div><dt>CVSS</dt><dd>—</dd></div><div><dt>CWE</dt><dd>—</dd></div><div><dt>Affected</dt><dd>—</dd></div><div><dt>Status</dt><dd>Open</dd></div></dl><h4>Description</h4>${W}<h4>Evidence</h4>${'<pre class="term"><code><span class="p">$ </span>command\noutput</code></pre>'}<h4>Impact</h4>${W}<h4>Remediation</h4>${W}</article>`,
    findings: () => labTable(['ID', 'Finding', 'Severity', 'Status'], [['F-01', 'Finding title', '<span class="sev sev-high">High</span>', 'Open']]),
  };
  const nextFinding = () => (doc ? doc.querySelectorAll('.finding').length : 0) + 1;
  const SECTIONS = {
    summary:      ['Summary', W],
    objective:    ['Objective', W],
    hypothesis:   ['Hypothesis', '<div class="env hyp"><span class="env-h">Hypothesis.</span> Write here.</div>'],
    scope:        ['Scope &amp; authorisation', '<div class="env auth"><span class="env-h">Authorisation.</span> Write here.</div><h3>In scope</h3><ul><li>Item</li></ul><h3>Out of scope</h3><ul><li>Item</li></ul>'],
    environment:  ['Environment', W + labTable(['Host', 'Role', 'OS / version', 'Address'])],
    setup:        ['Setup &amp; materials', '<ul><li>Item</li></ul>' + W],
    methodology:  ['Methodology', LB.steps()],
    procedure:    ['Procedure', LB.steps()],
    recon:        ['Reconnaissance', W + LB.term()],
    walkthrough:  ['Walkthrough', W + LB.term()],
    findings:     ['Findings', () => LB.findings() + LB.finding(nextFinding())],
    rootcause:    ['Root cause', W + LB.code()],
    poc:          ['Proof of concept', '<div class="env warn"><span class="env-h">Handle with care.</span> Write here.</div>' + LB.term()],
    sample:       ['Sample', labTable(['Property', 'Value'], [['SHA-256', '<code class="hash">—</code>'], ['File type', '—'], ['Size', '—'], ['First seen', '—']])],
    static:       ['Static analysis', W + LB.code()],
    dynamic:      ['Dynamic analysis', W + LB.term()],
    evidence:     ['Evidence', W],
    analysis:     ['Analysis', W],
    indicators:   ['Indicators of compromise', labTable(['Type', 'Value', 'Context'])],
    attack:       ['ATT&amp;CK mapping', labTable(['Tactic', 'Technique', 'Evidence'])],
    detection:    ['Detection &amp; mitigation', W + LB.code('Detection rule')],
    data:         ['Data sources', labTable(['Source', 'Fields', 'Notes'])],
    rule:         ['The rule', LB.code('Rule')],
    testing:      ['Testing', LB.steps() + labTable(['Test', 'Expected', 'Result'])],
    capture:      ['Capture', W + labTable(['Parameter', 'Value'])],
    observations: ['Observations', labTable(['Trial', 'Measurement', 'Notes'])],
    remediation:  ['Remediation', W],
    timeline:     ['Timeline', LB.timeline()],
    disclosure:   ['Disclosure timeline', LB.timeline()],
    results:      ['Results', W],
    flag:         ['Flag', '<p><code class="hash">flag{…}</code></p>'],
    lessons:      ['Lessons learned', '<div class="env take"><span class="env-h">Key takeaway.</span> Write here.</div>' + W],
    conclusion:   ['Conclusion', W],
    references:   ['References', '<ol><li>Reference</li></ol>'],
  };
  const sectionHTML = (key) => {
    const [title, body] = SECTIONS[key];
    const id = 's-' + key + (doc && doc.getElementById('s-' + key) ? '-' + Math.random().toString(36).slice(2, 5) : '');
    return `<section class="section" id="${id}"><header><h2>${title}</h2></header>${typeof body === 'function' ? body() : body}</section>`;
  };
  // the kinds of report; security engineering first and most fully supported
  const LAB_KINDS = {
    'Penetration test':        [['Target', 'Environment', 'Tools', 'Authorisation', 'Severity'], 'summary scope environment methodology findings detection timeline lessons references'],
    'Web application security': [['Target', 'Stack', 'Tools', 'Authorisation', 'Severity'], 'summary scope environment methodology findings remediation lessons references'],
    'Vulnerability research':  [['Product / version', 'CVE', 'CWE', 'CVSS', 'Severity', 'Disclosure'], 'summary environment rootcause findings poc remediation disclosure references'],
    'Exploit development':     [['Target', 'Architecture', 'Mitigations', 'Tools'], 'summary environment rootcause poc analysis lessons references'],
    'Malware analysis':        [['SHA-256', 'File type', 'Family', 'Platform', 'Tools'], 'summary sample static dynamic indicators attack detection references'],
    'Reverse engineering':     [['Target', 'Architecture', 'Tools'], 'summary environment static dynamic analysis results references'],
    'Digital forensics':       [['Case', 'Systems', 'Data sources', 'Tools'], 'summary scope evidence timeline analysis indicators lessons references'],
    'Incident response':       [['Systems', 'Severity', 'Data sources', 'Tools'], 'summary scope timeline analysis indicators attack remediation lessons references'],
    'Detection engineering':   [['Data source', 'Platform', 'ATT&CK', 'Rule format'], 'summary hypothesis data rule testing lessons references'],
    'Network security':        [['Network', 'Tools', 'Authorisation'], 'summary scope environment capture analysis findings remediation references'],
    'Cloud security':          [['Provider', 'Services', 'Tools', 'Authorisation', 'Severity'], 'summary scope environment methodology findings remediation references'],
    'Cryptography':            [['Primitive', 'Tools'], 'summary objective analysis poc results references'],
    'Hardware & RF':           [['Hardware', 'Band / protocol', 'Software'], 'summary setup capture analysis results lessons references'],
    'CTF write-up':            [['Event', 'Category', 'Points', 'Tools'], 'summary recon walkthrough flag lessons references'],
    'Homelab & infrastructure': [['Hardware', 'Software', 'Network'], 'summary objective environment procedure results lessons references'],
    'General lab report':      [['Subject', 'Equipment', 'Duration'], 'objective hypothesis setup procedure observations analysis results conclusion references'],
  };
  const LAB_FIELDS = ['Severity', 'CVSS', 'CVSS vector', 'CVE', 'CWE', 'ATT&CK', 'Target', 'Environment', 'Platform', 'Architecture', 'Tools', 'Authorisation',
    'Disclosure', 'SHA-256', 'File type', 'Family', 'Data source', 'Rule format', 'Hardware', 'Software', 'Band / protocol', 'Language', 'Repository', 'Collaborators', 'Duration', 'Difficulty'];
  const LAB_STATUSES = ['Draft', 'In progress', 'Complete', 'Published', 'Disclosed', 'Archived'];
  const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
  const metaRow = (k, v) => `\n          <div><dt>${esc(k)}</dt><dd>${v}</dd></div>`;
  const sevHTML = (v) => (!v || v === '—' ? '—' : `<span class="sev sev-${v.toLowerCase()}">${esc(v)}</span>`);
  const statusHTML = (v) => `<span class="status">${esc(v)}</span>`;

  function entryHTML({ no, title, kind, date }) {
    const [fields, secs] = LAB_KINDS[kind] || LAB_KINDS['General lab report'];
    const meta = metaRow('Kind', esc(kind)) + metaRow('Date', `<time datetime="${date}">${date}</time>`) + metaRow('Status', statusHTML('Draft'))
      + fields.map(f => metaRow(f, '—')).join('');
    return `<!DOCTYPE html>
<html lang="en"><head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${esc(title)} · The Lab</title>
  <link rel="stylesheet" href="../css/notebook.css?v=6">
  <link rel="stylesheet" href="../css/lab.css?v=3">
</head>
<body data-side="general" data-lab="entry">

<div class="rug" role="presentation"></div>

<nav class="spine" aria-label="Sides of the notebook">
  <button class="menu-btn" id="menu-btn" type="button" aria-controls="g-index" aria-expanded="false" aria-label="Open the index"><span></span></button>
  <div class="spine-tabs" role="tablist">
    <a role="tab" href="../#general" aria-selected="true">Official</a>
    <span class="sep" aria-hidden="true"></span>
    <a role="tab" href="../#personal" aria-selected="false">Personal</a>
  </div>
  <span class="spine-end" aria-hidden="true"></span>
</nav>

<div class="side main" id="general">

  <nav class="index" id="g-index" aria-label="Index">
    <button class="index-close" type="button" aria-label="Close the index">×</button>
    <div class="index-head">
      <span class="label">The Lab</span>
    </div><div class="dash"></div>
    <div class="index-foot">
      <ul class="index-links">
        <li><a href="./">← All entries</a></li>
        <li><a href="../">Home</a></li>
      </ul>
    </div>
    <div class="index-foot">
      <span class="label">Contents</span>
      <ul class="index-links lab-contents" data-lab-contents=""></ul>
    </div>
  </nav>

  <div class="divider"></div>

  <main class="content" id="g-top">
    <div class="column lab-report">

      <header class="masthead">
        <span class="lab-no">Lab ${no}</span>
        <h1>${esc(title)}</h1>
        <p class="subtitle">One-line summary.</p>
      </header>

      <dl class="lab-meta">${meta}
      </dl>

${secs.split(' ').map(k => '      ' + sectionHTML(k)).join('\n\n')}

    </div>
  </main>

  <div class="divider"></div>

  <aside class="right" aria-label="Marginalia"></aside>
</div>

<div class="rug" role="presentation"></div>
<footer class="end"><a href="#" data-top="">RETURN TO TOP ↑</a></footer>

<script src="../js/notebook.js?v=6"></script>
<script src="../js/lab.js?v=1"></script>
</body></html>
`;
  }

  // blocks for the Add tab (shown on lab pages)
  const LAB_PALETTE = [
    ['Lab report: sections', Object.keys(SECTIONS).map(k => [SECTIONS[k][0].replace('&amp;', '&'), { labSection: k }])],
    ['Lab report: blocks', [
      ['Finding', () => LB.finding(nextFinding())],
      ['Findings summary table', LB.findings],
      ['Terminal session', LB.term],
      ['Code / config', () => LB.code()],
      ['Detection rule (Sigma, YARA…)', () => LB.code('Detection rule')],
      ['HTTP request + response', LB.http],
      ['Diff / patch', LB.diff],
      ['Hash value', LB.hash],
      ['Severity badge', () => '<p><span class="sev sev-high">High</span></p>'],
      ['ATT&CK technique tags', () => '<div class="tags"><a class="tag attack" href="https://attack.mitre.org/techniques/">T0000 · Technique</a></div>'],
      ['CVE tags', () => '<div class="tags"><a class="tag cve" href="https://nvd.nist.gov/vuln/detail/">CVE-0000-0000</a></div>'],
      ['CWE tags', () => '<div class="tags"><a class="tag cwe" href="https://cwe.mitre.org/data/definitions/">CWE-000</a></div>'],
      ['Tool tags', () => '<div class="tags"><span class="tag tool">Tool</span></div>'],
      ['Numbered steps', LB.steps],
      ['Timeline', LB.timeline],
      ['Hosts table', () => labTable(['Host', 'Role', 'OS / version', 'Address'])],
      ['Indicators table', () => labTable(['Type', 'Value', 'Context'])],
      ['ATT&CK mapping table', () => labTable(['Tactic', 'Technique', 'Evidence'])],
      ['Table (3 columns)', () => labTable(['Column', 'Column', 'Column'])],
      ['Evidence screenshot…', 'image'],
      ['Authorisation note', () => '<div class="env auth"><span class="env-h">Authorisation.</span> Write here.</div>'],
      ['Warning', () => '<div class="env warn"><span class="env-h">Warning.</span> Write here.</div>'],
      ['Key takeaway', () => '<div class="env take"><span class="env-h">Key takeaway.</span> Write here.</div>'],
      ['Hypothesis', () => '<div class="env hyp"><span class="env-h">Hypothesis.</span> Write here.</div>'],
    ]],
  ];
  function addLabSection(key) {
    const col = doc.querySelector('.lab-report') || defaultContainer();
    const cur = sel && sel.closest && sel.closest('.lab-report > .section');
    const el = cur ? insertHTML(sectionHTML(key), 'after', cur) : insertHTML(sectionHTML(key), 'last', col);
    if (el) toast('Added the section. Its contents link appears in the index on the site.');
  }
  const isLabPage = () => !!(doc && doc.querySelector('.lab-report, .lab-register'));
  function showLabUI() {
    $$('[data-lab-only]').forEach(e => (e.hidden = !isLabPage()));
    renderLabPanel();
  }

  // ---------- report details (Page tab) ----------
  const metaList = () => doc && doc.querySelector('.lab-report > dl.lab-meta, .lab-report dl.lab-meta:not(.compact)');
  function labInfo() {
    const info = { no: (doc.querySelector('.lab-no')?.textContent.match(/\d+/) || [''])[0], title: (doc.querySelector('.lab-report .masthead h1')?.textContent || '').trim() };
    metaList()?.querySelectorAll(':scope > div').forEach(d => {
      const k = (d.querySelector('dt')?.textContent || '').trim().toLowerCase();
      const dd = d.querySelector('dd');
      if (k && dd && !(k in info)) info[k] = (dd.textContent || '').trim();
    });
    return info;
  }
  function renderLabPanel() {
    const rep = doc && doc.querySelector('.lab-report');
    $('#lab-panel').hidden = !rep;
    if (!rep) return;
    if ($('#lab-panel').contains(document.activeElement)) return;
    $('#lab-no').value = labInfo().no;
    const host = $('#lab-fields'); host.innerHTML = '';
    const dl = metaList(); if (!dl) return;
    [...dl.querySelectorAll(':scope > div')].forEach(div => {
      const dt = div.querySelector('dt'), dd = div.querySelector('dd'); if (!dt || !dd) return;
      const key = dt.textContent.trim(), k = key.toLowerCase(), val = dd.textContent.trim();
      const row = document.createElement('div'); row.className = 'labfield';
      const name = document.createElement('input'); name.type = 'text'; name.value = key; name.title = 'Field name';
      let ctl;
      if (k === 'status' || k === 'severity') {
        ctl = document.createElement('select');
        const opts = k === 'status' ? LAB_STATUSES : ['—', 'Info', 'Low', 'Medium', 'High', 'Critical'];
        ctl.innerHTML = [...new Set([...opts, val || '—'])].map(o => `<option>${esc(o)}</option>`).join('');
        ctl.value = val || '—';
      } else {
        ctl = document.createElement('input');
        ctl.type = k === 'date' ? 'date' : 'text';
        if (k === 'kind') ctl.setAttribute('list', 'lab-kinds');
        ctl.value = val;
        const rich = [...dd.children].some(c => !c.matches('time, .sev, .status'));
        if (rich) { ctl.disabled = true; ctl.value = ''; ctl.placeholder = 'formatted: edit it on the page'; }
      }
      const del = document.createElement('button'); del.textContent = '×'; del.title = 'Remove this field';
      name.onchange = () => { if (name.value.trim()) { dt.textContent = name.value.trim(); record(); } };
      ctl.onchange = () => {
        const v = ctl.value.trim();
        if (k === 'status') dd.innerHTML = statusHTML(v);
        else if (k === 'severity') dd.innerHTML = sevHTML(v);
        else if (k === 'date') dd.innerHTML = v ? `<time datetime="${esc(v)}">${esc(v)}</time>` : '—';
        else dd.textContent = v || '—';
        record();
      };
      del.onclick = () => { div.remove(); record(); renderLabPanel(); };
      row.append(name, ctl, del); host.append(row);
    });
  }
  function initLabUI() {
    $('#lab-kinds').innerHTML = Object.keys(LAB_KINDS).map(k => `<option value="${esc(k)}">`).join('');
    $('#le-kind').innerHTML = `<optgroup label="Security engineering">${Object.keys(LAB_KINDS).filter(k => k !== 'General lab report').map(k => `<option>${esc(k)}</option>`).join('')}</optgroup><optgroup label="Other"><option>General lab report</option></optgroup>`;
    $('#le-date').value = today();
    $('#lab-add-field').innerHTML = '<option value="">+ Add a field…</option>' + LAB_FIELDS.map(f => `<option>${esc(f)}</option>`).join('') + '<option value="__own">Your own field…</option>';
    $('#lab-add-field').onchange = e => {
      let f = e.target.value; e.target.value = '';
      if (f === '__own') f = (prompt('Field name:') || '').trim();
      const dl = metaList(); if (!f || !dl) return;
      const v = f === 'Severity' ? sevHTML('—') : '—';
      dl.insertAdjacentHTML('beforeend', `<div><dt>${esc(f)}</dt><dd>${v}</dd></div>`);
      record(); renderLabPanel();
    };
    $('#lab-no').onchange = e => {
      const n = e.target.value.trim(); const el = doc.querySelector('.lab-no');
      if (el && n) { el.textContent = 'Lab ' + n; record(); }
    };
    $('#le-create').onclick = async () => {
      const title = $('#le-title').value.trim();
      if (!title) { toast('Give the entry a title first.', true); $('#le-title').focus(); return; }
      const kind = $('#le-kind').value, date = $('#le-date').value || today();
      let max = 0;
      (await api('GET', '/__api/pages')).forEach(p => { const m = p.match(/^lab\/(\d+)-/); if (m) max = Math.max(max, +m[1]); });
      const no = String(max + 1).padStart(3, '0');
      const slug = title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 48) || 'entry';
      const name = `lab/${no}-${slug}.html`;
      await createPage(name, await keepNewestAssets(entryHTML({ no, title, kind, date }), name));
      if (page === name) { await syncRegister(); $('#le-title').value = ''; toast(`Created Lab ${no}. It is listed in The Lab.`); }
    };
    $$('[data-sev]').forEach(b => b.onclick = () => {
      const fnd = sel && sel.closest('.finding');
      const v = b.dataset.sev, c = v.toLowerCase();
      const badge = fnd ? fnd.querySelector(':scope > header .sev') : sel && sel.closest('.sev');
      if (fnd) { SEV_NAMES.forEach(s => fnd.classList.remove(s.toLowerCase())); fnd.classList.add(c); }
      if (badge) { badge.className = 'sev sev-' + c; badge.textContent = v; }
      if (fnd || badge) { record(); renderInspector(); }
    });
  }
  function renderSevBox() {
    const t = sel && (sel.closest('.finding') || sel.closest('.sev'));
    $('#sev-box').hidden = !t;
    if (!t) return;
    const cur = t.classList.contains('finding') ? SEV_NAMES.find(s => t.classList.contains(s.toLowerCase())) : t.textContent.trim();
    $$('[data-sev]').forEach(b => b.classList.toggle('on', b.dataset.sev === cur));
  }

  // ---------- keeping The Lab's register in step with each entry ----------
  function labBeforeSave() {
    if (!doc || !doc.querySelector('.lab-report')) return;
    const t = doc.querySelector('title'), h = labInfo().title;
    if (t && h && (!t.textContent.trim() || / · The Lab$/.test(t.textContent))) t.textContent = h + ' · The Lab';
  }
  async function syncRegister() {
    if (!doc || !doc.querySelector('.lab-report') || !/^lab\/[^/]+\.html$/.test(page) || page === 'lab/index.html') return;
    const file = page.slice(4), info = labInfo();
    const { exists, text } = await api('GET', '/__api/file?path=lab/index.html');
    if (!exists) return;
    const m = text.match(/(<tbody class="lab-rows">)([\s\S]*?)<\/tbody>/);
    if (!m) return;
    const tb = document.createElement('table'); tb.innerHTML = '<tbody>' + m[2] + '</tbody>';
    const rows = new Map([...tb.querySelectorAll('tr[data-entry]')].map(r => [r.getAttribute('data-entry'), r.outerHTML]));
    rows.set(file, `<tr data-entry="${esc(file)}" data-no="${esc(info.no)}"><td><a href="${esc(file)}">${esc(info.title || file)}</a></td><td class="kind">${esc(info.kind || '')}</td><td class="date">${esc(info.date || '')}</td></tr>`);
    const num = h => +((h.match(/data-no="(\d+)"/) || [0, 0])[1]);
    const body = [...rows.values()].sort((a, b) => num(b) - num(a));
    const out = text.replace(m[0], m[1] + '\n' + body.map(r => '            ' + r).join('\n') + '\n          </tbody>');
    if (out !== text) await writeFile('lab/index.html', out);
  }

  // ======================================================================
  // icon links: small SVG logos that are links (GitHub, LinkedIn, email…)
  // ======================================================================
  const F = (d, rule) => `<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" focusable="false"><path${rule ? ' fill-rule="evenodd"' : ''} d="${d}"/></svg>`;
  const L = (inner) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${inner}</svg>`;
  const ICONS = {
    github:    { name: 'GitHub', url: 'https://github.com/', svg: F('M12 .297c-6.63 0-12 5.373-12 12 0 5.303 3.438 9.8 8.205 11.385.6.113.82-.258.82-.577 0-.285-.01-1.04-.015-2.04-3.338.724-4.042-1.61-4.042-1.61C4.422 18.07 3.633 17.7 3.633 17.7c-1.087-.744.084-.729.084-.729 1.205.084 1.838 1.236 1.838 1.236 1.07 1.835 2.809 1.305 3.495.998.108-.776.417-1.305.76-1.605-2.665-.3-5.466-1.332-5.466-5.93 0-1.31.465-2.38 1.235-3.22-.135-.303-.54-1.523.105-3.176 0 0 1.005-.322 3.3 1.23.96-.267 1.98-.399 3-.405 1.02.006 2.04.138 3 .405 2.28-1.552 3.285-1.23 3.285-1.23.645 1.653.24 2.873.12 3.176.765.84 1.23 1.91 1.23 3.22 0 4.61-2.805 5.625-5.475 5.92.42.36.81 1.096.81 2.22 0 1.606-.015 2.896-.015 3.286 0 .315.21.69.825.57C20.565 22.092 24 17.592 24 12.297c0-6.627-5.373-12-12-12') },
    linkedin:  { name: 'LinkedIn', url: 'https://www.linkedin.com/in/', svg: F('M20.447 20.452h-3.554v-5.569c0-1.328-.027-3.037-1.852-3.037-1.853 0-2.136 1.445-2.136 2.939v5.667H9.351V9h3.414v1.561h.046c.477-.9 1.637-1.85 3.37-1.85 3.601 0 4.267 2.37 4.267 5.455v6.286zM5.337 7.433a2.062 2.062 0 1 1 0-4.125 2.062 2.062 0 0 1 0 4.125zm1.782 13.019H3.555V9h3.564v11.452zM22.225 0H1.771C.792 0 0 .774 0 1.729v20.542C0 23.227.792 24 1.771 24h20.451C23.2 24 24 23.227 24 22.271V1.729C24 .774 23.2 0 22.222 0h.003z') },
    x:         { name: 'X', url: 'https://x.com/', svg: F('M18.901 1.153h3.68l-8.04 9.19L24 22.846h-7.406l-5.8-7.584-6.638 7.584H.474l8.6-9.83L0 1.154h7.594l5.243 6.932zM17.61 20.644h2.039L6.486 3.24H4.298z') },
    youtube:   { name: 'YouTube', url: 'https://www.youtube.com/@', svg: F('M23.5 6.2a3 3 0 0 0-2.1-2.1C19.5 3.6 12 3.6 12 3.6s-7.5 0-9.4.5A3 3 0 0 0 .5 6.2 31 31 0 0 0 0 12a31 31 0 0 0 .5 5.8 3 3 0 0 0 2.1 2.1c1.9.5 9.4.5 9.4.5s7.5 0 9.4-.5a3 3 0 0 0 2.1-2.1A31 31 0 0 0 24 12a31 31 0 0 0-.5-5.8zM9.6 15.6V8.4l6.3 3.6z', true) },
    instagram: { name: 'Instagram', url: 'https://www.instagram.com/', svg: L('<rect x="3" y="3" width="18" height="18" rx="5"/><circle cx="12" cy="12" r="4"/><circle cx="17.3" cy="6.7" r="1.1" fill="currentColor" stroke="none"/>') },
    email:     { name: 'Email', url: 'mailto:', svg: L('<rect x="3" y="5" width="18" height="14" rx="1.5"/><path d="m3.6 6 8.4 7 8.4-7"/>') },
    website:   { name: 'Website', url: 'https://', svg: L('<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c2.5 2.6 3.8 5.6 3.8 9s-1.3 6.4-3.8 9c-2.5-2.6-3.8-5.6-3.8-9S9.5 5.6 12 3z"/>') },
    cv:        { name: 'CV', url: '#', svg: L('<path d="M6 3h8l4 4v14H6z"/><path d="M14 3v4h4M9 12h6M9 16h6"/>') },
    rss:       { name: 'RSS feed', url: '#', svg: L('<circle cx="6" cy="18" r="1.7" fill="currentColor" stroke="none"/><path d="M4.5 11a8.5 8.5 0 0 1 8.5 8.5M4.5 4.5a15 15 0 0 1 15 15"/>') },
    link:      { name: 'Link', url: 'https://', svg: L('<path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1"/><path d="M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1"/>') },
  };
  const iconLinkOf = (el) => (el && el.closest ? el.closest('a.icon-link') : null);
  const iconHTML = (key) => {
    const ic = ICONS[key];
    const ext = /^https?:/.test(ic.url);
    return `<a class="icon-link" href="${ic.url}" aria-label="${ic.name}" title="${ic.name}"${ext ? ' target="_blank" rel="noopener"' : ''}>${ic.svg}</a>`;
  };
  function addIcon(key) {
    const row = sel && sel.closest && sel.closest('.icon-links');
    let a;
    if (row) {
      const cur = iconLinkOf(sel);
      a = insertHTML(iconHTML(key), cur ? 'after' : 'last', cur || row);
    } else {
      const wrap = insertHTML(`<div class="icon-links">${iconHTML(key)}</div>`, $('#insert-where').value, null, false);
      a = wrap && wrap.querySelector('a.icon-link');
      record();
    }
    if (!a) return;
    select(a); openTab('element');
    const h = $('#icon-href'); h.focus(); h.setSelectionRange(h.value.length, h.value.length);
    toast('Type the link address. Add more icons and they line up in the same row.');
  }
  // a pasted or chosen SVG, made safe: no scripts, event handlers or outside references
  function cleanSVG(text) {
    const d = new DOMParser().parseFromString(String(text || '').trim(), 'image/svg+xml');
    const svg = d.documentElement;
    if (!svg || svg.nodeName.toLowerCase() !== 'svg' || d.querySelector('parsererror')) return null;
    svg.querySelectorAll('script, foreignObject, iframe, use[href^="http"], image').forEach(n => n.remove());
    for (const n of [svg, ...svg.querySelectorAll('*')]) {
      for (const at of [...n.attributes]) {
        if (/^on/i.test(at.name) || (/href$/i.test(at.name) && !/^#/.test(at.value))) n.removeAttribute(at.name);
      }
    }
    if (!svg.getAttribute('viewBox')) {
      const w = parseFloat(svg.getAttribute('width')), h = parseFloat(svg.getAttribute('height'));
      if (w && h) svg.setAttribute('viewBox', `0 0 ${w} ${h}`);
    }
    ['width', 'height', 'class', 'id', 'style'].forEach(a => svg.removeAttribute(a));
    if (!svg.getAttribute('fill') && !svg.querySelector('[fill]')) svg.setAttribute('fill', 'currentColor');
    svg.setAttribute('aria-hidden', 'true'); svg.setAttribute('focusable', 'false');
    return new XMLSerializer().serializeToString(svg).replace(/ xmlns="http:\/\/www\.w3\.org\/2000\/svg"/, '');
  }
  function setIconSVG(a, markup) {
    const old = a.querySelector('svg');
    const tpl = doc.createElement('template'); tpl.innerHTML = markup;
    const svg = tpl.content.querySelector('svg'); if (!svg) return;
    if (old) old.replaceWith(svg); else a.prepend(svg);
    record(); select(a);
  }
  function normaliseHref(v) {
    v = v.trim();
    if (/^[^\s@/:]+@[^\s@/]+\.[^\s@/]+$/.test(v)) return 'mailto:' + v;
    if (/^(www\.)?[a-z0-9-]+(\.[a-z0-9-]+)+(\/\S*)?$/i.test(v)) return 'https://' + v;
    return v;
  }
  function renderIconBox() {
    const a = sel && iconLinkOf(sel);
    $('#icon-box').hidden = !a;
    if (!a) return;
    $('#icon-href').value = a.getAttribute('href') || '';
    $('#icon-label').value = a.getAttribute('aria-label') || '';
    $('#icon-newtab').checked = a.getAttribute('target') === '_blank';
    const size = a.style.getPropertyValue('--size') || '';
    $$('[data-icon-size]').forEach(b => b.classList.toggle('on', b.dataset.iconSize === size));
  }
  function buildIconUI() {
    const pick = $('#icon-pick');
    for (const [key, ic] of Object.entries(ICONS)) {
      const b = document.createElement('button'); b.type = 'button'; b.className = 'iconbtn'; b.title = ic.name;
      b.innerHTML = ic.svg; b.onclick = () => {
        const a = sel && iconLinkOf(sel); if (!a) return;
        const wasDefault = Object.values(ICONS).some(o => o.name === a.getAttribute('aria-label'));
        if (wasDefault || !a.getAttribute('aria-label')) { a.setAttribute('aria-label', ic.name); a.setAttribute('title', ic.name); }
        setIconSVG(a, ic.svg);
      };
      pick.append(b);
    }
    const commit = () => {
      const a = sel && iconLinkOf(sel); if (!a) return;
      const href = normaliseHref($('#icon-href').value);
      $('#icon-href').value = href;
      a.setAttribute('href', href || '#');
      if (/^https?:/.test(href) && !a.hasAttribute('target')) { a.setAttribute('target', '_blank'); a.setAttribute('rel', 'noopener'); }
      record(); renderIconBox();
    };
    $('#icon-href').onchange = commit;
    $('#icon-href').onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); e.target.blur(); } };
    $('#icon-label').onchange = () => {
      const a = sel && iconLinkOf(sel); if (!a) return;
      const v = $('#icon-label').value.trim();
      if (v) { a.setAttribute('aria-label', v); a.setAttribute('title', v); } else { a.removeAttribute('aria-label'); a.removeAttribute('title'); }
      record();
    };
    $('#icon-newtab').onchange = e => {
      const a = sel && iconLinkOf(sel); if (!a) return;
      if (e.target.checked) { a.setAttribute('target', '_blank'); a.setAttribute('rel', 'noopener'); } else { a.removeAttribute('target'); a.removeAttribute('rel'); }
      record();
    };
    $$('[data-icon-size]').forEach(b => b.onclick = () => {
      const a = sel && iconLinkOf(sel); if (!a) return;
      // one size for the whole row keeps icons lined up
      const row = a.closest('.icon-links');
      const targets = row ? [...row.querySelectorAll('a.icon-link')] : [a];
      targets.forEach(t => { if (b.dataset.iconSize) t.style.setProperty('--size', b.dataset.iconSize); else t.style.removeProperty('--size'); if (!t.getAttribute('style')) t.removeAttribute('style'); });
      record(); renderIconBox();
    });
    $('#icon-own').onclick = () => {
      const a = sel && iconLinkOf(sel); if (!a) return;
      const m = cleanSVG($('#icon-svg').value);
      if (!m) { toast('That is not valid SVG code. Paste everything from <svg to </svg>.', true); return; }
      setIconSVG(a, m); $('#icon-svg').value = ''; toast('Icon replaced.');
    };
    $('#icon-file').onchange = async e => {
      const f = e.target.files[0]; e.target.value = '';
      const a = sel && iconLinkOf(sel); if (!f || !a) return;
      const m = cleanSVG(await f.text());
      if (!m) { toast(f.name + ' is not a usable SVG.', true); return; }
      setIconSVG(a, m); toast('Icon replaced with ' + f.name + '.');
    };
  }

  const PALETTE = [
    ...LAB_PALETTE,
    ['Text', [
      ['Heading', () => '<h2>Heading</h2>', true],
      ['Subheading', () => '<h3>Subheading</h3>', true],
      ['Paragraph', () => '<p>Write here.</p>', true],
      ['Paragraph with drop capital', () => '<p class="dropcap">Write here.</p>', true],
      ['Lead paragraph', () => '<p class="lede">Write here.</p>', true],
      ['Small label', () => '<div class="label">Label</div>', true],
      ['Quotation', () => '<blockquote style="margin:24px 0;padding:2px 0 2px 20px;border-left:3px solid var(--accent);font-size:20px;font-weight:300;color:var(--ink-2)"><p>Quotation.</p></blockquote>'],
      ['Bulleted list', () => '<ul><li>Item</li><li>Item</li></ul>'],
      ['Numbered list', () => '<ol><li>Item</li><li>Item</li></ol>'],
      ['Link', () => '<p><a href="#">Link text</a></p>'],
      ['Code', () => '<pre style="background:var(--wash);border:1px solid var(--hair);padding:14px 16px;overflow:auto;font-size:14px"><code>code</code></pre>'],
      ['Title block', () => '<header class="masthead"><h1>Title</h1><p class="subtitle">Subtitle</p></header>'],
    ]],
    ['Layout', [
      ['Section with heading', () => `<section class="section" id="${uid('section')}"><header><h2>New section</h2></header><p>Write here.</p></section>`],
      ['Two columns', () => '<div style="display:grid;grid-template-columns:1fr 1fr;gap:28px;margin:20px 0"><div><p>Left column.</p></div><div><p>Right column.</p></div></div>'],
      ['Three columns', () => '<div style="display:grid;grid-template-columns:repeat(3,1fr);gap:24px;margin:20px 0"><div><p>One.</p></div><div><p>Two.</p></div><div><p>Three.</p></div></div>'],
      ['Boxed panel', () => '<div style="border:1px solid var(--rule);padding:18px 22px;margin:22px 0"><p>Panel text.</p></div>'],
      ['Line', () => '<div class="dash" style="margin:26px 0"></div>'],
      ['Rug band', () => '<div class="rug" role="presentation" style="margin:26px 0"></div>'],
      ['Empty space', () => '<div style="height:48px"></div>'],
    ]],
    ['Teaching (General)', [
      ['Definition', () => '<div class="env def"><span class="env-h">Definition <span class="t">(Name)</span>.</span> Text.</div>'],
      ['Proposition + proof', () => '<div class="env thm"><span class="env-h">Proposition.</span> Statement.<p style="margin-top:8px"><i>Proof.</i> Argument. <span class="qed">∎</span></p></div>'],
      ['Example', () => '<div class="env ex"><span class="env-h">Example.</span> Text.</div>'],
      ['Remark', () => '<div class="env rem"><span class="env-h">Remark.</span> Text.</div>'],
      ['Exercise + solution', () => '<div class="env exr"><span class="env-h">Exercise.</span> Question?<details class="sol"><summary>Show solution</summary><p>Solution.</p></details></div>'],
      ['In practice', () => '<div class="env"><span class="env-h">In practice.</span> Text.</div>'],
      ['Contents: chapter', () => `<li id="${uid('ch')}"><div class="ch"><span class="rn">I</span><span class="ct">Chapter title</span></div><p class="abs">One-sentence abstract.</p><div class="meta"><span class="chip">Assumes: —</span></div><ol class="secs"><li><span class="n">1.1</span>Section</li></ol></li>`],
      ['Contents list', () => '<ol class="toc"></ol>'],
      ['Reading path', () => '<div class="path"><span class="label">Path</span><h4>Path title</h4><div class="for">Who it is for.</div><ol><li>Step<span>§ 1.1</span></li><li>Step<span>§ 1.2</span></li></ol></div>'],
      ['Project', () => '<article class="proj"><div class="tag"><b>No. 1</b>Subject</div><div><h4>Project title</h4><p>What it is.</p><dl><dt>Method</dt><dd>How it works.</dd><dt>Teaches</dt><dd>The idea it demonstrates.</dd></dl></div></article>'],
      ['Index entry (left column)', () => '<div class="index-entry"><button class="index-item" aria-expanded="false"><span class="num">I</span>Subject<span class="caret">▸</span></button><div class="sub"><a href="#"><span class="n">1.1</span>Section</a></div></div>'],
    ]],
    ['Works (Personal)', [
      ['Work in a list', () => '<li><i>Title</i><span>year</span></li>'],
      ['Form tile', () => '<div class="form"><h3>Form</h3><ol><li><i>Title</i><span>year</span></li></ol></div>'],
      ['Poem', () => '<div class="verse"><div class="ttl">Title</div><div class="by">AUTHOR</div><ol><li>First line</li><li>Second line</li><li class="stanza">New stanza</li></ol></div>'],
      ['Commentary notes', () => '<ol class="glosses"><li><b>1 · l. 1</b><span>Note.</span></li></ol>'],
      ['Gallery grid', () => '<div class="gallery"></div>'],
      ['Sculptures grid', () => '<div class="sculptures"></div>'],
    ]],
    ['Icon links (logo buttons)', Object.keys(ICONS).map(k => [ICONS[k].name + (k === 'link' ? ' (any site)' : ''), { icon: k }])],
    ['Media', [
      ['Image…', 'image'],
      ['3D model (.stl)…', 'image'],
      ['Video (YouTube or file URL)', 'video'],
      ['Custom HTML', () => '<div>Custom HTML</div>', 'html'],
    ]],
  ];
  function buildPalette() {
    buildIconUI();
    initLabUI();
    const host = $('#palette');
    for (const [group, items] of PALETTE) {
      const h = document.createElement('h4'); h.textContent = group; host.append(h);
      const box = document.createElement('div'); box.className = 'blocks'; host.append(box);
      if (group.startsWith('Lab report')) { h.setAttribute('data-lab-only', ''); box.setAttribute('data-lab-only', ''); }
      for (const [name, make, after] of items) {
        const b = document.createElement('button'); box.append(b);
        if (make && make.icon) { b.className = 'withicon'; b.innerHTML = ICONS[make.icon].svg; b.append(' ' + name); } else b.textContent = name;
        b.onclick = () => {
          if (!doc) return;
          if (make && make.icon) { addIcon(make.icon); return; }
          if (make && make.labSection) { addLabSection(make.labSection); return; }
          if (make === 'image') { replacing = false; openTab('images'); toast('Upload or pick an image or 3D model to insert it.'); return; }
          if (make === 'video') {
            const url = prompt('Video address (YouTube link or a video file URL):'); if (!url) return;
            const yt = url.match(/(?:youtu\.be\/|v=|embed\/|shorts\/)([\w-]{11})/);
            insertHTML(yt
              ? `<div style="aspect-ratio:16/9;margin:22px 0"><iframe src="https://www.youtube-nocookie.com/embed/${yt[1]}" style="width:100%;height:100%;border:0" allowfullscreen title="Video"></iframe></div>`
              : `<video src="${esc(url)}" controls style="width:100%;margin:22px 0"></video>`, $('#insert-where').value);
            return;
          }
          const el = insertHTML(make(), $('#insert-where').value);
          if (after === true && el) startEdit(el);
          if (after === 'html' && el) { openTab('element'); const d = $('#inner-html').closest('details'); d.open = true; $('#inner-html').focus(); $('#inner-html').select(); }
        };
      }
    }
  }

  // ======================================================================
  // images
  // ======================================================================
  async function upload(files) {
    const out = [];
    for (const f of files) {
      if (!f.type.startsWith('image/') && !isModel(f.name)) { toast(f.name + ' is not an image or .stl model', true); continue; }
      if (f.size > 95 * 1024 * 1024) { toast(f.name + ' is over 95 MB, too big for GitHub', true); continue; }
      try {
        if (isModel(f.name)) toast('Uploading ' + f.name + '…');
        const r = await api('POST', '/__api/upload?name=' + encodeURIComponent(f.name), f, f.type || 'application/octet-stream');
        out.push(r.path);
      } catch (e) { toast('Upload failed: ' + e.message, true); }
    }
    if (out.length) { toast(`Uploaded ${out.length} file${out.length > 1 ? 's' : ''}`); refreshLibrary(); }
    return out;
  }

  const isModel = name => /\.stl$/i.test(name);
  const titleFrom = path => path.split('/').pop().replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ').replace(/\b\w/g, c => c.toUpperCase());

  function ensureViewerScript() {
    if (!doc || doc.querySelector('script[src*="stl-viewer.js"]:not([data-admin])')) return;
    const s = doc.createElement('script');
    s.setAttribute('src', rel('js/stl-viewer.js'));
    s.setAttribute('data-admin-type', 'module');
    s.setAttribute('type', 'text/x-admin-disabled');
    doc.body.append(s);
    setDirty(true);
  }

  function mediaHTML(path) {
    if (!isModel(path)) return imageHTML(path);
    ensureViewerScript();
    const cap = $('#img-caption').checked ? `<figcaption>${esc(titleFrom(path))}</figcaption>` : '';
    return `<figure class="model"><stl-viewer src="${esc(rel(path))}"></stl-viewer>${cap}</figure>`;
  }

  function modelTarget() {
    if (!sel) return null;
    if (sel.tagName === 'STL-VIEWER') return sel;
    const v = sel.querySelectorAll('stl-viewer');
    return v.length === 1 ? v[0] : null;
  }

  function imageHTML(path) {
    const src = esc(rel(path));
    const style = $('#img-style').value;
    const cap = $('#img-caption').checked ? '<figcaption>Caption</figcaption>' : '';
    const img = `<img src="${src}" alt="">`;
    switch (style) {
      case 'plain': return `<img src="${src}" alt="" style="display:block;max-width:100%;height:auto;margin:20px 0">`;
      case 'hero': case 'headpiece': case 'tailpiece': return `<figure class="${style}">${img}${cap}</figure>`;
      case 'float-left': return `<figure class="plate" style="float:left;width:40%;margin:4px 24px 12px 0">${img}${cap}</figure>`;
      case 'float-right': return `<figure class="plate" style="float:right;width:40%;margin:4px 0 12px 24px">${img}${cap}</figure>`;
      default: return `<figure class="plate" style="margin:22px 0">${img}${cap}</figure>`;
    }
  }

  async function refreshLibrary() {
    const items = await api('GET', '/__api/uploads');
    const lib = $('#library'); lib.innerHTML = '';
    if (!items.length) { lib.innerHTML = '<p class="hint">No images or models yet.</p>'; return; }
    for (const it of items) {
      const d = document.createElement('div'); d.className = 'thumb';
      const mb = (it.size / 1048576).toFixed(1) + ' MB';
      const face = it.kind === 'model'
        ? `<div class="model-tile" title="3D model, ${mb}"><b>3D</b><small>STL · ${mb}</small></div>`
        : `<img src="/${esc(it.path)}" alt="" loading="lazy">`;
      d.innerHTML = `${face}<div class="meta"><span title="${esc(it.name)}">${esc(it.name)}</span><button class="del" title="Delete file">✕</button></div>`;
      d.firstElementChild.onclick = () => useImage(it.path);
      d.querySelector('.del').onclick = async () => {
        const used = doc && doc.documentElement.innerHTML.includes(it.name);
        if (!confirm(`Delete ${it.name}?${used ? '\n\nIt is used on this page, which would show a broken image.' : ''}\n\nA copy is kept in _admin/backups.`)) return;
        await api('POST', '/__api/delete-upload?name=' + encodeURIComponent(it.name));
        refreshLibrary();
      };
      lib.append(d);
    }
  }

  function useImage(path) {
    if (!doc) return;
    if (isModel(path)) {
      const mt = modelTarget();
      if (replacing && mt) {
        const fresh = mt.cloneNode(false);
        fresh.setAttribute('src', rel(path));
        mt.replaceWith(fresh);
        replacing = false; record(); select(fresh); toast('Model replaced.');
        return;
      }
      replacing = false;
      insertHTML(mediaHTML(path), $('#insert-where').value);
      return;
    }
    const target = imgTarget();
    if (replacing && target) {
      target.setAttribute('src', rel(path));
      target.removeAttribute('width'); target.removeAttribute('height'); target.removeAttribute('srcset');
      const framed = target.closest('.pillar');
      if (framed) paintFraming(target, { x: 50, y: 50, z: 1 });   // the old framing was for the old picture
      replacing = false; record(); select(target);
      if (framed) openTab('element');
      toast(framed ? 'Image replaced. Frame it under Framing.' : 'Image replaced.');
      return;
    }
    replacing = false;
    insertHTML(mediaHTML(path), $('#insert-where').value);
  }

  const drop = $('#drop');
  $('#pick-files').onclick = () => $('#file-input').click();
  $('#file-input').onchange = async e => { const p = await upload(e.target.files); e.target.value = ''; if (p.length === 1 && doc) useImage(p[0]); };
  $('#model-replace').onclick = () => { replacing = true; openTab('images'); toast('Pick or upload an .stl model to swap it in.'); };
  const modelAttr = (name, value, fallback) => {
    const v = modelTarget(); if (!v) return;
    const fresh = v.cloneNode(false);
    value === fallback ? fresh.removeAttribute(name) : fresh.setAttribute(name, value);
    v.replaceWith(fresh);   // rebuilds the preview with the new setting
    record(); select(sel === v ? fresh : sel);
  };
  // colour and lighting update the preview live, without re-loading the model
  const setLive = (name, value, fallback) => {
    const v = modelTarget(); if (!v) return;
    String(value) === String(fallback) ? v.removeAttribute(name) : v.setAttribute(name, value);
  };
  $('#model-color').oninput = e => setLive('color', e.target.value, '#e9e5dc');
  $('#model-color').onchange = () => record();
  const LIGHT_PRESETS = {
    Daylight:      { 'light-color': '#ffefd8', 'light-intensity': 2.7, 'light-direction': 295, 'light-height': 41, ambient: 0.7,  shadow: 0.26 },
    'Golden hour': { 'light-color': '#ffb46e', 'light-intensity': 2.6, 'light-direction': 270, 'light-height': 12, ambient: 0.45, shadow: 0.34 },
    Overcast:      { 'light-color': '#eef2f7', 'light-intensity': 0.9, 'light-direction': 300, 'light-height': 70, ambient: 1.45, shadow: 0.1 },
    Studio:        { 'light-color': '#ffffff', 'light-intensity': 3.4, 'light-direction': 315, 'light-height': 35, ambient: 0.25, shadow: 0.38 },
    Moonlight:     { 'light-color': '#a9bcff', 'light-intensity': 1.1, 'light-direction': 240, 'light-height': 30, ambient: 0.22, shadow: 0.3 },
  };
  const lightInputs = $$('[data-light]');
  const showLight = v => lightInputs.forEach(inp => {
    inp.value = v?.getAttribute(inp.dataset.light) ?? inp.dataset.def;
    inp.nextElementSibling.textContent = inp.type === 'color' ? '' : inp.value;
  });
  lightInputs.forEach(inp => {
    inp.oninput = () => { setLive(inp.dataset.light, inp.value, inp.dataset.def); showLight(modelTarget()); };
    inp.onchange = () => record();
  });
  $('#light-preset').onchange = e => {
    const p = LIGHT_PRESETS[e.target.value]; e.target.value = '';
    if (!p || !modelTarget()) return;
    lightInputs.forEach(inp => setLive(inp.dataset.light, p[inp.dataset.light], inp.dataset.def));
    showLight(modelTarget()); record();
  };
  $('#light-reset').onclick = () => {
    const v = modelTarget(); if (!v) return;
    lightInputs.forEach(inp => v.removeAttribute(inp.dataset.light));
    showLight(v); record();
  };
  $('#model-up').onchange = e => modelAttr('up', e.target.value, 'z');
  $('#model-spin').onchange = e => modelAttr('spin', e.target.checked ? 'on' : 'off', 'on');
  drop.addEventListener('dragover', e => { e.preventDefault(); drop.classList.add('over'); });
  drop.addEventListener('dragleave', () => drop.classList.remove('over'));
  drop.addEventListener('drop', async e => { e.preventDefault(); drop.classList.remove('over'); await upload(e.dataTransfer.files); });

  // ======================================================================
  // theme (written to css/theme.css)
  // ======================================================================
  const VARS = [
    ['paper', 'Page background'], ['sheet', 'Panel background'], ['ink', 'Text'], ['ink-2', 'Secondary text'],
    ['ink-3', 'Muted text'], ['rule', 'Lines & rules'], ['hair', 'Hairlines'], ['accent', 'Accent'],
    ['tile', 'Accent 2'], ['gilt', 'Accent 3'], ['wash', 'Tinted boxes'], ['bar', 'Top bar'], ['bar-ink', 'Top bar text'],
  ];
  const blankTheme = () => ({ general: {}, personal: {}, gfont: '', serif: '', size: '', measure: '', index: '', margin: '', extra: '' });
  let theme = blankTheme();
  let themeSide = 'general';

  async function loadTheme() {
    theme = blankTheme();
    try {
      const { exists, text } = await api('GET', '/__api/file?path=css/theme.css');
      const m = exists && text.match(/admin-theme:\s*(\{[\s\S]*?\})\s*\*\//);
      if (m) theme = Object.assign(blankTheme(), JSON.parse(m[1]));
    } catch { /* no theme yet */ }
    updateThemePreview(); renderTheme();
  }

  function themeCSS() {
    const t = theme, out = [];
    const json = JSON.stringify(t).replace(/\*\//g, '*\\/');
    out.push(`/* Generated by the site editor (_admin). Change it there.\n   admin-theme: ${json} */`);
    if (t.gfont.trim()) out.push(`@import url('https://fonts.googleapis.com/css2?family=${encodeURIComponent(t.gfont.trim()).replace(/%20/g, '+')}&display=swap');`);
    const root = Object.entries(t.general).map(([k, v]) => `  --${k}: ${v};`);
    if (t.serif.trim()) root.push(`  --serif: ${t.serif.trim()};`);
    if (t.measure.trim()) root.push(`  --measure: ${t.measure.trim()};`);
    if (t.index.trim()) root.push(`  --index-w: ${t.index.trim()};`);
    if (t.margin.trim()) root.push(`  --margin-w: ${t.margin.trim()};`);
    if (root.length) out.push(`:root {\n${root.join('\n')}\n}`);
    if (t.serif.trim()) out.push(`* { font-family: var(--serif); }`);
    if (t.size.trim()) out.push(`body { font-size: ${t.size.trim()}; }`);
    const per = Object.entries(t.personal).map(([k, v]) => `  --${k}: ${v};`);
    if (per.length) out.push(`body[data-side="personal"] {\n${per.join('\n')}\n}`);
    if (t.extra.trim()) out.push(t.extra.trim());
    return out.join('\n\n') + '\n';
  }

  function updateThemePreview() {
    if (!doc) return;
    const st = doc.getElementById('admin-theme-preview');
    if (st) { st.textContent = themeCSS(); doc.head.append(st); }
    previewFont();
  }

  function computedVar(side, name) {
    const prev = doc.body.getAttribute('data-side');
    doc.body.setAttribute('data-side', side);
    const v = doc.defaultView.getComputedStyle(doc.body).getPropertyValue('--' + name).trim();
    if (prev === null) doc.body.removeAttribute('data-side'); else doc.body.setAttribute('data-side', prev);
    return v;
  }

  function renderTheme() {
    if (!doc) return;
    const host = $('#theme-colors'); host.innerHTML = '';
    for (const [name, title] of VARS) {
      const cur = theme[themeSide][name] || computedVar(themeSide, name);
      const row = document.createElement('div'); row.className = 'color-row';
      row.innerHTML = `<span>${esc(title)}</span><input type="color"><input type="text" spellcheck="false">`;
      const [c, t] = row.querySelectorAll('input');
      c.value = rgbToHex(cur); t.value = cur;
      const apply = v => { if (v.trim()) theme[themeSide][name] = v.trim(); else delete theme[themeSide][name]; themeChanged(); };
      c.oninput = () => { t.value = c.value; apply(c.value); };
      t.onchange = () => { c.value = rgbToHex(t.value); apply(t.value); };
      host.append(row);
    }
    $('#th-gfont').value = theme.gfont;
    $('#th-serif').value = theme.serif; $('#th-serif').placeholder = computedVar(originalSide ?? 'general', 'serif');
    $('#th-size').value = theme.size;
    $('#th-measure').value = theme.measure; $('#th-measure').placeholder = computedVar('general', 'measure');
    $('#th-index').value = theme.index; $('#th-index').placeholder = computedVar('general', 'index-w');
    $('#th-margin').value = theme.margin; $('#th-margin').placeholder = computedVar('general', 'margin-w');
    $('#th-extra').value = theme.extra;
  }

  function themeChanged() { themeDirty = true; ensureThemeLink(); updateThemePreview(); setDirty(dirty); }

  function ensureThemeLink() {
    if (!doc || doc.querySelector('link[href*="theme.css"]')) return;
    const nb = doc.querySelector('link[href*="notebook.css"]');
    const l = doc.createElement('link');
    l.rel = 'stylesheet';
    l.setAttribute('href', nb ? nb.getAttribute('href').replace('notebook.css', 'theme.css') : rel('css/theme.css'));
    nb ? nb.after(l) : doc.head.append(l);
    updateThemePreview();
    setDirty(true);
  }

  [['#th-gfont', 'gfont'], ['#th-serif', 'serif'], ['#th-size', 'size'], ['#th-measure', 'measure'], ['#th-index', 'index'], ['#th-margin', 'margin'], ['#th-extra', 'extra']]
    .forEach(([id, key]) => $(id).addEventListener('change', e => {
      theme[key] = e.target.value;
      if (key === 'gfont' && e.target.value.trim() && !theme.serif.trim()) { theme.serif = `'${e.target.value.trim()}', serif`; $('#th-serif').value = theme.serif; }
      themeChanged();
    }));
  $$('[data-theme-side]').forEach(b => (b.onclick = () => {
    themeSide = b.dataset.themeSide;
    $$('[data-theme-side]').forEach(x => x.classList.toggle('on', x === b));
    renderTheme();
  }));
  $('#theme-reset').onclick = () => {
    if (!confirm('Reset all theme colours, fonts and sizes to the stylesheet defaults?')) return;
    theme = blankTheme(); themeChanged(); renderTheme();
    if (personal.font) useFont(null);
  };

  // ======================================================================
  // the Personal side's font, written to css/personal-font.css, which
  // notebook.css brings into every page. It is either a Google font (linked)
  // or uploaded files (kept in assets/fonts/, uploaded when you save).
  // ======================================================================
  const FONT_CSS = 'css/personal-font.css';
  const FALLBACK = { 'Sans Serif': 'system-ui, sans-serif', Monospace: 'ui-monospace, Consolas, monospace' };
  let personal = { font: null, uploads: [] };
  let savedFontFiles = [];      // font files the saved stylesheet uses
  let googleFonts = null;       // the searchable list, loaded the first time the Theme tab opens
  const cleanFamily = s => String(s).replace(/["'\\*/;{}<>\x00-\x1f]/g, '').trim();
  const fontFiles = () => personal.uploads.flatMap(u => u.faces.map(f => f.path).filter(Boolean));

  async function loadFont() {
    personal = { font: null, uploads: [] };
    try {
      const { exists, text } = await api('GET', '/__api/file?path=' + FONT_CSS);
      const m = exists && text.match(/personal-font: (\{.*\}) \*\//);
      if (m) personal = Object.assign(personal, JSON.parse(m[1]));
    } catch { /* none picked yet */ }
    savedFontFiles = fontFiles(); fontDirty = false;
    previewFont(); if (!$('#tab-theme').hidden) renderFonts();
  }

  // base: where the stylesheet reaches the site's files from; preview also covers "none picked"
  function fontCSS(base, preview) {
    const f = personal.font, out = [];
    if (!preview) out.push(`/* The Personal side's font. Generated by the site editor (_admin, Theme tab). Change it there.\n   personal-font: ${JSON.stringify(personal)} */`);
    if (f?.from === 'google') out.push(`@import url('https://fonts.googleapis.com/css2?family=${f.query}&display=swap');`);
    const own = f?.from === 'file' && personal.uploads.find(u => u.family === f.family);
    if (own) own.faces.forEach(x => out.push(`@font-face { font-family: '${own.family}'; src: url('${x.blob || base + x.path}'); font-weight: ${x.weight}; font-style: ${x.style}; font-display: swap; }`));
    if (f) out.push(`body[data-side="personal"] { --serif: '${f.family}', ${FALLBACK[f.category] || "Georgia, 'Times New Roman', serif"}; }`);
    else if (preview) out.push('body[data-side="personal"] { --serif: inherit; }');
    return out.join('\n') + '\n';
  }
  function previewFont() {
    const st = doc?.getElementById('admin-font-preview');
    if (st) { const css = fontCSS('/', true); if (st.textContent !== css) st.textContent = css; doc.head.append(st); }
  }

  function useFont(f) {
    personal.font = f; fontDirty = true;
    if (doc.getElementById('general') && doc.getElementById('personal') && viewSide !== 'personal') $('[data-side="personal"]').click();
    else if (doc.body.getAttribute('data-side') !== 'personal') toast('Open a Personal page to see it.');
    previewFont(); renderFonts(); setDirty(dirty);
  }

  async function saveFont() {
    for (const u of personal.uploads) for (const x of u.faces) {
      if (!x.file) continue;
      x.path = (await api('POST', '/__api/upload-font?name=' + encodeURIComponent(x.file.name), x.file, 'application/octet-stream')).path;
      URL.revokeObjectURL(x.blob); delete x.file; delete x.blob;
    }
    await writeFile(FONT_CSS, fontCSS('../', false));
    const keep = fontFiles(), old = savedFontFiles.filter(p => !keep.includes(p));
    savedFontFiles = keep; fontDirty = false; previewFont();
    for (const p of old) await api('POST', '/__api/delete-font?name=' + encodeURIComponent(p.split('/').pop())).catch(() => {});
  }

  // the css2 address of a Google font, with the weights and italics it really has
  function googleQuery(g) {
    const name = encodeURIComponent(g.family).replace(/%20/g, '+');
    let up, it;
    if (g.range) { up = [g.range.join('..')]; it = g.italics.length ? up : []; } else {
      const pick = l => { const w = l.filter(x => x >= 300 && x <= 700); return w.length ? w : l; };
      up = pick(g.weights); it = pick(g.italics);
    }
    if (it.length) return `${name}:ital,wght@${[...up.map(w => '0,' + w), ...it.map(w => '1,' + w)].join(';')}`;
    return up.length === 1 && up[0] === 400 ? name : `${name}:wght@${up.join(';')}`;
  }
  async function useGoogle(g) {
    let query = googleQuery(g);
    try {
      const r = await fetch(`https://fonts.googleapis.com/css2?family=${query}&display=swap`);
      if (!r.ok) query = encodeURIComponent(g.family).replace(/%20/g, '+');
    } catch { toast('Could not reach Google Fonts. Check your connection.', true); return; }
    useFont({ from: 'google', family: cleanFamily(g.family), category: g.category, query });
  }

  // what a font file says about itself: its family, weight (or range) and style
  async function fontInfo(file) {
    const buf = await file.arrayBuffer(), dv = new DataView(buf), sig = dv.getUint32(0), T = {};
    await new FontFace('admin-check', buf.slice(0)).load();   // throws when the browser cannot use it
    const tag = (v, o) => String.fromCharCode(v.getUint8(o), v.getUint8(o + 1), v.getUint8(o + 2), v.getUint8(o + 3));
    const want = ['name', 'OS/2', 'fvar'];
    if (sig === 0x774F4646) {          // .woff: each table is compressed on its own
      for (let i = 0, o = 44; i < dv.getUint16(12); i++, o += 20) {
        if (!want.includes(tag(dv, o))) continue;
        const at = dv.getUint32(o + 4), len = dv.getUint32(o + 8), part = new Uint8Array(buf, at, len);
        T[tag(dv, o)] = new DataView(len === dv.getUint32(o + 12) ? part.slice().buffer
          : await new Response(new Blob([part]).stream().pipeThrough(new DecompressionStream('deflate'))).arrayBuffer());
      }
    } else if (sig !== 0x774F4632) {   // .ttf, .otf (a .woff2 cannot be read here; its file name is used)
      for (let i = 0, o = 12; i < dv.getUint16(4); i++, o += 16)
        if (want.includes(tag(dv, o))) T[tag(dv, o)] = new DataView(buf, dv.getUint32(o + 8), dv.getUint32(o + 12));
    }
    const stem = file.name.replace(/\.[^.]+$/, ''), low = stem.toLowerCase();
    let family = '', weight = '', style = /italic|oblique/.test(low) ? 'italic' : 'normal';
    if (T.name) {
      const n = T.name, base = n.getUint16(4), found = {};
      for (let i = 0, o = 6; i < n.getUint16(2); i++, o += 12) {
        const plat = n.getUint16(o), id = n.getUint16(o + 6);
        if ((id !== 1 && id !== 16) || (plat !== 3 && found[id])) continue;
        const bytes = new Uint8Array(n.buffer, n.byteOffset + base + n.getUint16(o + 10), n.getUint16(o + 8));
        if (plat !== 3 || !found[id] || n.getUint16(o + 4) === 0x409) found[id] = new TextDecoder(plat === 1 ? 'macintosh' : 'utf-16be').decode(bytes);
      }
      family = found[16] || found[1] || '';
    }
    if (T['OS/2']) { weight = String(T['OS/2'].getUint16(4) || 400); if (T['OS/2'].getUint16(62) & 1) style = 'italic'; }
    if (T.fvar) {
      const v = T.fvar, size = v.getUint16(10);
      for (let i = 0, o = v.getUint16(4); i < v.getUint16(8); i++, o += size)
        if (tag(v, o) === 'wght') weight = `${Math.round(v.getInt32(o + 4) / 65536)} ${Math.round(v.getInt32(o + 12) / 65536)}`;
    }
    if (!weight) {
      const names = [[/extra-?light|ultra-?light/, 200], [/semi-?bold|demi-?bold/, 600], [/extra-?bold|ultra-?bold/, 800], [/thin|hairline/, 100], [/light/, 300], [/medium/, 500], [/black|heavy/, 900], [/bold/, 700]];
      weight = /variable|\bvf\b|wght/.test(low) ? '100 900' : String(low.match(/(?:^|\D)([1-9]00)(?:\D|$)/)?.[1] || names.find(([re]) => re.test(low))?.[1] || 400);
    }
    if (!family) family = stem.replace(/\[.*?\]/g, '').replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[-_]+/g, ' ')
      .replace(/\b(variable ?font|variable|vf|wght|opsz|latin( ext)?|thin|hairline|(extra|ultra|semi|demi)? ?(light|bold)|regular|normal|book|medium|black|heavy|italic|oblique|[1-9]00|v\d+|webfont)\b/gi, '').replace(/\s+/g, ' ').trim() || stem;
    return { family: cleanFamily(family) || 'My font', weight, style };
  }
  async function addFontFiles(files) {
    let last = null;
    for (const file of files) {
      try {
        if (file.size > 20 * 1024 * 1024) throw new Error('it is over 20 MB');
        const i = await fontInfo(file);
        let u = personal.uploads.find(x => x.family === i.family);
        if (!u) personal.uploads.push(u = { family: i.family, faces: [] });
        u.faces = u.faces.filter(x => x.weight !== i.weight || x.style !== i.style);
        u.faces.push({ weight: i.weight, style: i.style, file, blob: URL.createObjectURL(file) });
        last ??= u.family;
      } catch (e) { toast(`${file.name} could not be used: ${e.name === 'SyntaxError' || e instanceof RangeError ? 'it is not a font file' : e.message}`, true); }
    }
    if (last) useFont({ from: 'file', family: last });
  }

  function renderFonts() {
    const f = personal.font, name = $('#pf-name');
    // the editor window needs the fonts too, to show names in them
    let own = $('#pf-faces'); if (!own) { own = document.createElement('style'); own.id = 'pf-faces'; document.head.append(own); }
    own.textContent = personal.uploads.flatMap(u => u.faces.map(x => `@font-face { font-family: 'own ${u.family}'; src: url('${x.blob || '/' + x.path}'); font-weight: ${x.weight}; font-style: ${x.style}; }`)).join('\n');
    const show = (family, text) => {
      const href = `https://fonts.googleapis.com/css2?family=${encodeURIComponent(family).replace(/%20/g, '+')}&text=${encodeURIComponent(text)}&display=swap`;
      if ([...document.querySelectorAll('link[data-pf]')].some(l => l.href === new URL(href).href)) return;
      const l = document.createElement('link'); l.rel = 'stylesheet'; l.dataset.pf = ''; l.href = href; document.head.append(l);
    };
    name.textContent = f ? f.family : 'Frank Ruhl Libre';
    name.style.fontFamily = `'${f?.from === 'file' ? 'own ' : ''}${name.textContent}', serif`;
    if (f?.from !== 'file') show(name.textContent, name.textContent);
    $('#pf-reset').hidden = !f;

    const row = (family, css, note, on, pick, del) => {
      const r = document.createElement('div'); r.className = 'pf-row' + (on ? ' on' : '');
      r.innerHTML = `<button class="pf-pick"><b>${esc(family)}</b><small>${esc(note)}</small></button>${del ? `<button class="pf-del" title="Remove ${esc(family)}" aria-label="Remove ${esc(family)}">✕</button>` : ''}`;
      r.querySelector('b').style.fontFamily = `'${css}', sans-serif`;
      r.querySelector('.pf-pick').onclick = pick;
      if (del) r.querySelector('.pf-del').onclick = del;
      return r;
    };
    const mine = $('#pf-own'); mine.innerHTML = ''; mine.className = personal.uploads.length ? 'pf-list' : '';
    for (const u of personal.uploads)
      mine.append(row(u.family, 'own ' + u.family, u.faces.length > 1 ? u.faces.length + ' files' : 'uploaded', f?.from === 'file' && f.family === u.family,
        () => useFont({ from: 'file', family: u.family }),
        () => {
          personal.uploads = personal.uploads.filter(x => x !== u);
          if (f?.from === 'file' && f.family === u.family) useFont(null);
          else { fontDirty = true; renderFonts(); setDirty(dirty); }
        }));

    const list = $('#pf-list'), q = $('#pf-search').value.trim().toLowerCase();
    if (!googleFonts) {
      list.innerHTML = '<p>Loading fonts…</p>';
      if (googleFonts === null) {
        googleFonts = undefined;       // asked for; null again if it fails
        api('GET', '/__api/google-fonts').then(l => { googleFonts = l; renderFonts(); })
          .catch(e => { googleFonts = null; list.innerHTML = `<p>${e.message === 'unknown' ? 'Restart start-admin.bat to search for fonts.' : 'Could not load the list: ' + esc(e.message)}</p>`; });
      }
      return;
    }
    const hits = !q ? googleFonts : [
      ...googleFonts.filter(g => g.family.toLowerCase().startsWith(q)),
      ...googleFonts.filter(g => !g.family.toLowerCase().startsWith(q) && g.family.toLowerCase().includes(q)),
      ...googleFonts.filter(g => g.category.toLowerCase() === q && !g.family.toLowerCase().includes(q)),
    ];
    list.innerHTML = hits.length ? '' : '<p>No fonts found.</p>';
    for (const g of hits.slice(0, 30)) {
      show(g.family, g.family);
      list.append(row(g.family, g.family, g.category, f?.from === 'google' && f.family === g.family, () => useGoogle(g)));
    }
  }
  let fontTimer;
  $('#pf-search').oninput = () => { clearTimeout(fontTimer); fontTimer = setTimeout(() => { renderFonts(); $('#pf-list').scrollTop = 0; }, 200); };
  $('#pf-reset').onclick = () => useFont(null);
  $('#pf-upload').onclick = () => $('#pf-file').click();
  $('#pf-file').onchange = async e => { await addFontFiles([...e.target.files]); e.target.value = ''; };

  // ======================================================================
  // page settings, new pages
  // ======================================================================
  function fillPageTab() {
    if (!doc) return;
    $('#pg-title').value = doc.querySelector('title')?.textContent || '';
    $('#pg-desc').value = doc.querySelector('meta[name="description"]')?.getAttribute('content') || '';
    $('#pg-lang').value = doc.documentElement.getAttribute('lang') || '';
    renderLabPanel();
    renderSamples();
  }
  // sample content (marked data-sample) can be outlined, and cleared in one go
  function renderSamples() {
    const n = doc ? doc.querySelectorAll('[data-sample]').length : 0;
    $('#sample-box').hidden = !n;
    $('#sample-count').textContent = n;
    if (doc) doc.body.classList.toggle('admin-samples', $('#sample-show').checked && n > 0);
  }
  $('#sample-show').onchange = renderSamples;
  $('#sample-clear').onclick = () => {
    const all = [...doc.querySelectorAll('[data-sample]')].filter(el => !el.parentElement.closest('[data-sample]'));
    if (!all.length || !confirm(`Remove all ${all.length} pieces of sample content? (Undo can bring them back until you save.)`)) return;
    select(null);
    const lists = new Set(all.map(el => el.parentElement));
    all.forEach(el => el.remove());
    lists.forEach(p => { if (p.isConnected) tidySeparators(p); });
    // menu links that pointed at removed sections go back to the form tiles
    doc.querySelectorAll('a[href^="#"]').forEach(a => {
      const id = a.getAttribute('href').slice(1);
      if (id && !doc.getElementById(id)) {
        const back = { 'p-shelf': '#p-literature', 'p-verse': '#p-poetry', 'p-records': '#p-music' }[id];
        if (back) a.setAttribute('href', back); else if (a.closest('.toc-local')) a.closest('li').remove();
      }
    });
    record(); renderSamples(); toast('Sample content removed.');
  };
  $('#pg-title').onchange = e => {
    let t = doc.querySelector('title'); if (!t) { t = doc.createElement('title'); doc.head.append(t); }
    t.textContent = e.target.value; record();
  };
  $('#pg-desc').onchange = e => {
    let m = doc.querySelector('meta[name="description"]');
    if (!e.target.value.trim()) { m?.remove(); record(); return; }
    if (!m) { m = doc.createElement('meta'); m.setAttribute('name', 'description'); doc.head.querySelector('title')?.after(m) ?? doc.head.append(m); if (!m.parentNode) doc.head.append(m); }
    m.setAttribute('content', e.target.value); record();
  };
  $('#pg-lang').onchange = e => { e.target.value.trim() ? doc.documentElement.setAttribute('lang', e.target.value.trim()) : doc.documentElement.removeAttribute('lang'); setDirty(true); };

  function newPageName() {
    let n = $('#np-name').value.trim().replace(/\\/g, '/').replace(/^\/+/, '');
    if (n && !n.endsWith('.html')) n += '.html';
    if (!/^[\w-]+(\/[\w-]+)*\.html$/.test(n)) { toast('Use letters, numbers, - and / only, e.g. notes/chapter-1.html', true); return null; }
    return n;
  }
  async function createPage(name, text) {
    const { exists } = await api('GET', '/__api/file?path=' + encodeURIComponent(name));
    if (exists && !confirm(name + ' already exists. Replace it?')) return;
    await writeFile(name, text);
    await refreshPages();
    toast('Created ' + name);
    if (await loadPage(name)) $('#np-name').value = '';
  }
  $('#np-copy').onclick = async () => {
    const name = newPageName(); if (!name) return;
    const depth = name.split('/').length - 1;
    let text = serialize();
    if (depth !== pageDepth) {
      // re-point relative links at the new folder depth
      text = text.replace(/(\s(?:href|src)=")(?!https?:|\/|#|mailto:|data:)((?:\.\.\/)*)(?:\.\/)?/g, (m, a) => a + '../'.repeat(depth));
    }
    createPage(name, text);
  };
  $('#np-blank').onclick = () => {
    const name = newPageName(); if (!name) return;
    const up = '../'.repeat(name.split('/').length - 1) || './';
    createPage(name, `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title></title>
  <link rel="stylesheet" href="${up}css/notebook.css">
  <link rel="stylesheet" href="${up}css/theme.css">
</head>
<body>
<div class="rug" role="presentation"></div>
<main class="content">
  <div class="column">
    <header class="masthead"><h1>Title</h1></header>
    <section class="section">
      <header><h2>Section</h2></header>
      <p>Write here.</p>
    </section>
  </div>
</main>
<div class="rug" role="presentation"></div>
</body>
</html>
`);
  };

  async function refreshPages() {
    const pages = await api('GET', '/__api/pages');
    const opt = p => `<option value="${esc(p)}">${esc(isEntryPage(p) ? p.split('/').pop().replace('.html', '') : p)}</option>`;
    $('#page-select').innerHTML = pages.filter(p => !isEntryPage(p)).map(opt).join('') + FORMS.map(([k, n]) => {
      const own = pages.filter(p => isEntryPage(p) && p.startsWith(`personal/${k}/`));
      return own.length ? `<optgroup label="${esc(n)}">${own.map(opt).join('')}</optgroup>` : '';
    }).join('');
    $('#page-select').value = page;
  }
  $('#page-select').onchange = e => loadPage(e.target.value);

  // ======================================================================
  // code
  // ======================================================================
  async function refreshFiles() {
    const files = await api('GET', '/__api/files');
    if (!files.includes('css/theme.css')) files.push('css/theme.css');
    const cur = $('#code-file').value;
    $('#code-file').innerHTML = files.map(p => `<option value="${esc(p)}">${esc(p)}</option>`).join('');
    $('#code-file').value = files.includes(cur) ? cur : page;
  }
  async function loadCode() {
    const { text } = await api('GET', '/__api/file?path=' + encodeURIComponent($('#code-file').value));
    $('#code-text').value = text;
  }
  $('#code-file').onchange = loadCode;
  $('#code-load').onclick = loadCode;
  $('#code-save').onclick = async () => {
    const f = $('#code-file').value;
    if (f === page && (dirty || themeDirty || fontDirty) && !confirm('This replaces the unsaved visual changes on this page. Continue?')) return;
    try {
      await writeFile(f, $('#code-text').value);
      toast('Saved ' + f);
      if (f === page) { dirty = false; themeDirty = false; fontDirty = false; await loadPage(page); }
      else if (f === 'css/theme.css') { await loadTheme(); themeDirty = false; await renderDoc(serialize(), { scrollY: doc.defaultView.scrollY }); setDirty(dirty); }
      else await renderDoc(serialize(), { scrollY: doc.defaultView.scrollY });
    } catch (e) { toast('Save failed: ' + e.message, true); }
  };
  $('#code-text').addEventListener('keydown', e => {
    if (e.key !== 'Tab') return;
    e.preventDefault();
    const t = e.target, s = t.selectionStart;
    t.setRangeText('  ', s, t.selectionEnd, 'end');
  });

  // ======================================================================
  // works: standard entries for the Personal side's form pages
  // Each kind has fixed fields; an entry is written with class "work",
  // data-work="<kind>" and w-<field> parts, so it can be read back into the
  // form for editing. Commentary (w-note) and extra facts (w-extra) are kept
  // hidden on the form's page and shown on the entry's own page.
  // ======================================================================
  // Music is archived in _archive/ (see its README); to bring it back, list it here again: ['music', 'Music']
  const FORMS = [['literature', 'Literature'], ['art', 'Art'], ['movies', 'Movies']];
  const WF = (key, label, type = 'text', extra = {}) => ({ key, label, type, ...extra });
  const FACT = (key, label, ph) => WF(key, label, 'text', { fact: true, ph });
  const NOTE = WF('note', 'Commentary (shown on its page)', 'note', { rows: 7 });
  const WORK_KINDS = {
    painting: { form: 'art', label: 'Painting', list: '.gallery', fields: [
      WF('image', 'Picture of the painting', 'image', { required: true }), WF('title', 'Title', 'text', { required: true }),
      WF('by', 'Painter'), WF('year', 'Year', 'text', { ph: 'e.g. 1779 or c. 1820' }),
      FACT('medium', 'Medium', 'e.g. Oil on canvas'), FACT('size', 'Size', 'e.g. 102 × 127 cm'), FACT('place', 'Where it hangs', 'e.g. Musée d’Orsay, Paris'),
      NOTE] },
    book: { form: 'literature', label: 'Book', list: '.shelf', fields: [
      WF('title', 'Title', 'text', { required: true }), WF('by', 'Author'), WF('year', 'Year', 'text', { ph: 'e.g. 1880' }),
      WF('image', 'Cover photo (optional)', 'image'), WF('color', 'Cover colour (when there is no photo)', 'color', { def: '#134a30' }),
      FACT('form', 'Form', 'e.g. Novel, Short stories'), FACT('translator', 'Translated by'), FACT('read', 'When I read it', 'e.g. Summer 2025'), NOTE] },
    film: { form: 'movies', label: 'Film', list: '.shelf', fields: [
      WF('title', 'Title', 'text', { required: true }), WF('by', 'Director'), WF('year', 'Year', 'text', { ph: 'e.g. 1942' }),
      WF('image', 'Poster or still (optional)', 'image'), WF('color', 'Poster colour (when there is no picture)', 'color', { def: '#2a2a33' }),
      FACT('starring', 'Starring'), FACT('runtime', 'Running time', 'e.g. 1h 42m'), FACT('country', 'Country'), FACT('language', 'Language'),
      FACT('watched', 'When I watched it', 'e.g. Winter 2025'), NOTE] },
    poem: { form: 'literature', label: 'Poem', list: '.poems', fields: [
      WF('title', 'Title', 'text', { required: true }), WF('by', 'Poet'), WF('year', 'Year'),
      WF('text', 'The poem (one line per line; a blank line starts a new stanza)', 'lines', { required: true, rows: 10 }),
      FACT('from', 'Collection', 'e.g. Leaves of Grass'), NOTE] },
    quote: { form: 'literature', label: 'Quotation', list: '.commonplace', fields: [
      WF('text', 'Quotation', 'note', { required: true, rows: 4 }), WF('by', 'Author'), WF('source', 'From (book, poem…)'), WF('year', 'Year'), NOTE] },
    genre: { form: 'music', label: 'Genre', list: '.music-library', children: '.artists', fields: [
      WF('title', 'Genre', 'text', { required: true }), WF('color', 'Tile colour', 'color', { def: '#3b2f5c' }),
      WF('image', 'Tile picture (optional)', 'image'),
      WF('banner', 'Banner picture (optional; the tile picture is used if empty)', 'image'),
      WF('bannerpos', 'Banner framing', 'choice', { def: '50%', opts: [['0%', 'Top'], ['25%', 'Upper'], ['50%', 'Middle'], ['75%', 'Lower'], ['100%', 'Bottom']] }),
      WF('note', 'About this genre (shown on its page)', 'note', { rows: 5 })] },
    artist: { form: 'music', label: 'Artist', parent: 'genre', inner: '.artists', children: '.albums', fields: [
      WF('parent', 'Genre (optional)', 'parent'), WF('title', 'Name', 'text', { required: true }),
      WF('image', 'Photo (optional)', 'image'), FACT('active', 'Years active', 'e.g. 1955–1991'), FACT('origin', 'From', 'e.g. Stockholm'),
      WF('note', 'About the artist (shown on their page)', 'note', { rows: 6 })] },
    record: { form: 'music', label: 'Album', parent: 'artist', inner: '.albums', children: '.songs', fields: [
      WF('parent', 'Artist (optional)', 'parent'), WF('by', 'Artist’s name (only if not filed under an artist)'), WF('title', 'Album', 'text', { required: true }),
      WF('year', 'Year', 'text', { ph: 'e.g. 1959' }), WF('era', 'Era or period (optional)', 'text', { ph: 'e.g. Early years, Electric period' }),
      WF('image', 'Cover art (optional)', 'image'), WF('color', 'Sleeve colour (when there is no cover art)', 'color', { def: '#1f3a5f' }),
      FACT('label', 'Label'), FACT('length', 'Length', 'e.g. 45:44'), NOTE] },
    song: { form: 'music', label: 'Song', parent: 'record', inner: '.songs', fields: [
      WF('parent', 'Album (optional)', 'parent'), WF('title', 'Song', 'text', { required: true }),
      FACT('length', 'Length', 'e.g. 3:42'), FACT('feat', 'Featuring'), FACT('writer', 'Written by'), NOTE] },
    sculpture: { form: 'art', label: 'Sculpture', list: '.sculptures', fields: [
      WF('media', '3D model (.stl) or a photo', 'media', { required: true }), WF('title', 'Title', 'text', { required: true }),
      WF('by', 'Sculptor'), WF('year', 'Year'), FACT('material', 'Material', 'e.g. Marble'), FACT('place', 'Where it stands'), NOTE] },
  };
  let worksKind = null;      // kind shown in the tab
  let worksEditing = null;   // entry element being edited, or null when adding

  const formOfPage = () => (page.match(/^personal\/(\w+)\.html$/) || [])[1] || null;
  const kindsOf = form => Object.keys(WORK_KINDS).filter(k => WORK_KINDS[k].form === form);
  const sitePath = src => String(src || '').replace(/^(\.\.\/)+/, '').replace(/^\.\//, '').replace(/^\//, '');
  const part = (el, cls) => {
    if (el.matches('.' + cls)) return el;
    const near = el.querySelector(`:scope > .${cls}, :scope > * > .${cls}`);
    return near || (el.querySelector('.work') ? null : el.querySelector('.' + cls));
  };
  const partText = (el, cls) => part(el, cls)?.textContent.trim() || '';

  function roman(n) {
    let s = '';
    for (const [v, r] of [[1000, 'M'], [900, 'CM'], [500, 'D'], [400, 'CD'], [100, 'C'], [90, 'XC'], [50, 'L'], [40, 'XL'], [10, 'X'], [9, 'IX'], [5, 'V'], [4, 'IV'], [1, 'I']])
      while (n >= v) { s += r; n -= v; }
    return s;
  }
  const paras = t => String(t || '').trim().split(/\n\s*\n/).filter(p => p.trim())
    .map(p => `<p>${esc(p.trim()).replace(/\n/g, '<br>')}</p>`).join('');
  function unparas(el) {
    if (!el) return '';
    return [...el.querySelectorAll('p')].map(p => {
      const c = p.cloneNode(true); c.querySelectorAll('br').forEach(b => b.replaceWith('\n')); return c.textContent.trim();
    }).join('\n\n');
  }
  const caption = v => `<i class="w-title">${esc(v.title)}</i>` + (v.by ? `, <span class="w-by">${esc(v.by)}</span>` : '') + (v.year ? `, <span class="w-year">${esc(v.year)}</span>` : '');
  const byline = v => [v.by && `<span class="w-by">${esc(v.by)}</span>`, v.year && `<span class="w-year">${esc(v.year)}</span>`].filter(Boolean).join(' · ');
  // the hidden parts every entry carries: extra facts, then commentary
  function hiddenParts(kind, v) {
    const facts = WORK_KINDS[kind].fields.filter(f => f.fact && v[f.key]);
    const dl = facts.length ? `<dl class="w-extra" hidden>${facts.map(f => `<div><dt>${esc(f.label)}</dt><dd class="w-${f.key}">${esc(v[f.key])}</dd></div>`).join('')}</dl>` : '';
    const note = v.note && v.note.trim() ? `<div class="w-note" hidden>${paras(v.note)}</div>` : '';
    return dl + note;
  }

  function imageSize(path) {
    return new Promise(res => { const i = new Image(); i.onload = () => res([i.naturalWidth, i.naturalHeight]); i.onerror = () => res([0, 0]); i.src = '/' + path; });
  }

  async function buildWork(kind, v) {
    const attr = `class="%c work" data-work="${kind}"`;
    const more = hiddenParts(kind, v);
    switch (kind) {
      case 'painting': {
        const [w, h] = await imageSize(v.image);
        const alt = esc(v.title + (v.by ? ', by ' + v.by : ''));
        const full = v.full && v.image === v.imageWas ? ` data-full="${esc(rel(v.full))}"` : '';
        return `<figure ${attr.replace('%c', 'plate')}><img src="${esc(rel(v.image))}"${full} alt="${alt}"${w ? ` width="${w}" height="${h}"` : ''} loading="lazy"><figcaption><b class="w-no">I.</b> ${caption(v)}</figcaption>${more}</figure>`;
      }
      case 'film':
      case 'book': {
        const face = v.image
          ? `<div class="cover has-img"><img src="${esc(rel(v.image))}" alt="" loading="lazy"></div>`
          : `<div class="cover" style="--c: ${esc(v.color)}"><b>${esc(v.title)}</b><span>${esc(v.by)}</span></div>`;
        const by = byline(v);
        return `<article ${attr.replace('%c', kind === 'film' ? 'book film' : 'book')}>${face}<h3 class="w-title">${esc(v.title)}</h3>${by ? `<div class="by">${by}</div>` : ''}${more}</article>`;
      }
      case 'poem': {
        let stanza = false;
        const lines = [];
        for (const l of String(v.text).replace(/\s+$/, '').split('\n')) {
          if (!l.trim()) { stanza = lines.length > 0; continue; }
          lines.push(`<li${stanza ? ' class="stanza"' : ''}>${esc(l.trim())}</li>`); stanza = false;
        }
        return `<article ${attr.replace('%c', 'poem')}><div class="verse"><div class="ttl w-title">${esc(v.title)}</div><div class="by">${byline(v)}</div><ol>${lines.join('')}</ol></div>${more}</article>`;
      }
      case 'quote': {
        const cite = [v.by && `<span class="w-by">${esc(v.by)}</span>`, v.source && `<span class="w-source">${esc(v.source)}</span>`, v.year && `<span class="w-year">${esc(v.year)}</span>`].filter(Boolean).join(', ');
        return `<blockquote ${attr.replace('%c', 'quote')}><div class="w-text">${paras(v.text)}</div>${cite ? `<cite>${cite}</cite>` : ''}${more}</blockquote>`;
      }
      case 'genre': {
        const img = v.image ? `<img src="${esc(rel(v.image))}" alt="" loading="lazy">` : '';
        return `<section ${attr.replace('%c', 'genre')} data-key="${esc(v.key)}"><div class="genre-face" style="--c: ${esc(v.color)}">${img}</div>${v.banner ? `<div class="genre-banner" data-pos="${esc(v.bannerpos || '50%')}"><img src="${esc(rel(v.banner))}" alt="" loading="lazy"></div>` : ''}<h3 class="w-title">${esc(v.title)}</h3>${more}<div class="artists"></div></section>`;
      }
      case 'artist': {
        const img = v.image ? `<img src="${esc(rel(v.image))}" alt="" loading="lazy">` : '';
        return `<article ${attr.replace('%c', 'artist')} data-key="${esc(v.key)}"><div class="artist-face">${img}</div><h4 class="w-title">${esc(v.title)}</h4>${more}<div class="albums"></div></article>`;
      }
      case 'record': {
        const artist = v.parentEl?.querySelector(':scope > .w-title')?.textContent.trim() || v.by || '';
        const face = v.image
          ? `<div class="sleeve has-img"><img src="${esc(rel(v.image))}" alt="" loading="lazy"></div>`
          : `<div class="sleeve" style="--c: ${esc(v.color)}"><b>${esc(v.title)}</b><span>${esc(artist)}</span></div>`;
        const by = [!v.parentEl && v.by && `<span class="w-by">${esc(v.by)}</span>`, v.year && `<span class="w-year">${esc(v.year)}</span>`, v.era && `<span class="w-era">${esc(v.era)}</span>`].filter(Boolean).join(' · ');
        return `<article ${attr.replace('%c', 'record')} data-key="${esc(v.key)}">${face}<h5 class="w-title">${esc(v.title)}</h5>${by ? `<div class="by">${by}</div>` : ''}${more}<ol class="songs"></ol></article>`;
      }
      case 'song':
        return `<li ${attr.replace('%c', 'song')}><span class="w-title">${esc(v.title)}</span>${more}</li>`;
      case 'sculpture': {
        const media = isModel(v.media)
          ? (ensureViewerScript(), `<stl-viewer src="${esc(rel(v.media))}"></stl-viewer>`)
          : `<img src="${esc(rel(v.media))}" alt="${esc(v.title)}" loading="lazy">`;
        return `<figure ${attr.replace('%c', 'model')}>${media}<figcaption>${caption(v)}</figcaption>${more}</figure>`;
      }
    }
  }

  function readWork(el) {
    const kind = el.dataset.work, K = WORK_KINDS[kind];
    const v = { title: partText(el, 'w-title'), by: partText(el, 'w-by'), year: partText(el, 'w-year') };
    v.note = unparas(el.querySelector(':scope > .w-note'));
    for (const f of K.fields) if (f.fact) v[f.key] = el.querySelector(`:scope > .w-extra .w-${f.key}`)?.textContent.trim() || '';
    const img = el.querySelector(':scope > .cover img, :scope > .sleeve img');
    v.key = el.dataset.key || '';
    if (K.parent) v.parent = el.parentElement?.closest(`[data-work="${K.parent}"]`)?.dataset.key || '';
    if (['genre', 'artist'].includes(kind)) {
      const f = el.querySelector(':scope > .genre-face, :scope > .artist-face');
      v.image = sitePath(f?.querySelector('img')?.getAttribute('src'));
      v.color = (f?.style.getPropertyValue('--c') || '').trim() || K.fields.find(x => x.type === 'color')?.def;
    }
    if (kind === 'genre') {
      const b = el.querySelector(':scope > .genre-banner');
      v.banner = sitePath(b?.querySelector('img')?.getAttribute('src'));
      v.bannerpos = b?.dataset.pos || '50%';
    }
    if (kind === 'record') v.era = partText(el, 'w-era');
    if (kind === 'painting') {
      const im = el.querySelector('img');
      v.image = v.imageWas = sitePath(im?.getAttribute('src'));
      v.full = sitePath(im?.getAttribute('data-full'));
    }
    if (['book', 'film', 'record'].includes(kind)) {
      v.image = img ? sitePath(img.getAttribute('src')) : '';
      const face = el.querySelector(':scope > .cover, :scope > .sleeve');
      v.color = (face?.style.getPropertyValue('--c') || '').trim() || K.fields.find(f => f.type === 'color').def;
    }
    if (kind === 'poem') v.text = [...el.querySelectorAll('.verse li')].map(li => (li.classList.contains('stanza') ? '\n' : '') + li.textContent.trim()).join('\n');
    if (kind === 'quote') { v.text = unparas(el.querySelector('.w-text')); v.source = partText(el, 'w-source'); }
    if (kind === 'sculpture') v.media = sitePath((el.querySelector('stl-viewer') || el.querySelector(':scope > img'))?.getAttribute('src'));
    return v;
  }

  const worksList = kind => doc && doc.querySelector(WORK_KINDS[kind].list);
  const worksOf = kind => {
    if (WORK_KINDS[kind].parent) return doc ? [...doc.querySelectorAll(`[data-work="${kind}"]`)] : [];
    const l = worksList(kind); return l ? [...l.querySelectorAll(`:scope > [data-work="${kind}"]`)] : [];
  };
  const byKey = (kind, key) => doc.querySelector(`[data-work="${kind}"][data-key="${CSS.escape(key)}"]`);
  // where an entry sits, for the list: "Album · Artist"
  function contextOf(el) {
    const out = [];
    for (let p = el.parentElement?.closest('[data-work]'); p; p = p.parentElement?.closest('[data-work]'))
      out.push(p.querySelector(':scope > .w-title')?.textContent.trim());
    return out.filter(Boolean).slice(0, 2).join(' · ');
  }
  function uniqueKey(kind, title, keep) {
    const base = (String(title).toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || kind);
    let k = base, n = 2;
    while (byKey(kind, k) && byKey(kind, k) !== keep) k = base + '-' + n++;
    return k;
  }
  const lastParent = {};

  function renumber() {
    worksOf('painting').forEach((el, i) => { const b = el.querySelector('.w-no'); if (b) b.textContent = roman(i + 1) + '.'; });
  }

  async function commitWorks(msg, focus) {
    renumber(); await ensureLinks(); markEmpty(); record();
    if (focus?.isConnected) { select(focus); focus.scrollIntoView({ block: 'center' }); }
    renderWorks();
    await save();
    toast(msg);
  }

  // ======================================================================
  // entry pages: every painting, book, film, poem, quotation, album, song and
  // sculpture has its own page, personal/<form>/<entry>.html. The entry on the
  // form's page holds the facts; its page is made from them. Each generated
  // part carries data-from, a fingerprint of what it was made from, and is only
  // remade when that changes, so anything edited or added by hand on the page
  // stays. The look is a template plus a few options, kept on the <article>.
  // ======================================================================
  const PAGE_KINDS = ['painting', 'book', 'film', 'poem', 'quote', 'record', 'song', 'sculpture'];
  const TEMPLATES = [
    ['side', 'Side by side', '<rect x="3" y="4" width="15" height="24"/><path d="M22 7h15M22 12h11M22 17h15M22 21h15M22 25h9"/>'],
    ['banner', 'Banner', '<rect x="3" y="4" width="34" height="12"/><path d="M10 20h20M10 24h20M10 28h12"/>'],
    ['picture', 'Picture first', '<rect x="8" y="4" width="24" height="17"/><path d="M14 25h12M11 29h18"/>'],
    ['essay', 'Essay', '<rect x="16" y="3" width="8" height="8"/><path d="M13 14h14M11 18h18M11 22h18M11 26h18M11 30h12"/>'],
    ['margin', 'Margin', '<path d="M3 5h34" stroke-width="2"/><rect x="3" y="9" width="9" height="11"/><path d="M3 24h8M3 28h6M16 11h21M16 15h21M16 19h21M16 23h21M16 27h12"/>'],
  ];
  const DESIGN_DEF = { picture: 'left', size: 'm', tone: '#ffffff', hide: '' };
  const KIND_TEMPLATE = { painting: 'picture', sculpture: 'picture', poem: 'essay', quote: 'essay' };
  const DESIGN_KEYS = ['template', 'picture', 'size', 'tone', 'hide'];

  const isEntryPage = p => /^personal\/[\w-]+\/[\w-]+\.html$/.test(p);
  const pagePathOf = el => {
    const h = el.querySelector(':scope > .w-link')?.getAttribute('href') || '';
    return /^[\w-]+\/[\w-]+\.html$/.test(h) ? 'personal/' + h : '';
  };
  const entriesIn = root => [...root.querySelectorAll('[data-work]')].filter(el => PAGE_KINDS.includes(el.dataset.work));
  const pagePaths = root => new Set(entriesIn(root).map(pagePathOf).filter(Boolean));
  const removedPages = new Map();   // pages deleted in this session, to bring back if that is undone
  let knownPages = new Set();   // the pages this form's entries had when last loaded or saved

  const slugOf = s => String(s).toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/['’]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60).replace(/-$/, '');
  const entryName = v => v.title || v.source || (v.text ? v.text.split(/\s+/).slice(0, 8).join(' ') : '') || v.by || 'Untitled';

  // every entry gets a link to its page; a copied entry gets a page of its own
  async function ensureLinks() {
    const form = formOfPage(); if (!form) return;
    const seen = new Set(), need = [];
    for (const el of entriesIn(doc)) {
      const p = pagePathOf(el);
      if (p && !seen.has(p)) { seen.add(p); continue; }
      el.querySelectorAll(':scope > .w-link').forEach(a => a.remove());
      need.push(el);
    }
    if (!need.length) return;
    // an entry page nobody links to any more is picked up again by the entry of that name
    const taken = new Set(seen);
    const usable = async p => !taken.has(p) && (({ exists, text }) => !exists || text.includes(`data-form="${form}"`) && text.includes('class="wp"'))(await readPage(p));
    for (const el of need) {
      const name = entryName(readWork(el)), base = `personal/${form}/${slugOf(name) || el.dataset.work}`;
      let p = base + '.html', n = 2;
      while (!(await usable(p))) p = `${base}-${n++}.html`;
      taken.add(p);
      const a = doc.createElement('a');
      a.className = 'w-link'; a.setAttribute('href', p.slice('personal/'.length)); a.setAttribute('aria-label', name);
      el.prepend(a);
    }
  }

  const OLD_TONES = { white: '#ffffff', tint: '#f2f7f4', dark: '#0f1712' };   // the names used before any colour could be picked
  const withColour = d => ({ ...d, tone: OLD_TONES[d.tone] || (/^#[0-9a-f]{6}$/i.test(d.tone) ? d.tone.toLowerCase() : '#ffffff') });
  const designOf = art => withColour(Object.fromEntries(DESIGN_KEYS.map(k => [k, art.getAttribute('data-' + k) || DESIGN_DEF[k] || ''])));
  function setDesign(art, d) {
    d = withColour(d);
    DESIGN_KEYS.forEach(k => (d[k] ? art.setAttribute('data-' + k, d[k]) : art.removeAttribute('data-' + k)));
    paintPage(art.ownerDocument, d.tone);
  }
  // the page's background, with its text, lines and menu in shades that stay readable on it
  function paintPage(d, bg) {
    const rgb = h => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16));
    const lum = h => { const [r, g, b] = rgb(h).map(v => ((v /= 255) <= .03928 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4)); return .2126 * r + .7152 * g + .0722 * b; };
    const contrast = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((m, n) => n - m); return (x + .05) / (y + .05); };
    const mix = (a, b, t) => '#' + rgb(a).map((v, i) => Math.round(v * t + rgb(b)[i] * (1 - t)).toString(16).padStart(2, '0')).join('');
    const body = d.body, root = d.documentElement, names = ['paper', 'sheet', 'ink', 'ink-2', 'ink-3', 'hair', 'rule', 'wash', 'accent'];
    if (bg === '#ffffff') {
      names.forEach(n => body.style.removeProperty('--' + n)); root.style.removeProperty('background');
    } else {
      const ink = contrast('#10241a', bg) >= contrast('#ffffff', bg) ? '#10241a' : '#ffffff';
      const shade = t => { while (t < 1 && contrast(mix(ink, bg, t), bg) < 4.5) t += .04; return mix(ink, bg, Math.min(1, t)); };
      const v = { paper: bg, sheet: bg, ink, 'ink-2': shade(.82), 'ink-3': shade(.58), hair: mix(ink, bg, .18), rule: mix(ink, bg, .5), wash: mix(ink, bg, .07),
        accent: contrast('#134a30', bg) >= 4.5 ? '#134a30' : ink };
      names.forEach(n => body.style.setProperty('--' + n, v[n]));
      root.style.setProperty('background', bg);
    }
    for (const e of [body, root]) if (!e.getAttribute('style')) e.removeAttribute('style');
  }
  // the design new pages of a kind start with, kept on the form's page
  const defaultsIn = root => { try { return JSON.parse(root.querySelector('main')?.getAttribute('data-designs') || '{}'); } catch { return {}; } };
  const defaultDesign = kind => withColour({ ...DESIGN_DEF, template: KIND_TEMPLATE[kind] || 'side', ...(defaultsIn(doc)[kind] || {}) });

  // ---- the parts of an entry's page, as HTML (paths are from personal/<form>/) ----
  function pageParts(el) {
    const kind = el.dataset.work, v = readWork(el), form = WORK_KINDS[kind].form;
    const up = p => '../../' + sitePath(p);
    const titleOf = e => partText(e, 'w-title');
    const hrefOf = e => pagePathOf(e).split('/').pop();
    const above = k => el.parentElement?.closest(`[data-work="${k}"]`);
    const artist = ['record', 'song'].includes(kind) ? above('artist') : null;
    const album = kind === 'song' ? above('record') : null;
    const genre = artist && above('genre');
    const view = o => `../${form}.html#${new URLSearchParams(Object.entries(o).filter(([, x]) => x))}`;
    const P = {};

    P.crumbs = '';
    if (form === 'music') {
      const c = ['<a href="../music.html">Genres</a>'];
      if (genre) c.push(`<a href="${esc(view({ g: genre.dataset.key }))}">${esc(titleOf(genre))}</a>`);
      if (artist) c.push(`<a href="${esc(view({ g: genre?.dataset.key, a: artist.dataset.key }))}">${esc(titleOf(artist))}</a>`);
      if (album) c.push(`<a href="${esc(hrefOf(album))}">${esc(titleOf(album))}</a>`);
      P.crumbs = c.join('<i>›</i>');
    }

    // the picture, cover, sleeve or model; a song shows its album's sleeve
    const from = album || el;
    const pic = from.querySelector(':scope > img, :scope > .cover img, :scope > .sleeve img');
    const face = from.querySelector(':scope > .cover, :scope > .sleeve');
    const stl = kind === 'sculpture' && el.querySelector('stl-viewer');
    P.media = '';
    if (stl) {
      const m = cleanTree(stl.cloneNode(false));
      m.setAttribute('src', up(stl.getAttribute('src'))); P.media = m.outerHTML;
    } else if (pic) {
      const full = pic.getAttribute('data-full');
      P.media = `<img class="wp-pic" src="${esc(up(pic.getAttribute('src')))}"${full ? ` data-full="${esc(up(full))}"` : ''} alt="${esc(pic.getAttribute('alt') || titleOf(from) || v.title)}">`;
    } else if (face) P.media = `<div class="${face.matches('.sleeve') ? 'record' : 'book'}">${cleanTree(face.cloneNode(true)).outerHTML}</div>`;

    P.title = esc(v.title || (kind === 'quote' ? v.source || v.by : ''));
    const by = artist ? `<a href="${esc(view({ g: genre?.dataset.key, a: artist.dataset.key }))}">${esc(titleOf(artist))}</a>` : esc(v.by || (album && partText(album, 'w-by')) || '');
    P.by = [P.title === by ? '' : by, album && `<a href="${esc(hrefOf(album))}">${esc(titleOf(album))}</a>`, esc(v.year || (album && partText(album, 'w-year')) || '')].filter(Boolean).join(' · ');

    const facts = [...el.querySelectorAll(':scope > .w-extra > div')].map(d => [d.querySelector('dt')?.textContent, d.querySelector('dd')?.textContent.trim()]);
    if (v.era) facts.unshift(['Era', v.era]);
    P.facts = facts.filter(([, x]) => x).map(([k, x]) => `<div><dt class="vh">${esc(k)}</dt><dd>${esc(x)}</dd></div>`).join('');

    P.text = '';
    if (kind === 'poem') P.text = `<div class="verse">${el.querySelector('.verse ol')?.outerHTML || ''}</div>`;
    if (kind === 'quote') P.text = `<blockquote>${el.querySelector('.w-text')?.innerHTML || ''}</blockquote>`;
    P.note = el.querySelector(':scope > .w-note')?.innerHTML.trim() || '';
    P.songs = kind !== 'record' ? '' : [...el.querySelectorAll(':scope > .songs > .song')].map(s =>
      `<li><a href="${esc(hrefOf(s))}"><span>${esc(titleOf(s))}</span><span class="m-len">${esc(s.querySelector('.w-length')?.textContent.trim() || '')}</span></a></li>`).join('');

    // the entries before and after it, of the same kind in the same place
    const row = [...el.parentElement.children].filter(x => x.dataset?.work === kind), i = row.indexOf(el);
    const step = (e, r) => (e ? `<a rel="${r}" href="${esc(hrefOf(e))}">${r === 'prev' ? '‹ ' : ''}${esc(entryName(readWork(e)))}${r === 'next' ? ' ›' : ''}</a>` : '');
    P.nav = step(row[i - 1], 'prev') + step(row[i + 1], 'next');
    return P;
  }

  const mark = s => { let h = 5381; for (const c of s) h = ((h * 33) ^ c.codePointAt(0)) >>> 0; return h.toString(36); };
  const PART_TAGS = {
    crumbs: 'nav class="wp-crumbs m-crumbs" aria-label="You are here"', media: 'div class="wp-media"', title: 'h1 class="wp-title"',
    by: 'p class="wp-by"', facts: 'dl class="wp-facts"', text: 'div class="wp-text"', note: 'div class="wp-note"',
    songs: 'ol class="wp-songs m-songs"', nav: 'nav class="wp-nav" aria-label="Previous and next"',
  };
  const partHTML = (P, k) => `<${PART_TAGS[k]} data-part="${k}" data-from="${mark(P[k])}">${P[k]}</${PART_TAGS[k].split(' ')[0]}>`;

  const wholePage = d => '<!DOCTYPE html>\n' + d.documentElement.outerHTML.replace(/\s*<\/body>\s*<\/html>\s*$/, '\n\n</body></html>') + '\n';
  const pageTitle = el => `${entryName(readWork(el))} · ${FORMS.find(f => f[0] === WORK_KINDS[el.dataset.work].form)[1]}`;

  // a new page: the form page's own frame (bars, menu, styles), with the entry inside
  function newEntryPage(formText, el, design) {
    const d = new DOMParser().parseFromString(formText, 'text/html'), P = pageParts(el);
    const main = d.querySelector('main'), col = d.querySelector('main .column');
    main.removeAttribute('data-designs');
    d.querySelectorAll('script[src*="music.js"]').forEach(s => s.remove());
    if (el.dataset.work !== 'sculpture') d.querySelectorAll('script[src*="stl-viewer.js"]').forEach(s => s.remove());
    d.querySelector('meta[name="description"]')?.remove();
    // the page sits one folder deeper than the form's page
    col.innerHTML = '';
    d.querySelectorAll('[href], [src]').forEach(n => {
      for (const a of ['href', 'src']) { const x = n.getAttribute(a); if (x && !/^(https?:|\/|#|mailto:|data:)/.test(x)) n.setAttribute(a, '../' + x); }
    });
    col.innerHTML = `
      <article class="wp" data-entry="${el.dataset.work}">
        ${partHTML(P, 'crumbs')}
        ${partHTML(P, 'media')}
        <header class="wp-head">
          ${partHTML(P, 'title')}
          ${partHTML(P, 'by')}
          ${partHTML(P, 'facts')}
        </header>
        <div class="wp-body">
          ${partHTML(P, 'text')}
          ${partHTML(P, 'note')}
          ${partHTML(P, 'songs')}
        </div>
        ${partHTML(P, 'nav')}
      </article>
    `;
    d.title = pageTitle(el); d.querySelector('title').setAttribute('data-from', mark(d.title));
    setDesign(col.querySelector('.wp'), design);
    return wholePage(d);
  }

  // brings an existing page up to date; null when nothing changed
  function refreshEntryPage(text, el) {
    const d = new DOMParser().parseFromString(text, 'text/html'), P = pageParts(el);
    let changed = false;
    for (const k of Object.keys(PART_TAGS)) {
      const n = d.querySelector(`.wp [data-part="${k}"]`), m = mark(P[k]);
      if (!n || n.getAttribute('data-from') === m) continue;
      n.innerHTML = P[k]; n.setAttribute('data-from', m); changed = true;
    }
    const t = d.querySelector('title'), want = pageTitle(el);
    if (t && t.getAttribute('data-from') !== mark(want)) { t.textContent = want; t.setAttribute('data-from', mark(want)); changed = true; }
    return changed ? wholePage(d) : null;
  }

  const readPage = p => api('GET', '/__api/file?path=' + encodeURIComponent(p));

  // after a form's page is saved: make, update and remove entry pages to match it
  let nextDesign = null;   // { el, design } chosen in the form for an entry being added
  async function syncEntryPages() {
    if (!formOfPage()) return;
    let formText = null, made = 0;
    for (const el of entriesIn(doc)) {
      const p = pagePathOf(el); if (!p) continue;
      let { exists, text } = await readPage(p);
      if (!exists && removedPages.has(p)) { text = removedPages.get(p); exists = true; await writeFile(p, text); made++; }   // a deletion was undone
      if (exists) { const t = refreshEntryPage(text, el); if (t) await writeFile(p, await keepNewestAssets(t, p)); continue; }
      formText ??= (await readPage(page)).text;
      const design = nextDesign?.el === el ? nextDesign.design : defaultDesign(el.dataset.work);
      await writeFile(p, newEntryPage(formText, el, design)); made++;
    }
    nextDesign = null;
    const now = pagePaths(doc), gone = [...knownPages].filter(p => !now.has(p)), left = [];
    knownPages = now;
    for (const p of gone) {
      const old = await readPage(p); if (!old.exists) continue;
      removedPages.set(p, old.text);
      try { await api('POST', '/__api/delete-page?path=' + encodeURIComponent(p)); } catch { left.push(p); }
    }
    if (made || gone.length) await refreshPages();
    if (left.length) throw new Error(`could not remove ${left.join(', ')}. Close and restart start-admin.bat, so the editor can delete pages.`);
  }

  // ---- the panel shown in Works while an entry's page is open ----
  function renderDesignPanel(box) {
    const art = doc.querySelector('.wp');
    const form = page.split('/')[1], kind = art?.dataset.entry, K = WORK_KINDS[kind], formName = FORMS.find(f => f[0] === form)?.[1] || form;
    $('#works-form').value = '';
    if (!art || !K) { box.innerHTML = '<p class="hint">This page has no entry on it.</p>'; return; }
    const d = designOf(art), hid = d.hide.split(' ').filter(Boolean), noun = K.label.toLowerCase();
    const seg = (key, label, opts) => `<div class="field">${label}</div><div class="chips">${opts.map(([v, n]) => `<button data-design="${key}" data-value="${v}" class="${d[key] === v ? 'on' : ''}">${n}</button>`).join('')}</div>`;
    box.innerHTML = `
      <div class="row wrap"><button id="wp-back">← ${esc(formName)}</button><button id="wp-edit">Edit ${esc(noun)} details</button></div>
      <h4>Template</h4>
      <div class="templates">${TEMPLATES.map(([v, n, svg]) => `<button data-design="template" data-value="${v}" class="${d.template === v ? 'on' : ''}"><svg viewBox="0 0 40 32" aria-hidden="true">${svg}</svg>${n}</button>`).join('')}</div>
      ${['side', 'margin'].includes(d.template) ? seg('picture', 'Picture on the', [['left', 'Left'], ['right', 'Right']]) : ''}
      ${seg('size', 'Picture size', [['s', 'Small'], ['m', 'Medium'], ['l', 'Large']])}
      <div class="field">Background</div>
      <div class="row"><input type="color" id="wp-bg" value="${d.tone}" aria-label="Background colour"><input type="text" id="wp-bg-hex" class="hex" value="${d.tone}" spellcheck="false" aria-label="Background colour code"><button id="wp-bg-white" ${d.tone === '#ffffff' ? 'disabled' : ''}>White</button></div>
      <div class="field">Show</div>
      <div class="row wrap">${[['picture', 'Picture'], ['facts', 'Details'], ['nav', 'Previous and next']].map(([v, n]) => `<label class="check"><input type="checkbox" data-show="${v}" ${hid.includes(v) ? '' : 'checked'}> ${n}</label>`).join('')}</div>
      ${d.template === 'banner' && art.querySelector('.wp-pic') ? '<div class="row"><button id="wp-frame">Frame the picture…</button></div>' : ''}
      <p class="hint">Press Save to keep the design. You can also click anything on the page to change it, or add text and pictures from the Add tab; what you add stays when you change template.</p>
      <h4>Use it elsewhere</h4>
      <div class="row"><button id="wp-all">Use this design for every ${esc(noun)}</button></div>
      <p class="hint">New ${esc(noun)}s start with it too. Only the design changes, not what is on the pages.</p>
      <h4>Start over</h4>
      <div class="row"><button id="wp-reset" class="danger">Rebuild this page</button></div>
      <p class="hint">Makes the page again from its entry, without anything you added by hand.</p>`;

    const change = (k, v) => { setDesign(art, { ...designOf(art), [k]: v }); record(); renderWorks(); };
    box.querySelectorAll('[data-design]').forEach(b => (b.onclick = () => change(b.dataset.design, b.dataset.value)));
    box.querySelectorAll('[data-show]').forEach(c => (c.onchange = () => change('hide', [...box.querySelectorAll('[data-show]:not(:checked)')].map(x => x.dataset.show).join(' '))));
    // the page follows the picker live; letting go keeps the colour (one step for Undo)
    const bg = box.querySelector('#wp-bg'), hex = box.querySelector('#wp-bg-hex');
    bg.oninput = () => { hex.value = bg.value; setDesign(art, { ...designOf(art), tone: bg.value }); setDirty(true); };
    bg.onchange = () => change('tone', bg.value);
    hex.onchange = () => {
      const m = hex.value.trim().match(/^#?([0-9a-f]{3}|[0-9a-f]{6})$/i);
      if (!m) { toast('Use a colour code like #f2e8d5.', true); hex.value = designOf(art).tone; return; }
      change('tone', '#' + (m[1].length === 3 ? [...m[1]].map(c => c + c).join('') : m[1]).toLowerCase());
    };
    box.querySelector('#wp-bg-white').onclick = () => change('tone', '#ffffff');
    const fr = box.querySelector('#wp-frame');
    if (fr) fr.onclick = () => { select(art.querySelector('.wp-pic')); openTab('element'); $('#frame-box').scrollIntoView({ block: 'center' }); };

    const mine = page;
    const toForm = async () => ((await loadPage(`personal/${form}.html`)) ? entriesIn(doc).find(e => pagePathOf(e) === mine) : null);
    box.querySelector('#wp-back').onclick = toForm;
    box.querySelector('#wp-edit').onclick = async () => {
      const el = await toForm(); if (!el) return;
      worksKind = el.dataset.work; worksEditing = el; renderWorks(); $('#wf-head').scrollIntoView({ block: 'start' });
    };
    box.querySelector('#wp-all').onclick = async () => {
      if (!confirm(`Use this design on every ${noun} page?`)) return;
      if (dirty) await save();
      const design = designOf(doc.querySelector('.wp')), formPath = `personal/${form}.html`;
      const f = new DOMParser().parseFromString((await readPage(formPath)).text, 'text/html');
      f.querySelector('main').setAttribute('data-designs', JSON.stringify({ ...defaultsIn(f), [kind]: design }));
      await writeFile(formPath, wholePage(f));
      let n = 0;
      for (const el of entriesIn(f).filter(e => e.dataset.work === kind)) {
        const p = pagePathOf(el); if (!p || p === mine) continue;
        const r = await readPage(p); if (!r.exists) continue;
        const o = new DOMParser().parseFromString(r.text, 'text/html'), a = o.querySelector('.wp');
        if (!a || JSON.stringify(designOf(a)) === JSON.stringify(design)) continue;
        setDesign(a, design); await writeFile(p, wholePage(o)); n++;
      }
      toast(`Design used on ${n} other page${n === 1 ? '' : 's'}.`);
    };
    box.querySelector('#wp-reset').onclick = async () => {
      if (!confirm('Rebuild this page from its entry? Anything you added or rewrote on it by hand is lost (a copy stays in _admin/backups).')) return;
      const design = designOf(art);
      setDirty(false);
      const el = await toForm(); if (!el) return;
      await writeFile(mine, newEntryPage((await readPage(page)).text, el, design));
      await loadPage(mine); toast('Page rebuilt.');
    };
  }

  // ---- the tab ----
  function renderWorks() {
    const box = $('#works-body');
    if (isEntryPage(page)) { renderDesignPanel(box); return; }
    const form = formOfPage();
    $('#works-form').value = form || '';
    if (!form) {
      box.innerHTML = '<p class="hint">Pick an art form above to add and edit its works. Its page opens on the left.</p>';
      return;
    }
    const kinds = kindsOf(form);
    if (!kinds.includes(worksKind)) { worksKind = kinds[0]; worksEditing = null; }
    if (worksEditing && !worksEditing.isConnected) worksEditing = null;
    const K = WORK_KINDS[worksKind];
    const items = worksOf(worksKind);
    const an = /^[aeiou]/i.test(K.label) ? 'an' : 'a';
    box.innerHTML = `
      ${kinds.length > 1 ? `<div class="chips">${kinds.map(k => `<button data-kind="${k}" class="${k === worksKind ? 'on' : ''}">${WORK_KINDS[k].label}s</button>`).join('')}</div>` : ''}
      <h4>${K.label}s on this page <span class="muted">(${items.length})</span></h4>
      <div class="worklist">${items.length ? '' : `<p class="hint">None yet. Add the first one below.</p>`}</div>
      <h4 id="wf-head">${worksEditing ? 'Edit ' + K.label.toLowerCase() : `Add ${an} ${K.label.toLowerCase()}`}</h4>
      <div id="wf-fields"></div>
      ${worksEditing || !PAGE_KINDS.includes(worksKind) ? '' : `<label class="field">Page template<select id="wf-template">${TEMPLATES.map(([v, n]) => `<option value="${v}" ${v === defaultDesign(worksKind).template ? 'selected' : ''}>${n}</option>`).join('')}</select></label>`}
      ${worksEditing ? '' : `<label class="field">Place it<select id="wf-where"><option value="end">At the end</option><option value="start">At the start</option></select></label>`}
      <div class="row">
        <button id="wf-go" class="primary">${worksEditing ? 'Save changes' : 'Add ' + K.label.toLowerCase()}</button>
        ${worksEditing ? '<button id="wf-cancel">Cancel</button>' : ''}
      </div>
      <p class="hint">${PAGE_KINDS.includes(worksKind) ? 'Each entry has its own page with every detail and your commentary. <b>Page</b> opens it here, to choose its template and change it. ' : ''}Changes are saved straight away; Undo (Ctrl+Z) still works, then press Save.</p>`;
    box.querySelectorAll('[data-kind]').forEach(b => (b.onclick = () => { worksKind = b.dataset.kind; worksEditing = null; renderWorks(); }));

    const list = box.querySelector('.worklist');
    items.forEach((el, i) => {
      const v = readWork(el);
      const row = document.createElement('div');
      row.className = 'workrow' + (el === worksEditing ? ' on' : '');
      const ctx = K.parent ? contextOf(el) : [v.by, v.year].filter(Boolean).join(', ');
      row.innerHTML = `<button class="wr-name" title="Show it on the page"><b>${esc(v.title || '(untitled)')}</b>${ctx ? `<small>${esc(ctx)}</small>` : ''}</button>
        <button class="wr-up" title="Move up" ${i ? '' : 'disabled'}>↑</button><button class="wr-down" title="Move down" ${i < items.length - 1 ? '' : 'disabled'}>↓</button>
        ${PAGE_KINDS.includes(worksKind) ? '<button class="wr-page" title="Open its page to change the template and design">Page</button>' : ''}<button class="wr-edit" title="Edit">Edit</button><button class="wr-del danger" title="Delete">✕</button>`;
      row.querySelector('.wr-name').onclick = () => { select(el); el.scrollIntoView({ block: 'center' }); };
      const pb = row.querySelector('.wr-page');
      if (pb) pb.onclick = () => {
        const p = pagePathOf(el);
        if (p) loadPage(p); else { setDirty(true); toast('Press Save first; that makes this entry’s page.', true); }
      };
      row.querySelector('.wr-edit').onclick = () => { worksEditing = el; renderWorks(); select(el); el.scrollIntoView({ block: 'center' }); $('#wf-head').scrollIntoView({ block: 'start' }); };
      row.querySelector('.wr-up').onclick = () => { el.previousElementSibling && el.after(el.previousElementSibling); commitWorks('Moved up.', el); };
      row.querySelector('.wr-down').onclick = () => { el.nextElementSibling && el.before(el.nextElementSibling); commitWorks('Moved down.', el); };
      row.querySelector('.wr-del').onclick = () => {
        const inside = el.querySelectorAll('.work').length;
        if (!confirm(`Delete “${v.title || 'this entry'}” from the page?${inside ? `\n\nEverything inside it goes too (${inside} entr${inside === 1 ? 'y' : 'ies'}).` : ''}\n\nUndo (Ctrl+Z) brings it back until you leave the editor.`)) return;
        if (el === worksEditing) worksEditing = null;
        if (sel && el.contains(sel)) select(null);
        el.remove(); commitWorks('Deleted.');
      };
      list.append(row);
    });

    const values = worksEditing ? readWork(worksEditing) : {};
    const fields = box.querySelector('#wf-fields');
    fields._keep = { imageWas: values.imageWas, full: values.full };
    let factsHead = false;
    for (const f of K.fields) {
      if (f.fact && !factsHead) { factsHead = true; const h = document.createElement('div'); h.className = 'wf-sub'; h.textContent = 'More details (optional, shown on its page)'; fields.append(h); }
      fields.append(fieldUI(f, values[f.key]));
    }
    box.querySelector('#wf-go').onclick = submitWork;
    const cancel = box.querySelector('#wf-cancel');
    if (cancel) cancel.onclick = () => { worksEditing = null; renderWorks(); };
  }

  function fieldUI(f, value) {
    if (f.type === 'parent') {
      const wrap = document.createElement('label');
      wrap.className = 'field'; wrap.dataset.key = f.key;
      const K = WORK_KINDS[worksKind];
      const opts = worksOf(K.parent).map(p => {
        const ctx = contextOf(p);
        return `<option value="${esc(p.dataset.key)}">${esc(p.querySelector(':scope > .w-title')?.textContent.trim() || '')}${ctx ? ' · ' + esc(ctx) : ''}</option>`;
      }).join('');
      wrap.innerHTML = `${esc(f.label)}<select><option value="">Not filed under one</option>${opts}</select>`;
      const s = wrap.querySelector('select');
      // start from: the entry being edited, else the one selected on the page, else the last used
      const fromSel = sel?.closest?.(`[data-work="${K.parent}"]`)?.dataset.key;
      s.value = worksEditing ? (value || '') : (value || fromSel || lastParent[worksKind] || '');
      return wrap;
    }
    const pickers = f.type === 'image' || f.type === 'media';
    // a <label> would send every click inside it to its first control, so
    // fields with an upload button are plain boxes
    const wrap = document.createElement(pickers ? 'div' : 'label');
    wrap.className = 'field'; wrap.dataset.key = f.key;
    const star = f.required ? ' <span class="req">*</span>' : '';
    if (f.type === 'text') wrap.innerHTML = `${esc(f.label)}${star}<input type="text" placeholder="${esc(f.ph || '')}">`;
    if (f.type === 'note' || f.type === 'lines') wrap.innerHTML = `${esc(f.label)}${star}<textarea rows="${f.rows || 5}"></textarea>`;
    if (f.type === 'choice') wrap.innerHTML = `${esc(f.label)}<select>${f.opts.map(([val, name]) => `<option value="${esc(val)}">${esc(name)}</option>`).join('')}</select>`;
    if (f.type === 'color') wrap.innerHTML = `${esc(f.label)}<span class="row"><input type="color"><input type="text" class="hex"></span>`;
    if (pickers) {
      wrap.innerHTML = `${esc(f.label)}${star}<span class="pickrow"><span class="pickprev"></span><select></select></span>
        <span class="row"><button type="button" class="wf-upload">Upload a file…</button><span class="muted wf-up-state"></span>
        <input type="file" hidden accept="${f.type === 'media' ? 'image/*,.stl' : 'image/*'}"></span>`;
      const s = wrap.querySelector('select'), file = wrap.querySelector('input[type=file]'), state = wrap.querySelector('.wf-up-state');
      const prev = wrap.querySelector('.pickprev');
      const showPrev = () => { prev.innerHTML = s.value && !isModel(s.value) ? `<img src="/${esc(s.value)}" alt="">` : (s.value ? '<b>3D</b>' : ''); };
      const fill = async keep => {
        const items = (await api('GET', '/__api/uploads')).filter(it => f.type === 'media' || it.kind === 'image');
        const opts = items.map(it => it.path);
        if (keep && !opts.includes(keep)) opts.unshift(keep);
        s.innerHTML = `<option value="">${f.required ? 'Choose…' : 'None'}</option>` + opts.map(p => `<option value="${esc(p)}">${esc(p.split('/').pop())}${isModel(p) ? ' (3D)' : ''}</option>`).join('');
        s.value = keep || ''; showPrev();
      };
      s.onchange = showPrev;
      wrap.querySelector('.wf-upload').onclick = () => file.click();
      file.onchange = async () => {
        if (!file.files.length) return;
        state.textContent = 'Uploading…';
        const [p] = await upload([...file.files]); file.value = '';
        state.textContent = p ? 'Uploaded.' : '';
        if (p) await fill(p);
      };
      fill(value || '');
      return wrap;
    }
    if (f.type === 'choice') { wrap.querySelector('select').value = value || f.def; return wrap; }
    const input = wrap.querySelector('input, textarea');
    if (f.type === 'color') {
      const [c, hex] = wrap.querySelectorAll('input');
      c.value = hex.value = rgbToHex(value || f.def);
      c.oninput = () => (hex.value = c.value);
      hex.onchange = () => { if (/^#[0-9a-f]{6}$/i.test(hex.value)) c.value = hex.value; };
    } else input.value = value || '';
    return wrap;
  }

  async function submitWork() {
    const K = WORK_KINDS[worksKind], v = { ...($('#wf-fields')._keep || {}) };
    for (const f of K.fields) {
      const w = $(`#wf-fields [data-key="${f.key}"]`);
      const ctl = f.type === 'color' ? w.querySelector('input[type=color]') : w.querySelector('select, textarea, input[type=text]');
      v[f.key] = f.type === 'lines' && f.key === 'text' ? ctl.value : (ctl?.value || '').trim();
      if (f.required && !String(v[f.key]).trim()) { toast(f.label.replace(/\s*\(.*\)$/, '') + ' is needed.', true); ctl?.focus(); return; }
    }
    let list;
    if (K.parent && v.parent) {
      v.parentEl = byKey(K.parent, v.parent);
      list = v.parentEl?.querySelector(':scope > ' + K.inner);
      lastParent[worksKind] = v.parent;
    } else if (K.parent) {
      // not filed under anything: it sits at the top level of the form's library
      let top = K; while (top.parent) top = WORK_KINDS[top.parent];
      list = doc.querySelector(top.list);
      lastParent[worksKind] = '';
    } else list = worksList(worksKind);
    if (!list) { toast(`This page has no place for ${K.label.toLowerCase()}s (${K.inner || K.list}).`, true); return; }
    if (K.children) v.key = worksEditing?.dataset.key || uniqueKey(worksKind, v.title);
    const tpl = doc.createElement('template');
    tpl.innerHTML = await buildWork(worksKind, v);
    const el = tpl.content.firstElementChild;
    if (worksEditing) {
      // it keeps its page, whatever its new title
      const link = worksEditing.querySelector(':scope > .w-link');
      if (link) { link.setAttribute('aria-label', entryName(v)); el.prepend(link); }
      // keep what is inside it (a genre's artists, an album's songs)
      const old = K.children && worksEditing.querySelector(':scope > ' + K.children);
      if (old) el.querySelector(':scope > ' + K.children).replaceWith(old);
      // an artist's new name shows on the sleeves of their albums
      if (worksKind === 'artist') el.querySelectorAll('.albums > .record > .sleeve:not(.has-img) > span').forEach(sp => (sp.textContent = v.title));
      if (K.parent && worksEditing.parentElement !== list) { worksEditing.remove(); list.append(el); }
      else worksEditing.replaceWith(el);
      worksEditing = null; await commitWorks('Saved changes.', el); return;
    }
    if ($('#wf-template')) nextDesign = { el, design: { ...defaultDesign(worksKind), template: $('#wf-template').value } };
    if ($('#wf-where')?.value === 'start') list.prepend(el); else list.append(el);
    await commitWorks(K.label + ' added.', el);
  }

  function initWorksUI() {
    const s = $('#works-form');
    s.innerHTML = '<option value="">Choose an art form…</option>' + FORMS.map(([k, n]) => `<option value="${k}">${n}</option>`).join('');
    s.onchange = async () => {
      if (!s.value) return;
      const ok = await loadPage(`personal/${s.value}.html`);
      if (!ok) s.value = formOfPage() || '';
      worksEditing = null; renderWorks();
    };
  }

  // ======================================================================
  // chrome: tabs, sides, widths, guides
  // ======================================================================
  function openTab(name) {
    $$('.tabs button').forEach(b => b.classList.toggle('on', b.dataset.tab === name));
    $$('.tab').forEach(t => (t.hidden = t.id !== 'tab-' + name));
    if (name === 'images') refreshLibrary();
    if (name === 'theme') { renderTheme(); renderFonts(); }
    if (name === 'code') refreshFiles().then(loadCode);
    if (name === 'works') renderWorks();
  }
  $$('.tabs button').forEach(b => (b.onclick = () => openTab(b.dataset.tab)));
  $$('.topbar [data-side]').forEach(b => (b.onclick = () => { if (doc) { applySide(b.dataset.side); doc.defaultView.scrollTo(0, 0); } }));
  $$('[data-width]').forEach(b => (b.onclick = () => {
    const w = b.dataset.width;
    frame.style.width = w ? w + 'px' : '100%';
    $('#stage').classList.toggle('narrow', !!w);
    $$('[data-width]').forEach(x => x.classList.toggle('on', x === b));
  }));
  $('#guides').onchange = markEmpty;
  $('#gridlines').onchange = showGrid;
  $('#undo').onclick = undo;
  $('#redo').onclick = redo;
  $('#save').onclick = save;
  window.addEventListener('beforeunload', e => { if (dirty || themeDirty || fontDirty) { e.preventDefault(); e.returnValue = ''; } });

  // ======================================================================
  // start
  // ======================================================================
  buildProps();
  buildPalette();
  initWorksUI();
  (async () => {
    try {
      await refreshPages();
      await loadPage('index.html');
    } catch (e) {
      toast('Could not reach the admin server. Start it with _admin/start-admin.bat', true);
    }
  })();
})();
