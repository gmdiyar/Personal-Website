// Notebook behaviour: two sides (General / Personal), collapsible index
// (as in /imperical), mobile drawer, and the margin scroll-spy.

(() => {
  const sides = { general: document.getElementById('general'), personal: document.getElementById('personal') };
  const tabs = [...document.querySelectorAll('.spine [role="tab"]')];
  const menuBtn = document.getElementById('menu-btn');
  const active = () => sides[document.body.dataset.side];

  // ---- choose a side ----
  const setSide = (side, { scroll = true } = {}) => {
    if (!sides[side]) return;
    document.body.dataset.side = side;
    Object.entries(sides).forEach(([k, el]) => (el.hidden = k !== side));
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

  // ---- mobile drawer (acts on the visible side's index) ----
  const closeDrawer = () => {
    document.querySelectorAll('.index.open').forEach(i => i.classList.remove('open'));
    menuBtn.setAttribute('aria-expanded', 'false');
    menuBtn.textContent = 'Index';
  };
  menuBtn.addEventListener('click', () => {
    const idx = active().querySelector('.index');
    const open = idx.classList.toggle('open');
    menuBtn.setAttribute('aria-expanded', String(open));
    menuBtn.textContent = open ? 'Close' : 'Index';
  });
  document.querySelectorAll('.index').forEach(i => i.addEventListener('click', e => {
    if (e.target.closest('a')) closeDrawer();
  }));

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
