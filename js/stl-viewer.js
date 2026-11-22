// <stl-viewer src="assets/uploads/model.stl"></stl-viewer>
//
// Shows an STL model in 3D. Drag to turn it, click then scroll to zoom.
// The model only downloads when it scrolls into view, one model at a time.
// If a compact "model.web.bin" sits next to "model.stl" (the admin makes one
// on upload: _admin/stlweb.py) that is loaded instead: about a third of the
// size and ready to draw, which matters a lot on phones.
//
// Optional attributes:
//   color="#e9e5dc"   model colour (default: --model-color, else warm marble)
//   up="z" | "y"      which axis is "up" in the file (default z, usual for STL)
//   spin="off"        don't turn slowly on its own
//
// Lighting (all optional, default is golden hour; visitors can also try presets from the sun button):
//   light-color="#ffb46e"   colour of the sun
//   light-intensity="2.6"   brightness of the sun (0-6)
//   light-direction="270"   compass direction the sun comes from, in degrees
//   light-height="12"       how high the sun is, in degrees above the floor
//   ambient="0.45"          soft sky light filling the shadows (0-2)
//   shadow="0.34"           darkness of the shadow on the floor (0-1)
//
// three.js is loaded from a CDN the first time a model is shown.

const THREE_URL = 'https://cdn.jsdelivr.net/npm/three@0.160.0/build/three.module.min.js';
let threePromise;
const loadThree = () => (threePromise ??= import(THREE_URL));
const reduceMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const smallDevice = () => window.matchMedia('(max-width: 820px), (pointer: coarse)').matches;
let loadQueue = Promise.resolve();   // models load one after another, not all at once

// default: golden hour (low, warm sun)
export const LIGHT_DEFAULTS = { color: '#ffb46e', intensity: 2.6, direction: 270, height: 12, ambient: 0.45, shadow: 0.34 };
export const LIGHT_PRESETS = {
  Daylight:      { color: '#ffefd8', intensity: 2.7, direction: 295, height: 41, ambient: 0.7,  shadow: 0.26 },
  'Golden hour': { color: '#ffb46e', intensity: 2.6, direction: 270, height: 12, ambient: 0.45, shadow: 0.34 },
  Overcast:      { color: '#eef2f7', intensity: 0.9, direction: 300, height: 70, ambient: 1.45, shadow: 0.1 },
  Studio:        { color: '#ffffff', intensity: 3.4, direction: 315, height: 35, ambient: 0.25, shadow: 0.38 },
  Moonlight:     { color: '#a9bcff', intensity: 1.1, direction: 240, height: 30, ambient: 0.22, shadow: 0.3 },
};
const ATTR = { color: 'light-color', intensity: 'light-intensity', direction: 'light-direction', height: 'light-height', ambient: 'ambient', shadow: 'shadow' };
const ICONS = {
  light: '<svg viewBox="0 0 16 16"><circle cx="8" cy="8" r="3"/><path d="M8 1v2M8 13v2M1 8h2M13 8h2M3 3l1.4 1.4M11.6 11.6L13 13M3 13l1.4-1.4M11.6 4.4L13 3"/></svg>',
  spin:  '<svg viewBox="0 0 16 16"><path d="M13.5 8a5.5 5.5 0 1 1-1.6-3.9"/><path d="M12.5 1.5v3h-3"/></svg>',
  reset: '<svg viewBox="0 0 16 16"><path d="M2.5 8a5.5 5.5 0 1 0 1.6-3.9"/><path d="M3.5 1.5v3h3"/><circle cx="8" cy="8" r="1"/></svg>',
  full:  '<svg viewBox="0 0 16 16"><path d="M2 6V2h4M10 2h4v4M14 10v4h-4M6 14H2v-4"/></svg>',
};

function parseSTL(buffer) {
  const view = new DataView(buffer);
  const isBinary = buffer.byteLength >= 84 && 84 + 50 * view.getUint32(80, true) === buffer.byteLength;
  if (isBinary) {
    const n = view.getUint32(80, true);
    const pos = new Float32Array(n * 9);
    for (let i = 0; i < n; i++) {
      const o = 84 + i * 50 + 12;            // skip the stored normal
      for (let j = 0; j < 9; j++) pos[i * 9 + j] = view.getFloat32(o + j * 4, true);
    }
    return pos;
  }
  const text = new TextDecoder().decode(buffer);
  const nums = [];
  const re = /vertex\s+([-+\d.eE]+)\s+([-+\d.eE]+)\s+([-+\d.eE]+)/g;
  let m;
  while ((m = re.exec(text))) nums.push(+m[1], +m[2], +m[3]);
  if (!nums.length) throw new Error('Not an STL file');
  return new Float32Array(nums);
}

// Smooth shading for a raw triangle soup.
// Welds corners that share a position, averages the (area-weighted) face
// normals around each shared vertex, and keeps a hard edge wherever two faces
// meet at more than `creaseDeg` degrees, so carved detail looks smooth while
// plinth corners and chisel cuts stay sharp.
function creasedNormals(pos, creaseDeg = 45) {
  const nV = pos.length / 3, nT = nV / 3;
  let minX = Infinity, minY = Infinity, minZ = Infinity, maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (let i = 0; i < pos.length; i += 3) {
    const x = pos[i], y = pos[i + 1], z = pos[i + 2];
    if (x < minX) minX = x; if (x > maxX) maxX = x;
    if (y < minY) minY = y; if (y > maxY) maxY = y;
    if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
  }
  const eps = Math.max(maxX - minX, maxY - minY, maxZ - minZ, 1e-9) / (1 << 20);

  // weld with an open-addressing hash table on quantised coordinates
  let cap = 1; while (cap < nV * 2) cap <<= 1;
  const mask = cap - 1;
  const table = new Int32Array(cap).fill(-1);
  const q = new Int32Array(nV * 3);
  const remap = new Uint32Array(nV);
  let count = 0;
  for (let v = 0; v < nV; v++) {
    const qx = Math.round((pos[v * 3] - minX) / eps), qy = Math.round((pos[v * 3 + 1] - minY) / eps), qz = Math.round((pos[v * 3 + 2] - minZ) / eps);
    let h = (Math.imul(qx, 73856093) ^ Math.imul(qy, 19349663) ^ Math.imul(qz, 83492791)) & mask;
    for (;;) {
      const id = table[h];
      if (id === -1) { table[h] = count; q[count * 3] = qx; q[count * 3 + 1] = qy; q[count * 3 + 2] = qz; remap[v] = count++; break; }
      if (q[id * 3] === qx && q[id * 3 + 1] === qy && q[id * 3 + 2] === qz) { remap[v] = id; break; }
      h = (h + 1) & mask;
    }
  }

  const face = new Float32Array(nT * 3);
  const acc = new Float32Array(count * 3);
  for (let t = 0; t < nT; t++) {
    const o = t * 9;
    const ax = pos[o + 3] - pos[o], ay = pos[o + 4] - pos[o + 1], az = pos[o + 5] - pos[o + 2];
    const bx = pos[o + 6] - pos[o], by = pos[o + 7] - pos[o + 1], bz = pos[o + 8] - pos[o + 2];
    const nx = ay * bz - az * by, ny = az * bx - ax * bz, nz = ax * by - ay * bx;   // length = 2 × area
    for (let c = 0; c < 3; c++) { const k = remap[t * 3 + c] * 3; acc[k] += nx; acc[k + 1] += ny; acc[k + 2] += nz; }
    const l = Math.hypot(nx, ny, nz) || 1;
    face[t * 3] = nx / l; face[t * 3 + 1] = ny / l; face[t * 3 + 2] = nz / l;
  }
  for (let k = 0; k < acc.length; k += 3) {
    const l = Math.hypot(acc[k], acc[k + 1], acc[k + 2]) || 1;
    acc[k] /= l; acc[k + 1] /= l; acc[k + 2] /= l;
  }

  const cos = Math.cos(creaseDeg * Math.PI / 180);
  const out = new Float32Array(nV * 3);
  for (let v = 0; v < nV; v++) {
    const t = (v / 3) | 0, k = remap[v] * 3;
    const fx = face[t * 3], fy = face[t * 3 + 1], fz = face[t * 3 + 2];
    if (acc[k] * fx + acc[k + 1] * fy + acc[k + 2] * fz >= cos) { out[v * 3] = acc[k]; out[v * 3 + 1] = acc[k + 1]; out[v * 3 + 2] = acc[k + 2]; }
    else { out[v * 3] = fx; out[v * 3 + 1] = fy; out[v * 3 + 2] = fz; }
  }
  return out;
}

// A small sky for image-based light: cool overhead, warm horizon, darker
// ground bounce, and a bright patch where the sun is. Rendered once into an
// environment map so every surface picks up soft, natural fill light.
function makeSky(THREE, sunDir, sunColor) {
  const scene = new THREE.Scene();
  const geo = new THREE.SphereGeometry(10, 48, 24);
  const tint = new THREE.Color(sunColor);
  const top = new THREE.Color('#cfdcf2').lerp(tint, 0.15), horizon = new THREE.Color('#f6efe2').lerp(tint, 0.35), ground = new THREE.Color('#77716a');
  const colors = [];
  const p = geo.attributes.position, c = new THREE.Color();
  for (let i = 0; i < p.count; i++) {
    const y = p.getY(i) / 10;
    if (y >= 0) c.copy(horizon).lerp(top, Math.pow(y, 0.6)); else c.copy(horizon).lerp(ground, Math.min(1, -y * 3));
    colors.push(c.r, c.g, c.b);
  }
  geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  scene.add(new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ side: THREE.BackSide, vertexColors: true })));
  const sun = new THREE.Mesh(new THREE.SphereGeometry(1.1, 24, 12), new THREE.MeshBasicMaterial({ color: tint.clone().multiplyScalar(14) }));
  sun.position.copy(sunDir).multiplyScalar(8);
  scene.add(sun);
  return scene;
}

// Reads the compact .web.bin made by _admin/stlweb.py
function parseWeb(buffer) {
  const view = new DataView(buffer);
  if (buffer.byteLength < 36 || String.fromCharCode(...new Uint8Array(buffer, 0, 4)) !== 'SWB1') throw new Error('Not a web model');
  const vc = view.getUint32(4, true), ic = view.getUint32(8, true);
  const min = [0, 1, 2].map(i => view.getFloat32(12 + i * 4, true));
  const step = [0, 1, 2].map(i => view.getFloat32(24 + i * 4, true));
  const pad = n => n + (-n % 4 + 4) % 4;
  let o = 36;
  const q = new Uint16Array(buffer, o, vc * 3); o += pad(vc * 6);
  const normals = new Int8Array(buffer, o, vc * 3); o += pad(vc * 3);
  const index = new Uint32Array(buffer, o, ic);
  const positions = new Float32Array(vc * 3);
  for (let i = 0; i < vc * 3; i += 3) {
    positions[i] = min[0] + q[i] * step[0];
    positions[i + 1] = min[1] + q[i + 1] * step[1];
    positions[i + 2] = min[2] + q[i + 2] * step[2];
  }
  return { positions, normals, index };
}

async function download(url, onProgress, optional = false) {
  const res = await fetch(url);
  if (optional && res.status === 404) return null;
  if (!res.ok) throw new Error(`Could not load model (${res.status})`);
  // Content-Length is only a hint for the progress bar: when the host compresses
  // the file (GitHub Pages does) it is the compressed size, smaller than the data.
  const total = +res.headers.get('Content-Length') || 0;
  if (!res.body) return res.arrayBuffer();
  const reader = res.body.getReader();
  const chunks = [];
  let got = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    got += value.length;
    if (total) onProgress(Math.min(0.98, got / total));
  }
  onProgress(1);
  const out = new Uint8Array(got);
  let o = 0;
  for (const c of chunks) { out.set(c, o); o += c.length; }
  return out.buffer;
}

class STLViewer extends HTMLElement {
  connectedCallback() {
    if (this._built) return;
    this._built = true;
    this.innerHTML = `
      <div class="stl-stage">
        <canvas aria-label="3D model. Drag to turn, scroll to zoom."></canvas>
        <div class="stl-status"><span>3D model</span><i class="stl-progress"><b></b></i></div>
        <div class="stl-tools">
          <button type="button" data-a="light" title="Lighting" aria-label="Lighting" aria-expanded="false">${ICONS.light}</button>
          <button type="button" data-a="spin" title="Spin" aria-label="Spin">${ICONS.spin}</button>
          <button type="button" data-a="reset" title="Reset view" aria-label="Reset view">${ICONS.reset}</button>
          <button type="button" data-a="full" title="Full screen" aria-label="Full screen">${ICONS.full}</button>
        </div>
        <form class="stl-light" hidden>
          <div class="stl-presets">${Object.keys(LIGHT_PRESETS).map(n => `<button type="button" data-preset="${n}">${n}</button>`).join('')}</div>
          <label>Colour <input type="color" name="color"></label>
          <label>Intensity <input type="range" name="intensity" min="0" max="6" step="0.05"></label>
          <label>Direction <input type="range" name="direction" min="0" max="360" step="1"></label>
          <label>Height <input type="range" name="height" min="3" max="88" step="1"></label>
          <label>Ambient <input type="range" name="ambient" min="0" max="2" step="0.02"></label>
          <label>Shadow <input type="range" name="shadow" min="0" max="1" step="0.01"></label>
          <button type="button" data-a="light-reset" class="stl-light-reset">Reset lighting</button>
        </form>
      </div>`;
    this.stage = this.querySelector('.stl-stage');
    this.canvas = this.querySelector('canvas');
    this.status = this.querySelector('.stl-status span');
    this.bar = this.querySelector('.stl-progress b');
    this.querySelector('[data-a="reset"]').onclick = () => this.resetView();
    this.querySelector('[data-a="spin"]').onclick = () => { this.spinning = !this.spinning; this.kick(); this.syncButtons(); };
    this.panel = this.querySelector('.stl-light');
    const lightBtn = this.querySelector('[data-a="light"]');
    lightBtn.onclick = () => {
      this.panel.hidden = !this.panel.hidden;
      lightBtn.setAttribute('aria-expanded', String(!this.panel.hidden));
      lightBtn.classList.toggle('on', !this.panel.hidden);
    };
    this.panel.addEventListener('input', e => {
      const k = e.target.name; if (!k) return;
      this.light[k] = k === 'color' ? e.target.value : +e.target.value;
      this.applyLight();
    });
    this.panel.querySelectorAll('[data-preset]').forEach(b => (b.onclick = () => {
      this.light = { ...LIGHT_PRESETS[b.dataset.preset] }; this.syncPanel(); this.applyLight();
    }));
    this.querySelector('[data-a="light-reset"]').onclick = () => { this.light = this.lightFromAttributes(); this.syncPanel(); this.applyLight(); };
    this.light = this.lightFromAttributes();
    this.syncPanel();
    this.querySelector('[data-a="full"]').onclick = () => this.toggleFull();
    this.onKey = e => { if (e.key === 'Escape' && this.classList.contains('stl-expanded')) this.setExpanded(false); };
    document.addEventListener('keydown', this.onKey);

    this.visible = false;
    this.io = new IntersectionObserver(([e]) => {
      this.visible = e.isIntersecting;
      if (this.visible && !this.started) this.start();
      if (this.visible) this.kick();
    }, { rootMargin: '200px' });
    this.io.observe(this);
  }

  disconnectedCallback() {
    this.io?.disconnect();
    this.ro?.disconnect();
    document.removeEventListener('keydown', this.onKey);
    if (this.classList.contains('stl-expanded')) this.setExpanded(false);
  }

  isBig() { return document.fullscreenElement === this || this.classList.contains('stl-expanded'); }

  toggleFull() {
    if (document.fullscreenElement === this) { document.exitFullscreen(); return; }
    if (this.classList.contains('stl-expanded')) { this.setExpanded(false); return; }
    if (this.requestFullscreen && document.fullscreenEnabled) this.requestFullscreen().catch(() => this.setExpanded(true));
    else this.setExpanded(true);   // iPhone Safari: fill the window instead
  }

  setExpanded(on) {
    this.classList.toggle('stl-expanded', on);
    document.documentElement.classList.toggle('stl-lock', on);
    const b = this.querySelector('[data-a="full"]');
    if (b) b.title = on ? 'Close' : 'Full screen';
    setTimeout(() => this.resize(), 30);
  }

  start() {
    if (this.started) return;
    this.started = true;
    this.status.textContent = 'Waiting…';
    loadQueue = loadQueue.then(() => this.load()).catch(() => {});
  }

  async load() {
    const src = this.getAttribute('src');
    if (!src) { this.status.textContent = 'No model file set'; return; }
    const progress = p => { this.bar.style.width = Math.round(p * 100) + '%'; };
    try {
      this.status.textContent = 'Loading model…';
      const threeReady = loadThree();
      let data = null;
      if (/\.stl$/i.test(src)) {
        const web = await download(src.replace(/\.stl$/i, '.web.bin'), progress, true).catch(() => null);
        if (web) data = parseWeb(web);
      }
      if (!data) {
        const positions = parseSTL(await download(src, progress));
        this.status.textContent = 'Preparing…';
        await new Promise(r => setTimeout(r, 20));
        data = { positions, normals: creasedNormals(positions, 45), index: null };
      }
      this.build(await threeReady, data);
      this.stage.classList.add('ready');
    } catch (err) {
      this.status.textContent = err.message || 'Could not show this model';
      this.stage.classList.add('failed');
    }
  }

  build(THREE, data) {
    // ---- geometry: centred, smooth-shaded with crisp creases ----
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(data.positions, 3));
    geo.setAttribute('normal', new THREE.BufferAttribute(data.normals, 3, data.normals instanceof Int8Array));
    if (data.index) geo.setIndex(new THREE.BufferAttribute(data.index, 1));
    geo.center();

    const css = getComputedStyle(this);
    const color = this.getAttribute('color') || css.getPropertyValue('--model-color').trim() || '#e9e5dc';
    // a fine marble: mostly matte stone, with a faint polished sheen
    const material = new THREE.MeshPhysicalMaterial({
      color, roughness: 0.5, metalness: 0, clearcoat: 0.25, clearcoatRoughness: 0.55, envMapIntensity: 0.7,
    });
    const mesh = new THREE.Mesh(geo, material);
    if ((this.getAttribute('up') || 'z').toLowerCase() === 'z') mesh.rotation.x = -Math.PI / 2;
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    mesh.updateMatrixWorld(true);

    const box = new THREE.Box3().setFromObject(mesh);
    const sphere = box.getBoundingSphere(new THREE.Sphere());
    const r = sphere.radius || 1;
    this.target = sphere.center.clone();

    this.scene = new THREE.Scene();
    this.scene.add(mesh);

    // ---- renderer ----
    this.renderer = new THREE.WebGLRenderer({ canvas: this.canvas, antialias: true, alpha: true, powerPreference: 'high-performance' });
    // render a little above screen resolution on ordinary displays for cleaner edges
    const dpr = window.devicePixelRatio || 1;
    this.renderer.setPixelRatio(smallDevice() ? Math.min(dpr, 1.5) : Math.min(2, Math.max(1.5, dpr)));
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 0.95;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;

    // ---- natural light: one sun + sky fill, fixed in the room (see applyLight) ----
    this.THREE = THREE; this.r = r; this.material = material;
    this.pmrem = new THREE.PMREMGenerator(this.renderer);

    const sun = new THREE.DirectionalLight('#ffffff', 1);
    this.sun = sun;
    sun.target.position.copy(this.target);
    sun.castShadow = true;
    const sm = smallDevice() ? 1024 : 2048;
    sun.shadow.mapSize.set(sm, sm);
    const sc = sun.shadow.camera;
    sc.left = sc.bottom = -r * 1.25; sc.right = sc.top = r * 1.25;
    sc.near = r * 1.5; sc.far = r * 7;
    sun.shadow.bias = -0.0004;
    sun.shadow.normalBias = r * 0.004;
    this.scene.add(sun, sun.target);
    this.hemi = new THREE.HemisphereLight('#dfe8f6', '#8c8579', 0.12);
    this.scene.add(this.hemi);

    // a floor that is invisible except for the sculpture's soft shadow
    const floor = new THREE.Mesh(new THREE.PlaneGeometry(r * 8, r * 8), new THREE.ShadowMaterial({ opacity: 0.26 }));
    this.floor = floor;
    floor.rotation.x = -Math.PI / 2;
    floor.position.set(this.target.x, box.min.y - r * 0.002, this.target.z);
    floor.receiveShadow = true;
    this.scene.add(floor);
    this.floorY = box.min.y;

    this.camera = new THREE.PerspectiveCamera(32, 1, r / 100, r * 100);
    this.fitDistance();
    this.ready = true;
    this.applyLight();
    this.resetView(false);
    this.spinning = this.getAttribute('spin') !== 'off' && !reduceMotion();
    this.syncButtons();

    // if a phone reclaims the graphics memory, redraw when it comes back
    this.canvas.addEventListener('webglcontextlost', e => e.preventDefault());
    this.canvas.addEventListener('webglcontextrestored', () => this.kick());

    this.ro = new ResizeObserver(() => this.resize());
    this.ro.observe(this.stage);
    this.resize();
    this.wire();
    this.kick();
  }

  static get observedAttributes() { return ['color', ...Object.values(ATTR)]; }

  attributeChangedCallback(name) {
    if (!this._built) return;
    if (name === 'color') { this.material?.color.set(this.getAttribute('color') || '#e9e5dc'); this.kick(); return; }
    this.light = this.lightFromAttributes();
    this.syncPanel();
    this.applyLight();
  }

  lightFromAttributes() {
    const l = { ...LIGHT_DEFAULTS };
    for (const [k, a] of Object.entries(ATTR)) {
      const v = this.getAttribute(a);
      if (v === null || v === '') continue;
      if (k === 'color') l.color = v; else if (!isNaN(+v)) l[k] = +v;
    }
    return l;
  }

  syncPanel() {
    if (!this.panel) return;
    for (const k of Object.keys(ATTR)) { const inp = this.panel.elements[k]; if (inp) inp.value = this.light[k]; }
  }

  applyLight() {
    if (!this.ready) return;
    const { THREE, r, light } = this;
    const az = THREE.MathUtils.degToRad(light.direction), el = THREE.MathUtils.degToRad(light.height);
    const dir = new THREE.Vector3(Math.sin(az) * Math.cos(el), Math.sin(el), Math.cos(az) * Math.cos(el));
    this.sun.position.copy(this.target).addScaledVector(dir, r * 4);
    this.sun.color.set(light.color);
    this.sun.intensity = light.intensity;
    this.material.envMapIntensity = light.ambient;
    this.hemi.intensity = light.ambient * 0.17;
    this.floor.material.opacity = light.shadow;
    // the sky only needs re-baking when the sun's colour or position changes
    const key = `${light.color}|${light.direction}|${light.height}`;
    if (key !== this.skyKey) {
      this.skyKey = key;
      cancelAnimationFrame(this.skyRaf);
      this.skyRaf = requestAnimationFrame(() => {
        const old = this.scene.environment;
        this.scene.environment = this.pmrem.fromScene(makeSky(THREE, dir, light.color), 0.035).texture;
        old?.dispose();
        this.kick();
      });
    }
    this.kick();
  }

  // stand far enough back that the whole sculpture fits the narrower side of the frame
  fitDistance() {
    const v = this.THREE.MathUtils.degToRad(this.camera.fov);
    const h = 2 * Math.atan(Math.tan(v / 2) * (this.camera.aspect || 1));
    this.baseDist = this.r / Math.sin(Math.min(v, h) / 2) * 0.92;
  }

  resetView(render = true) {
    if (!this.ready) return;
    this.yaw = -0.5; this.pitch = 0.14; this.zoom = 1;
    if (render) this.kick();
  }

  resize() {
    const w = this.stage.clientWidth, h = this.stage.clientHeight;
    if (!w || !h) return;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.fitDistance();
    this.kick();
  }

  syncButtons() {
    const b = this.querySelector('[data-a="spin"]');
    if (b) { b.classList.toggle('on', !!this.spinning); b.title = this.spinning ? 'Stop spinning' : 'Spin'; }
  }

  wire() {
    const c = this.canvas;
    const pointers = new Map();
    let pinch = 0;
    c.addEventListener('pointerdown', e => {
      c.setPointerCapture(e.pointerId);
      pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      this.active = true;
      this.spinning = false; this.syncButtons();
      c.classList.add('grabbing');
    });
    c.addEventListener('pointermove', e => {
      const p = pointers.get(e.pointerId);
      if (!p) return;
      if (pointers.size === 2) {
        p.x = e.clientX; p.y = e.clientY;
        const [a, b] = [...pointers.values()];
        const d = Math.hypot(a.x - b.x, a.y - b.y);
        if (pinch) this.setZoom(this.zoom * (pinch / d));
        pinch = d;
        return;
      }
      // walk around the sculpture: never below the floor, never straight overhead
      this.yaw -= (e.clientX - p.x) * 0.008;
      // on a phone, an up/down swipe scrolls the page; only full screen tilts the view
      if (e.pointerType !== 'touch' || this.isBig())
        this.pitch = Math.max(-0.05, Math.min(1.35, this.pitch + (e.clientY - p.y) * 0.008));
      p.x = e.clientX; p.y = e.clientY;
      this.kick();
    });
    const up = e => { pointers.delete(e.pointerId); pinch = 0; if (!pointers.size) c.classList.remove('grabbing'); };
    c.addEventListener('pointerup', up);
    c.addEventListener('pointercancel', up);
    c.addEventListener('pointerleave', () => { this.active = false; });
    c.addEventListener('wheel', e => {
      if (!this.active && !this.isBig()) return;   // let the page scroll
      e.preventDefault();
      this.setZoom(this.zoom * Math.exp(e.deltaY * 0.0012));
    }, { passive: false });
    c.addEventListener('dblclick', () => this.resetView());
    document.addEventListener('fullscreenchange', () => setTimeout(() => this.resize(), 50));
  }

  setZoom(z) {
    this.zoom = Math.max(0.25, Math.min(4, z));
    this.kick();
  }

  kick() {
    if (!this.renderer || this.raf) return;
    this.raf = requestAnimationFrame(() => this.frame());
  }

  frame() {
    this.raf = 0;
    if (this.spinning) this.yaw += 0.003;
    // the camera circles the sculpture; sun and sky stay where they are
    const d = this.baseDist * this.zoom, t = this.target;
    this.camera.position.set(
      t.x + d * Math.cos(this.pitch) * Math.sin(this.yaw),
      t.y + d * Math.sin(this.pitch),
      t.z + d * Math.cos(this.pitch) * Math.cos(this.yaw),
    );
    this.camera.lookAt(t);
    this.renderer.render(this.scene, this.camera);
    if (this.spinning && this.visible) this.kick();
  }
}

if (!customElements.get('stl-viewer')) customElements.define('stl-viewer', STLViewer);
