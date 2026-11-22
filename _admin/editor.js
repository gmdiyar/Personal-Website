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
  let moveMode = false;
  let justMoved = false;
  let replacing = false;     // next library click swaps the selected image
  let dirty = false;
  let themeDirty = false;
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
    a, button { cursor: default; }
    .admin-hover { outline: 1px dashed #2563eb !important; outline-offset: -1px !important; }
    .admin-sel { outline: 2px solid #2563eb !important; outline-offset: -2px !important; }
    [contenteditable="true"] { outline: 2px solid #d97706 !important; outline-offset: 2px !important; cursor: text !important; }
    .admin-empty {
      min-height: 30px; outline: 1px dashed #9ca3af !important; outline-offset: -1px;
      background-image: repeating-linear-gradient(45deg, rgba(37,99,235,.06) 0 8px, transparent 8px 16px) !important;
    }
    body.admin-moving, body.admin-moving * { cursor: move !important; user-select: none !important; }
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
    const s = $('#status'), d = dirty || themeDirty;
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
    doc.defaultView.scrollTo(0, scrollY);
  }

  async function loadPage(path) {
    if ((dirty || themeDirty) && !confirm('Discard unsaved changes?')) { $('#page-select').value = page; return false; }
    const { exists, text } = await api('GET', '/__api/file?path=' + encodeURIComponent(path));
    if (!exists) { toast('Page not found: ' + path, true); return false; }
    page = path; pageDepth = path.split('/').length - 1;
    originalSide = new DOMParser().parseFromString(text, 'text/html').body.getAttribute('data-side');
    viewSide = originalSide === 'personal' ? 'personal' : 'general';
    await renderDoc(text);
    await loadTheme();
    past = [snapshot()]; future = [];
    themeDirty = false; setDirty(false);
    $('#page-select').value = path;
    $('#view-live').href = '/' + path;
    return true;
  }

  function cleanTree(root) {
    root.querySelectorAll('[data-admin]').forEach(n => n.remove());
    root.querySelectorAll('stl-viewer').forEach(v => { v.innerHTML = ''; });
    for (const el of [root, ...root.querySelectorAll('*')]) {
      el.classList.remove('admin-sel', 'admin-hover', 'admin-empty', 'admin-moving');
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

  async function save() {
    if (editing) finishEdit();
    try {
      if (themeDirty) {
        ensureThemeLink();
        await writeFile('css/theme.css', themeCSS());
        themeDirty = false;
      }
      if (dirty) await writeFile(page, serialize());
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

  function record() {
    past.push(snapshot());
    if (past.length > 150) past.shift();
    future = [];
    markEmpty();
    setDirty(true);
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
    sel = null; hoverEl = null;
    markEmpty(); renderInspector(); fillPageTab();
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
    return t.closest('stl-viewer') || t.closest('svg') || t;
  }

  function hover(el) {
    if (hoverEl) hoverEl.classList.remove('admin-hover');
    hoverEl = el && el !== doc.body && el !== sel ? el : null;
    if (hoverEl) hoverEl.classList.add('admin-hover');
  }

  function select(el) {
    if (editing && editing !== el) finishEdit();
    if (sel) sel.classList.remove('admin-sel');
    sel = el && el !== doc.documentElement ? el : null;
    if (sel) { sel.classList.remove('admin-hover'); sel.classList.add('admin-sel'); }
    renderInspector();
  }

  function startEdit(el) {
    if (!el || VOID.test(el.tagName) || el.tagName === 'svg' || el === doc.body) return;
    if (editing && editing !== el) finishEdit();
    select(el);
    editing = el; editStart = el.innerHTML;
    el.setAttribute('contenteditable', 'true');
    el.focus();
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
    doc.addEventListener('mouseover', e => { if (!drag) hover(pick(e.target)); });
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
    doc.addEventListener('mousedown', onDragStart, true);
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

  // drag to place
  let drag = null;
  function onDragStart(e) {
    if (!moveMode || !sel || !sel.contains(e.target) || editing || e.button !== 0) return;
    e.preventDefault();
    const cs = doc.defaultView.getComputedStyle(sel);
    if (cs.position === 'static') sel.style.position = 'relative';
    drag = { x: e.clientX, y: e.clientY, l: parseFloat(sel.style.left) || 0, t: parseFloat(sel.style.top) || 0, moved: false };
    doc.body.classList.add('admin-moving');
    const mm = ev => {
      const dx = ev.clientX - drag.x, dy = ev.clientY - drag.y;
      if (Math.abs(dx) + Math.abs(dy) > 2) drag.moved = true;
      sel.style.left = Math.round(drag.l + dx) + 'px';
      sel.style.top = Math.round(drag.t + dy) + 'px';
    };
    const mu = () => {
      doc.removeEventListener('mousemove', mm); doc.removeEventListener('mouseup', mu);
      doc.body.classList.remove('admin-moving');
      if (drag.moved) { justMoved = true; record(); renderInspector(); }
      drag = null;
    };
    doc.addEventListener('mousemove', mm); doc.addEventListener('mouseup', mu);
  }

  function onKey(e) {
    const mod = e.ctrlKey || e.metaKey;
    const k = e.key.toLowerCase();
    if (mod && k === 's') { e.preventDefault(); save(); return; }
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
    return root.querySelector('.column') || root.querySelector('main') || root;
  }

  function insertHTML(html, where, anchor, doRecord = true) {
    const tpl = doc.createElement('template');
    tpl.innerHTML = html.trim();
    const nodes = [...tpl.content.childNodes];
    const first = nodes.find(n => n.nodeType === 1);
    anchor = anchor || sel;
    if (!anchor || anchor === doc.body) { anchor = defaultContainer(); where = 'last'; }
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
  function cutSel() { if (!sel || sel === doc.body) return; clip = outer(sel); const s = sel; select(null); s.remove(); record(); toast('Cut. Select a spot, then paste.'); }
  function paste(where) { if (clip) insertHTML(clip, where); }
  function delSel() {
    if (!sel || sel === doc.body) return;
    const next = sel.nextElementSibling || sel.previousElementSibling || (sel.parentElement !== doc.body ? sel.parentElement : null);
    const s = sel; select(null); s.remove(); record(); if (next) select(next);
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
        inp.addEventListener('change', () => { record(); refreshRawStyle(); });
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
    if (/^(FIGURE|PICTURE|A|DIV)$/.test(sel.tagName)) { const imgs = sel.querySelectorAll('img'); if (imgs.length === 1) return imgs[0]; }
    return null;
  }

  function renderInspector() {
    $('#no-sel').hidden = !!sel;
    $('#sel-ui').hidden = !sel;
    $('#paste-row').hidden = !clip;
    $('#move-mode').classList.toggle('on', moveMode);
    if (!sel) return;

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
    $('#img-box').hidden = !img;
    if (img) $('#img-alt').value = img.getAttribute('alt') || '';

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
  function replaceImage() { replacing = true; openTab('images'); toast('Pick or upload an image to swap it in.'); }

  $('#move-mode').onclick = () => { moveMode = !moveMode; renderInspector(); toast(moveMode ? 'Drag the selected element to place it.' : 'Drag mode off.'); };
  $('#reset-pos').onclick = () => {
    if (!sel) return;
    ['left', 'top'].forEach(p => sel.style.removeProperty(p));
    if (sel.style.position === 'relative') sel.style.removeProperty('position');
    record(); renderInspector();
  };
  $$('[data-float]').forEach(b => (b.onclick = () => {
    if (!sel) return;
    const f = b.dataset.float;
    if (f === 'none') { sel.style.removeProperty('float'); sel.style.removeProperty('margin'); }
    else {
      sel.style.float = f;
      sel.style.margin = f === 'left' ? '4px 24px 12px 0' : '4px 0 12px 24px';
      if (!sel.style.width) sel.style.width = '40%';
    }
    record(); renderInspector();
  }));
  $('[data-align="center"]').onclick = () => {
    if (!sel) return;
    sel.style.removeProperty('float');
    if (doc.defaultView.getComputedStyle(sel).display.startsWith('inline')) sel.style.display = 'block';
    sel.style.marginLeft = 'auto'; sel.style.marginRight = 'auto';
    record(); renderInspector();
  };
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
  const PALETTE = [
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
      ['Index entry (left column)', () => '<button class="index-item" aria-expanded="false"><span class="num">I</span>Subject<span class="caret">▸</span></button><div class="sub"><a href="#"><span class="n">1.1</span>Section</a></div><div class="dash thin"></div>'],
    ]],
    ['Works (Personal)', [
      ['Work in a list', () => '<li><i>Title</i><span>year</span></li>'],
      ['Form tile', () => '<div class="form"><h3>Form</h3><ol><li><i>Title</i><span>year</span></li></ol></div>'],
      ['Poem', () => '<div class="verse"><div class="ttl">Title</div><div class="by">AUTHOR</div><ol><li>First line</li><li>Second line</li><li class="stanza">New stanza</li></ol></div>'],
      ['Commentary notes', () => '<ol class="glosses"><li><b>1 · l. 1</b><span>Note.</span></li></ol>'],
      ['Gallery grid', () => '<div class="gallery"></div>'],
      ['Sculptures grid', () => '<div class="sculptures"></div>'],
    ]],
    ['Media', [
      ['Image…', 'image'],
      ['3D model (.stl)…', 'image'],
      ['Video (YouTube or file URL)', 'video'],
      ['Custom HTML', () => '<div>Custom HTML</div>', 'html'],
    ]],
  ];
  function buildPalette() {
    const host = $('#palette');
    for (const [group, items] of PALETTE) {
      const h = document.createElement('h4'); h.textContent = group; host.append(h);
      const box = document.createElement('div'); box.className = 'blocks'; host.append(box);
      for (const [name, make, after] of items) {
        const b = document.createElement('button'); b.textContent = name; box.append(b);
        b.onclick = () => {
          if (!doc) return;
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
      replacing = false; record(); select(target); toast('Image replaced.');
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
  };

  // ======================================================================
  // page settings, new pages
  // ======================================================================
  function fillPageTab() {
    if (!doc) return;
    $('#pg-title').value = doc.querySelector('title')?.textContent || '';
    $('#pg-desc').value = doc.querySelector('meta[name="description"]')?.getAttribute('content') || '';
    $('#pg-lang').value = doc.documentElement.getAttribute('lang') || '';
  }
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
    $('#page-select').innerHTML = pages.map(p => `<option value="${esc(p)}">${esc(p)}</option>`).join('');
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
    if (f === page && (dirty || themeDirty) && !confirm('This replaces the unsaved visual changes on this page. Continue?')) return;
    try {
      await writeFile(f, $('#code-text').value);
      toast('Saved ' + f);
      if (f === page) { dirty = false; themeDirty = false; await loadPage(page); }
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
  // chrome: tabs, sides, widths, guides
  // ======================================================================
  function openTab(name) {
    $$('.tabs button').forEach(b => b.classList.toggle('on', b.dataset.tab === name));
    $$('.tab').forEach(t => (t.hidden = t.id !== 'tab-' + name));
    if (name === 'images') refreshLibrary();
    if (name === 'theme') renderTheme();
    if (name === 'code') refreshFiles().then(loadCode);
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
  $('#undo').onclick = undo;
  $('#redo').onclick = redo;
  $('#save').onclick = save;
  window.addEventListener('beforeunload', e => { if (dirty || themeDirty) { e.preventDefault(); e.returnValue = ''; } });

  // ======================================================================
  // start
  // ======================================================================
  buildProps();
  buildPalette();
  (async () => {
    try {
      await refreshPages();
      await loadPage('index.html');
    } catch (e) {
      toast('Could not reach the admin server. Start it with _admin/start-admin.bat', true);
    }
  })();
})();
