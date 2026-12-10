// The Lab: filter and search the register, build each report's contents
// from its section headings, and put a Copy button on code and terminal blocks.

(() => {
  // ---- the register: filter by kind, search by any text ----
  const reg = document.querySelector('.lab-register');
  if (reg) {
    const rows = [...reg.querySelectorAll('tbody tr')].filter(r => r.querySelector('td a'));
    const search = document.getElementById('lab-search');
    const filters = document.getElementById('lab-filters');
    const empty = document.getElementById('lab-none');
    let kind = '';
    const kindOf = r => (r.querySelector('td.kind')?.textContent || '').trim();
    const apply = () => {
      const q = (search?.value || '').trim().toLowerCase();
      let shown = 0;
      rows.forEach(r => {
        const ok = (!kind || kindOf(r) === kind) && (!q || r.textContent.toLowerCase().includes(q));
        r.hidden = !ok; if (ok) shown++;
      });
      if (empty) empty.hidden = shown > 0 || !rows.length;
    };
    const kinds = [...new Set(rows.map(kindOf).filter(Boolean))].sort();
    if (filters && kinds.length > 1) {
      ['', ...kinds].forEach(k => {
        const b = document.createElement('button');
        b.type = 'button'; b.textContent = k || 'All'; b.setAttribute('aria-pressed', String(!k));
        b.onclick = () => {
          kind = k;
          filters.querySelectorAll('button').forEach(x => x.setAttribute('aria-pressed', String(x === b)));
          apply();
        };
        filters.append(b);
      });
    }
    search?.addEventListener('input', apply);
    apply();
  }

  // ---- a report: contents from the section headings ----
  const list = document.querySelector('[data-lab-contents]');
  if (list) {
    const heads = [...document.querySelectorAll('.lab-report .section > header h2')];
    list.innerHTML = '';
    heads.forEach((h, i) => {
      const sec = h.closest('.section');
      if (!sec.id) sec.id = 's-' + (h.textContent.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || i + 1);
      const li = document.createElement('li');
      const a = document.createElement('a');
      a.href = '#' + sec.id; a.textContent = h.textContent.trim();
      li.append(a); list.append(li);
    });
  }

  // ---- copy buttons on code and terminal blocks ----
  document.querySelectorAll('.lab-report pre').forEach(pre => {
    if (!navigator.clipboard) return;
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'copy'; b.textContent = 'Copy';
    b.onclick = async () => {
      const text = [...pre.childNodes].filter(n => !(n.nodeType === 1 && n.classList.contains('copy'))).map(n => n.textContent).join('');
      try { await navigator.clipboard.writeText(text.replace(/^\$ /gm, '')); b.textContent = 'Copied'; }
      catch { b.textContent = 'Failed'; }
      setTimeout(() => (b.textContent = 'Copy'), 1400);
    };
    pre.style.position = 'relative';
    pre.append(b);
  });
})();
