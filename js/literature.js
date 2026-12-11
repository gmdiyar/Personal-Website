// The literature browser, built like the music one (js/music.js). The page
// holds the library as nested entries (genre > author > book, see
// personal/literature.html); this shows the genres, then a genre's authors,
// then an author's books (grouped by period or decade). Each book is an entry
// and opens its window (js/notebook.js). A timeline lists every book by
// decade, and era chips narrow what is shown. The place lives in the address
// (#g=…&a=…&era=…&view=…), so Back works.
//
// Movies use the same browser (genre > director > film, personal/movies.html):
// each library names its own kinds below.
(() => {
  const KINDS = [
    { lib: '.film-library', person: 'director', item: 'film', label: 'Film', none: 'No films', flat: 'Directors' },  // no genres: directors come first
  ];
  KINDS.forEach(C => { const lib = document.querySelector(C.lib); if (lib) browse(lib, C); });

  function browse(lib, C) {

  // ---- read the library ----
  const kids = (el, sel) => (el ? [...el.querySelectorAll(':scope > ' + sel)] : []);
  const own = (el, cls) => el.querySelector(`:scope > .${cls}, :scope > * > .${cls}`);
  const txt = (el, cls) => own(el, cls)?.textContent.trim() || '';
  const yearOf = s => { const m = String(s).match(/\d{3,4}/); return m ? +m[0] : null; };
  const decadeOf = y => (y ? Math.floor(y / 10) * 10 + 's' : 'Undated');
  const face = el => {
    const f = el.querySelector(`:scope > .genre-face, :scope > .${C.person}-face`);
    const img = f?.querySelector('img');
    return { color: (f?.style.getPropertyValue('--c') || '').trim(), img: img ? img.getAttribute('src') : '' };
  };
  // a genre's banner: its own banner picture if it has one, else its tile picture
  const banner = g => {
    const b = g.querySelector(':scope > .genre-banner');
    return { banner: b?.querySelector('img')?.getAttribute('src') || '', bannerPos: b?.dataset.pos || '50%' };
  };
  const facts = el => [...el.querySelectorAll(':scope > .w-extra > div')].map(d => [d.querySelector('dt').textContent, d.querySelector('dd').textContent]);
  const note = el => el.querySelector(':scope > .w-note')?.innerHTML || '';
  const slug = s => String(s).toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'x';

  // a flat library (no genres) holds its people directly: read it as one unnamed genre
  const groupsOf = C.flat ? [lib] : kids(lib, '.genre');
  const genres = groupsOf.map((g, gi) => {
    const G = C.flat ? { key: '', title: '', authors: [] }
      : { key: g.dataset.key || slug(txt(g, 'w-title')) + gi, title: txt(g, 'w-title'), ...face(g), ...banner(g), note: note(g), authors: [] };
    G.authors = kids(C.flat ? g : g.querySelector(`:scope > .${C.person}s`), '.' + C.person).map((a, ai) => {
      const A = { key: a.dataset.key || slug(txt(a, 'w-title')) + ai, title: txt(a, 'w-title'), ...face(a), note: note(a), facts: facts(a), genre: G, books: [] };
      A.books = kids(a.querySelector(`:scope > .${C.item}s`), '.' + C.item).map(b => {
        const year = txt(b, 'w-year'), y = yearOf(year);
        return { el: b, title: txt(b, 'w-title'), year, y, decade: decadeOf(y), era: txt(b, 'w-era'), author: A };
      }).sort((p, q) => (p.y ?? 9999) - (q.y ?? 9999));
      return A;
    });
    return G;
  });
  // films (or books) not filed under a person: their person is just the name typed on them
  const looseBooks = [...lib.querySelectorAll(`:scope > .${C.item}`)].map(b => {
    const year = txt(b, 'w-year'), y = yearOf(year);
    return { el: b, title: txt(b, 'w-title'), year, y, decade: decadeOf(y), era: txt(b, 'w-era'), author: { key: '', title: txt(b, 'w-by') }, loose: true };
  }).sort((p, q) => (p.y ?? 9999) - (q.y ?? 9999));
  const allBooks = [...genres.flatMap(g => g.authors.flatMap(a => a.books)), ...looseBooks];

  // ---- the view ----
  lib.hidden = true;
  const view = document.createElement('div');
  view.className = 'music-view lit-view';
  lib.after(view);

  const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const state = () => Object.fromEntries(new URLSearchParams(location.hash.slice(1)));
  const link = st => '#' + new URLSearchParams(Object.entries(st).filter(([, v]) => v)).toString();
  const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
  const inEra = (b, era) => !era || b.decade === era;
  const tile = (f, label) => f.img
    ? `<img src="${esc(f.img)}" alt="" loading="lazy">`
    : `<span class="mono">${esc(label.split(/\s+/).map(w => w[0]).join('').slice(0, 2).toUpperCase())}</span>`;
  const factsHTML = list => list.length ? `<dl class="m-facts">${list.map(([k, v]) => `<div><dt>${esc(k)}</dt><dd>${esc(v)}</dd></div>`).join('')}</dl>` : '';
  const noteHTML = (html, h) => html && html.replace(/<[^>]+>/g, '').trim() ? `<section class="m-note">${h ? `<h3>${h}</h3>` : ''}${html}</section>` : '';
  const range = list => {
    const ys = list.map(b => b.y).filter(Boolean);
    if (!ys.length) return '';
    const lo = Math.min(...ys), hi = Math.max(...ys);
    return lo === hi ? String(lo) : lo + '–' + hi;
  };

  // a book on the page: a copy of its entry, with the author added so its window shows them
  function bookCard(b, showAuthor) {
    const c = b.el.cloneNode(true);
    if (b.loose) {          // it already carries its own name, if any
      c.tabIndex = 0; c.setAttribute('role', 'button'); c.setAttribute('aria-haspopup', 'dialog');
      c.setAttribute('aria-label', C.label + ': ' + b.title);
      return c.outerHTML;
    }
    const by = document.createElement('span');
    by.className = 'w-by'; by.textContent = b.author.title;
    const line = c.querySelector(':scope > .by');
    if (showAuthor && line) { line.prepend(by, document.createTextNode(line.textContent.trim() ? ' · ' : '')); }
    else { by.hidden = true; c.append(by); }
    c.tabIndex = 0; c.setAttribute('role', 'button'); c.setAttribute('aria-haspopup', 'dialog');
    c.setAttribute('aria-label', C.label + ': ' + b.title);
    return c.outerHTML;
  }

  function eraBar(st, books) {
    const decades = [...new Set(books.map(b => b.decade))].sort();
    if (decades.length < 2 && !st.era) return '';
    return `<nav class="m-eras" aria-label="Era">
      <a href="${link({ ...st, era: '' })}" ${!st.era ? 'aria-current="true"' : ''}>All eras</a>
      ${decades.map(d => `<a href="${link({ ...st, era: d })}" ${st.era === d ? 'aria-current="true"' : ''}>${d}</a>`).join('')}
    </nav>`;
  }

  function render() {
    const st = state();
    const timeline = st.view === 'timeline' && (C.flat || !st.g);
    const G = C.flat ? (timeline ? null : genres[0]) : genres.find(g => g.key === st.g);
    const A = G?.authors.find(a => a.key === st.a);
    const crumbs = [`<a href="${link({ era: st.era })}">${timeline ? 'Timeline' : (C.flat || 'Genres')}</a>`];
    if (G && !C.flat) crumbs.push(`<a href="${link({ g: G.key, era: st.era })}">${esc(G.title)}</a>`);
    if (A) crumbs.push(`<span>${esc(A.title)}</span>`);
    let html = `<div class="m-top">
      <nav class="m-crumbs" aria-label="You are here">${crumbs.join('<i>›</i>')}</nav>
      ${(C.flat ? A : G) ? '' : `<nav class="m-modes"><a href="${link({ era: st.era })}" ${timeline ? '' : 'aria-current="true"'}>${C.flat ? 'By ' + C.person : 'By genre'}</a><a href="${link({ view: 'timeline' })}" ${timeline ? 'aria-current="true"' : ''}>Timeline</a></nav>`}
    </div>`;

    if (A) {                       // an author's books, grouped by period or decade
      const books = A.books.filter(b => inEra(b, st.era));
      const byEra = A.books.some(b => b.era);
      const groups = new Map();
      books.forEach(b => { const k = byEra ? (b.era || 'Other') : b.decade; groups.set(k, [...(groups.get(k) || []), b]); });
      html += `<header class="m-hero">
          <div class="m-face">${tile(A, A.title)}</div>
          <div><h2>${esc(A.title)}</h2>${factsHTML(A.facts)}${noteHTML(A.note)}</div>
        </header>
        ${eraBar({ g: G.key, a: A.key, era: st.era }, A.books)}
        ${[...groups].map(([k, list]) => `${byEra ? `<h3 class="m-head">${esc(k)}</h3>` : ''}
          <div class="shelf">${list.map(b => bookCard(b, false)).join('')}</div>`).join('')}`;
    } else if (G) {                // a genre's authors
      const authors = G.authors.filter(a => a.books.some(b => inEra(b, st.era)) || (!st.era && !a.books.length));
      if (!C.flat) html += `<header class="m-hero m-hero-genre${G.banner || G.img ? ' has-img' : ''}" style="--c: ${esc(G.color || '#134a30')}">
          ${G.banner || G.img ? `<img class="m-banner" src="${esc(G.banner || G.img)}" alt="" style="object-position: 50% ${esc(G.banner ? G.bannerPos : '50%')}">` : ''}<div><h2>${esc(G.title)}</h2></div>
        </header>
        ${noteHTML(G.note)}`;
      html += `
        ${eraBar({ g: G.key, era: st.era }, G.authors.flatMap(a => a.books))}
        <div class="m-artists">${authors.map(a => {
          return `<a class="m-artist" href="${link({ g: G.key, a: a.key, era: st.era })}">
            <span class="m-face">${tile(a, a.title)}</span><span class="m-name">${esc(a.title)}</span>
</a>`;
        }).join('')}</div>`;
      // in a flat library, the films not filed under anyone follow the people
      const loose = C.flat ? looseBooks.filter(b => inEra(b, st.era)) : [];
      if (loose.length) html += `<div class="shelf m-loose">${loose.map(b => bookCard(b, true)).join('')}</div>`;
    } else if (timeline) {         // every book, by decade
      const groups = new Map();
      allBooks.slice().sort((p, q) => (p.y ?? 9999) - (q.y ?? 9999)).forEach(b => groups.set(b.decade, [...(groups.get(b.decade) || []), b]));
      html += [...groups].map(([d, list]) => `<section class="m-decade"><h3 class="m-head">${esc(d)}</h3>
        <div class="shelf">${list.map(b => bookCard(b, true)).join('')}</div></section>`).join('') || `<p class="m-empty">${C.none} yet.</p>`;
    } else {                       // the genres
      const shown = genres.filter(g => !st.era || g.authors.some(a => a.books.some(b => inEra(b, st.era))));
      html += `${eraBar({ era: st.era }, allBooks)}
        <div class="m-genres">${shown.map(g => {
          return `<a class="m-genre" href="${link({ g: g.key, era: st.era })}" style="--c: ${esc(g.color || '#134a30')}">
            ${g.img ? `<img src="${esc(g.img)}" alt="" loading="lazy">` : ''}
            <span class="m-name">${esc(g.title)}</span></a>`;
        }).join('') || '<p class="m-empty">Nothing from this era yet.</p>'}</div>`;
    }
    view.innerHTML = html;
  }

  render();
  window.addEventListener('hashchange', () => {
    render();
    const top = view.getBoundingClientRect().top + scrollY - 90;
    if (scrollY > top) window.scrollTo({ top, behavior: 'instant' });
  });
  }
})();
