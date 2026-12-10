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
