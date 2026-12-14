# Archived: Music

Taken off the site on 2026-12-13. GitHub Pages does not publish folders that
start with "_". Its pictures are still in `assets/`.

To bring it back:

1. Move `personal/music.html`, `personal/music/` and `js/music.js` back to the same places in the site.
2. Add its link to the menu (`<nav class="index">`) of every page in `personal/`.
   In the pages one folder deeper, the address starts with `../`.
   The menus in the archived pages also need to match the rest of the site.

       <a class="index-item" href="music.html">Music</a>

3. Add its pillar to `<nav class="pillars">` in `index.html`:

       <a class="pillar" href="personal/music.html"><img src="assets/uploads/Still-Life-Violin-and-Music.jpg" alt="" style="object-position: 40.7% 61%;"><span class="pillar-name">Music</span></a>

4. List it again in `FORMS` in `_admin/editor.js`.
5. Match the `?v=` numbers of the styles and scripts to the other pages.
