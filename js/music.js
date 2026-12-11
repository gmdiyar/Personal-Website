// The music browser. The page holds the library as nested entries
// (genre > artist > album > song, see personal/music.html); this turns it
// into a browser: genres, then a genre's artists, then an artist's albums
// (grouped by era), then an album's songs. Each song is an entry like any
// other and opens its window (js/notebook.js). A timeline lists albums by
// decade, and era chips narrow the genres, artists and albums shown.
// Where you are lives in the address (#g=…&a=…&r=…&era=…&view=…), so Back works.
(() => {
  const lib = document.querySelector('.music-library');
  if (!lib) return;

  // ---- read the library ----
  const kids = (el, sel) => [...el.querySelectorAll(':scope > ' + sel + ', :scope > * > ' + sel)];
  const own = (el, cls) => el.querySelector(`:scope > .${cls}, :scope > * > .${cls}`);
  const txt = (el, cls) => own(el, cls)?.textContent.trim() || '';
  const yearOf = s => { const m = String(s).match(/\d{4}/); return m ? +m[0] : null; };
  const decadeOf = y => (y ? Math.floor(y / 10) * 10 + 's' : 'Undated');
  const face = el => {
    const f = el.querySelector(':scope > .genre-face, :scope > .artist-face, :scope > .sleeve, :scope > .cover');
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

  const top = sel => [...lib.querySelectorAll(':scope > ' + sel)];   // entries not filed under anything
  const readAlbum = (r, ri, A) => {
    const year = txt(r, 'w-year'), y = yearOf(year);
    return { key: r.dataset.key || slug(txt(r, 'w-title')) + ri, el: r, title: txt(r, 'w-title'), year, y, decade: decadeOf(y), era: txt(r, 'w-era'),
      ...face(r), note: note(r), facts: facts(r), artist: A, songs: [...r.querySelectorAll(':scope > .songs > .song')] };
  };
  const readArtist = (a, ai, G) => {
    const A = { key: a.dataset.key || slug(txt(a, 'w-title')) + ai, title: txt(a, 'w-title'), ...face(a), note: note(a), facts: facts(a), genre: G, albums: [] };
    A.albums = kids(own(a, 'albums') || a, '.record').map((r, ri) => readAlbum(r, ri, A)).sort((p, q) => (p.y ?? 9999) - (q.y ?? 9999));
    return A;
  };
  const genres = kids(lib, '.genre').map((g, gi) => {
    const G = { key: g.dataset.key || slug(txt(g, 'w-title')) + gi, title: txt(g, 'w-title'), ...face(g), ...banner(g), note: note(g), artists: [] };
    G.artists = kids(own(g, 'artists') || g, '.artist').map((a, ai) => readArtist(a, ai, G));
    return G;
  });
  const looseArtists = top('.artist').map((a, ai) => readArtist(a, 'l' + ai, null));
  // an album with no artist entry: its artist is just the name typed on it (if any)
  const looseAlbums = top('.record').map((r, ri) => readAlbum(r, 'l' + ri, { key: '', title: txt(r, 'w-by'), genre: null }));
  const looseSongs = top('.song');
  const allArtists = [...genres.flatMap(g => g.artists), ...looseArtists];
  const allAlbums = [...allArtists.flatMap(a => a.albums), ...looseAlbums];
  // the address of an album or artist, wherever it is filed
  const albumLink = (al, st = {}) => link({ ...st, g: al.artist.genre?.key, a: al.artist.key, r: al.key });

  // ---- the view ----
  lib.hidden = true;
  const view = document.createElement('div');
  view.className = 'music-view';
  lib.after(view);

  const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const state = () => Object.fromEntries(new URLSearchParams(location.hash.slice(1)));
  const link = (st) => '#' + new URLSearchParams(Object.entries(st).filter(([, v]) => v)).toString();
  const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
  const inEra = (al, era) => !era || al.decade === era;
  const tile = (f, label) => f.img
    ? `<img src="${esc(f.img)}" alt="" loading="lazy">`
    : `<span class="mono">${esc(label.split(/\s+/).map(w => w[0]).join('').slice(0, 2).toUpperCase())}</span>`;
  const sleeve = al => al.img
    ? `<div class="sleeve has-img"><img src="${esc(al.img)}" alt="" loading="lazy"></div>`
    : `<div class="sleeve" style="--c: ${esc(al.color || '#1f3a5f')}"><b>${esc(al.title)}</b><span>${esc(al.artist.title)}</span></div>`;
  const albumCard = (al, st, showArtist) => `
    <a class="m-album" href="${albumLink(al, st)}">
      <span class="record">${sleeve(al)}</span>
      <span class="m-name">${esc(al.title)}</span>
      <span class="m-sub">${esc([showArtist && al.artist.title, al.year].filter(Boolean).join(' · '))}</span>
    </a>`;
  const factsHTML = list => list.length ? `<dl class="m-facts">${list.map(([k, v]) => `<div><dt>${esc(k)}</dt><dd>${esc(v)}</dd></div>`).join('')}</dl>` : '';
  const noteHTML = (html, h) => html && html.replace(/<[^>]+>/g, '').trim() ? `<section class="m-note">${h ? `<h3>${h}</h3>` : ''}${html}</section>` : '';

  function eraBar(st, albums) {
    const decades = [...new Set(albums.map(a => a.decade))].sort();
    if (decades.length < 2 && !st.era) return '';
    return `<nav class="m-eras" aria-label="Era">
      <a href="${link({ ...st, era: '' })}" ${!st.era ? 'aria-current="true"' : ''}>All eras</a>
      ${decades.map(d => `<a href="${link({ ...st, era: d })}" ${st.era === d ? 'aria-current="true"' : ''}>${d}</a>`).join('')}
    </nav>`;
  }

  function render() {
    const st = state();
    const R = st.r ? allAlbums.find(r => r.key === st.r) : null;
    const A = R ? (R.artist.key ? R.artist : null) : (st.a ? allArtists.find(a => a.key === st.a) : null);
    const G = A ? A.genre : (st.g ? genres.find(g => g.key === st.g) : null);
    const timeline = st.view === 'timeline' && !G && !A && !R;
    const crumbs = [`<a href="${link({ era: st.era })}">${timeline ? 'Timeline' : 'Genres'}</a>`];
    if (G) crumbs.push(`<a href="${link({ g: G.key, era: st.era })}">${esc(G.title)}</a>`);
    if (A) crumbs.push(`<a href="${link({ g: G?.key, a: A.key, era: st.era })}">${esc(A.title)}</a>`);
    if (R) crumbs.push(`<span>${esc(R.title)}</span>`);
    let html = `<div class="m-top">
      <nav class="m-crumbs" aria-label="You are here">${crumbs.join('<i>›</i>')}</nav>
      ${G || A || R ? '' : `<nav class="m-modes"><a href="${link({ era: st.era })}" ${timeline ? '' : 'aria-current="true"'}>By genre</a><a href="${link({ view: 'timeline' })}" ${timeline ? 'aria-current="true"' : ''}>Timeline</a></nav>`}
    </div>`;

    if (R) {                       // an album and its songs
      const songs = R.songs.map((s, i) => songRow(s, R, i)).join('');
      html += `<article class="m-album-page">
        <div class="m-album-art record">${sleeve(R)}</div>
        <div class="m-album-text">
          ${R.era ? `<div class="m-kind">${esc(R.era)}</div>` : ''}
          <h2>${esc(R.title)}</h2>
          <div class="m-by">${A ? `<a href="${link({ g: G?.key, a: A.key, era: st.era })}">${esc(A.title)}</a>` : esc(R.artist.title)}${R.year ? (R.artist.title ? ' · ' : '') + esc(R.year) : ''}</div>
          ${factsHTML(R.facts)}
          ${noteHTML(R.note, 'Commentary')}
        </div>
      </article>
      ${songs ? `<ol class="m-songs">${songs}</ol>` : ''}`;
    } else if (A) {                // an artist's albums, grouped by era or decade
      const albums = A.albums.filter(al => inEra(al, st.era));
      const byEra = A.albums.some(al => al.era);
      const groups = new Map();
      albums.forEach(al => { const k = byEra ? (al.era || 'Other') : al.decade; groups.set(k, [...(groups.get(k) || []), al]); });
      html += `<header class="m-hero">
          <div class="m-face">${tile(A, A.title)}</div>
          <div><h2>${esc(A.title)}</h2>${factsHTML(A.facts)}${noteHTML(A.note)}</div>
        </header>
        ${eraBar({ g: G?.key, a: A.key, era: st.era }, A.albums)}
        ${[...groups].map(([k, list]) => `${byEra ? `<h3 class="m-head">${esc(k)}</h3>` : ''}
          <div class="m-albums">${list.map(al => albumCard(al, { era: st.era }, false)).join('')}</div>`).join('')}`;
    } else if (G) {                // a genre's artists
      const artists = G.artists.filter(a => a.albums.some(al => inEra(al, st.era)) || (!st.era && !a.albums.length));
      html += `<header class="m-hero m-hero-genre${G.banner || G.img ? ' has-img' : ''}" style="--c: ${esc(G.color || '#134a30')}">
          ${G.banner || G.img ? `<img class="m-banner" src="${esc(G.banner || G.img)}" alt="" style="object-position: 50% ${esc(G.banner ? G.bannerPos : '50%')}">` : ''}<div><h2>${esc(G.title)}</h2></div>
        </header>
        ${noteHTML(G.note)}
        ${eraBar({ g: G.key, era: st.era }, G.artists.flatMap(a => a.albums))}
        <div class="m-artists">${artists.map(a => {
          return `<a class="m-artist" href="${link({ g: G.key, a: a.key, era: st.era })}">
            <span class="m-face">${tile(a, a.title)}</span><span class="m-name">${esc(a.title)}</span>
</a>`;
        }).join('')}</div>`;
    } else if (timeline) {         // every album, by decade
      const groups = new Map();
      allAlbums.slice().sort((p, q) => (p.y ?? 9999) - (q.y ?? 9999)).forEach(al => groups.set(al.decade, [...(groups.get(al.decade) || []), al]));
      html += [...groups].map(([d, list]) => `<section class="m-decade"><h3 class="m-head">${esc(d)}</h3>
        <div class="m-albums">${list.map(al => albumCard(al, {}, true)).join('')}</div></section>`).join('') || '<p class="m-empty">No albums yet.</p>';
    } else {                       // the genres
      const shown = genres.filter(g => !st.era || g.artists.some(a => a.albums.some(al => inEra(al, st.era))));
      html += `${eraBar({ era: st.era }, allAlbums)}
        <div class="m-genres">${shown.map(g => {
          return `<a class="m-genre" href="${link({ g: g.key, era: st.era })}" style="--c: ${esc(g.color || '#134a30')}">
            ${g.img ? `<img src="${esc(g.img)}" alt="" loading="lazy">` : ''}
            <span class="m-name">${esc(g.title)}</span></a>`;
        }).join('')}</div>`;
      const loose = looseArtists.filter(a => !st.era || a.albums.some(al => inEra(al, st.era)) || !a.albums.length);
      if (loose.length) html += `<div class="m-artists">${loose.map(a => `<a class="m-artist" href="${link({ a: a.key, era: st.era })}">
            <span class="m-face">${tile(a, a.title)}</span><span class="m-name">${esc(a.title)}</span></a>`).join('')}</div>`;
      // every album, laid out like the art gallery: cover, then title, artist and year
      const albums = allAlbums.filter(al => inEra(al, st.era));
      if (albums.length) html += `<div class="m-gallery">${albums.map(al => `
        <a class="m-plate" href="${albumLink(al)}">
          <span class="record">${sleeve(al)}</span>
          <span class="m-cap"><i>${esc(al.title)}</i>${al.artist.title ? ', ' + esc(al.artist.title) : ''}${al.year ? ', ' + esc(al.year) : ''}</span>
        </a>`).join('')}</div>`;
      if (looseSongs.length && !st.era) html += `<ol class="m-songs">${looseSongs.map((s, i) => songRow(s, null, i)).join('')}</ol>`;
    }
    view.innerHTML = html;
    view.querySelectorAll('.m-songs .work').forEach(w => {
      w.tabIndex = 0; w.setAttribute('role', 'button'); w.setAttribute('aria-haspopup', 'dialog');
      w.setAttribute('aria-label', 'Song: ' + (w.querySelector('.w-title')?.textContent || ''));
    });
  }

  // a song row: a copy of the song's entry, with the artist, year and album
  // added so its window shows them
  function songRow(s, R, i) {
    const c = s.cloneNode(true);
    c.removeAttribute('id');
    const extra = c.querySelector(':scope > .w-extra') || Object.assign(document.createElement('dl'), { className: 'w-extra' });
    extra.hidden = true;
    const length = extra.querySelector('.w-length')?.textContent.trim() || '';
    const album = document.createElement('div');
    album.innerHTML = '<dt>Album</dt><dd></dd>'; album.lastChild.textContent = R?.title || '';
    if (R) extra.prepend(album);
    if (!extra.isConnected || extra.parentNode !== c) c.append(extra);
    const t = c.querySelector('.w-title');
    const hid = (cls, v) => { if (!v || c.querySelector('.' + cls)) return; const sp = document.createElement('span'); sp.className = cls; sp.hidden = true; sp.textContent = v; c.append(sp); };
    if (R) { hid('w-by', R.artist.title); hid('w-year', R.year); }
    const hasNote = c.querySelector('.w-note')?.textContent.trim();
    return `<li class="${c.className}" data-work="song">
      <span class="m-song">${t ? t.outerHTML : ''}${hasNote ? '<span class="m-has-note" title="Has commentary">✎</span>' : ''}</span>
      <span class="m-len">${esc(length)}</span>
      ${[...c.children].filter(x => x !== t).map(x => x.outerHTML).join('')}
    </li>`;
  }

  // an album's cover art opens full screen with zoom
  view.addEventListener('click', e => {
    const pic = e.target.closest('.m-album-art img');
    if (pic) document.dispatchEvent(new CustomEvent('work:zoom', { detail: { pic } }));
  });

  render();
  window.addEventListener('hashchange', () => {
    render();
    const top = view.getBoundingClientRect().top + scrollY - 90;
    if (scrollY > top) window.scrollTo({ top, behavior: 'instant' });
  });
})();
