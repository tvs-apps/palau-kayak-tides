(() => {
  'use strict';

  const KT_PER_MS = 1.94384449;
  const RG = window.PaddleRegion;
  // --- Units: every value is stored in base units (kt, km/h boat, m, °C, mm) and converted only for display ---
  const U = window.PaddleUnits = (() => {
    const KINDS = {
      wind: ['Wind', { kt: ['kt', 1, 0], kmh: ['km/h', 1.852, 0], ms: ['m/s', 0.514444, 0], mph: ['mph', 1.15078, 0] }],
      cur: ['Current', { kt: ['kt', 1, 1], kmh: ['km/h', 1.852, 1], ms: ['m/s', 0.514444, 2], mph: ['mph', 1.15078, 1] }],
      boat: ['Paddling speed', { kmh: ['km/h', 1, 1], kt: ['kt', 0.539957, 1], mph: ['mph', 0.621371, 1] }],
      dist: ['Distance', { km: ['km', 0.001, 2], nm: ['NM', 1 / 1852, 2], mi: ['mi', 1 / 1609.344, 2] }],
      height: ['Tide, wave, depth', { m: ['m', 1, 1], ft: ['ft', 3.28084, 1] }],
      temp: ['Temperature', { c: ['°C', 1, 0], f: ['°F', 1.8, 0] }],
      rain: ['Rain', { mm: ['mm', 1, 1], in: ['in', 1 / 25.4, 2] }],
    };
    let chosen = {};
    try { chosen = JSON.parse(localStorage.getItem('paddle_units_v1')) || {}; } catch (_) {}
    const key = (k) => (KINDS[k][1][chosen[k]] ? chosen[k] : Object.keys(KINDS[k][1])[0]);
    const def = (k) => KINDS[k][1][key(k)];
    const v = (k, x) => x * def(k)[1] + (k === 'temp' && key(k) === 'f' ? 32 : 0);
    const f = (k, x, d) => v(k, x).toFixed(d === undefined ? def(k)[2] : d);
    const lab = (k) => def(k)[0];
    const s = (k, x, d) => `${f(k, x, d)}${k === 'temp' ? '' : ' '}${lab(k)}`;
    const small = (m) => (key('dist') === 'mi' ? `${Math.round(m * 3.28084)} ft` : `${Math.round(m)} m`);
    return {
      KINDS, key, v, f, lab, s, small,
      back: (k, shown) => shown / def(k)[1],
      set(k, value) { chosen[k] = value; try { localStorage.setItem('paddle_units_v1', JSON.stringify(chosen)); } catch (_) {} },
      dist: (m) => (m < (key('dist') === 'mi' ? 300 : 1000) ? small(m) : s('dist', m)),
      scaleBar(targetM) {
        const per = 1 / def('dist')[1];
        const n = [0.02, 0.05, 0.1, 0.2, 0.5, 1, 2, 5, 10, 20, 50].find((x) => x * per >= targetM * 0.6) || 100;
        const m = n * per;
        return [m, n < (key('dist') === 'mi' ? 0.2 : 1) ? small(Math.round(m)) : `${n} ${lab('dist')}`];
      },
    };
  })();
  const R_MERC = 6378137.0;
  const MAX_MERC = Math.PI * R_MERC;
  const STRIDE_X = 2097152.0;
  const STRIDE_Z = 4398046511104.0;
  const WX = window.PalauWeather;

  const CAT_META = {
    camp:    { label: 'Camps',   sym: '▲', color: '#10b981' },
    beach:   { label: 'Beaches', sym: '●', color: '#f59e0b' },
    pass:    { label: 'Passes',  sym: '≈', color: '#38bdf8' },
    dock:    { label: 'Docks',   sym: '⚓', color: '#818cf8' },
    snorkel: { label: 'Snorkel', sym: '★', color: '#f472b6' },
    hazard:  { label: 'Hazards', sym: '!', color: '#ef4444' },
    island:  { label: 'Islands', sym: '·', color: '#cbd5e1' },
    custom:  { label: 'Custom',  sym: '◆', color: '#facc15' },
  };
  const SWATCHES = ['#10b981','#38bdf8','#facc15','#f59e0b','#ef4444','#f472b6','#a855f7','#818cf8','#22d3ee','#f8fafc'];

  const MODE_LEGENDS = {
    tides: { top: '<b>2.0+</b> kt', bot: '<b>0.0</b> kt', grad: 'linear-gradient(to top, #22d3ee 0%, #34d399 25%, #facc15 50%, #fb923c 75%, #ef4444 92%, #e879f9 100%)' },
    wind:  { top: '<b>48+</b> kt',  bot: '<b>0</b> kt',   grad: 'linear-gradient(to top, #6271b7 0%, #39619f 8%, #448ca6 17%, #4aa686 25%, #5cb356 33%, #b4bc3c 42%, #d8802a 52%, #c43630 63%, #9c266a 79%, #762e9c 100%)' },
    waves: { top: '<b>3.2+</b> m',  bot: '<b>0.0</b> m',  grad: 'linear-gradient(to top, #546c9c 0%, #368ab2 13%, #3ea894 25%, #70b85c 41%, #d4b238 56%, #d65e2e 75%, #a82a6c 100%)' },
  };

  // Core tidal model state
  let H = null, depthU8 = null, uvQ = null, etaPlanes = null, reefImg = null;
  let pagedCore = null, coreLoadGen = 0, tileRedrawTimer = 0, activeCoreFilename = null;
  const sqrtLUT = new Float32Array(255);
  for (let i = 0; i < 255; i++) { const s = (i - 127) / 127.0; sqrtLUT[i] = Math.sign(s) * s * s; }

  const tileLayers = new Map();
  const loadedPacks = new Map();
  let activeLayerId = 'reef';
  let activeMode = 'tides'; // 'tides' | 'wind' | 'waves'
  let showFlow = true, showHeat = true;
  let showSqualls = localStorage.getItem('palau_show_squalls_v1') !== '0';
  let timelineMode = localStorage.getItem('palau_timeline_mode_v1') || '24h'; // '24h' | '7d' | 'mini'
  if (!['24h', '7d', 'mini'].includes(timelineMode)) timelineMode = '24h';
  let lastExpandedTl = timelineMode === '7d' ? '7d' : '24h';
  let weekStartUtcMs = null;
  let weekCache = null;
  let currentMalakalEtaMsl = 0;

  // Markers, custom pins & saved routes
  let builtInPois = [];
  let userPins = JSON.parse(localStorage.getItem('palau_user_pins_v1') || '[]');
  let savedRoutes = JSON.parse(localStorage.getItem('palau_saved_routes_v1') || '[]');
  let catVisible = JSON.parse(localStorage.getItem('palau_cat_vis_v1') || '{"camp":true,"beach":true,"pass":true,"dock":true,"snorkel":true,"hazard":true,"island":true,"custom":true}');
  let renderedMarkers = [];

  // Active Route Planner & Drift Inspector state
  let routeMode = false;
  let routeDrawing = true;
  let routePoints = [];
  let routeSpeedKmh = parseFloat(localStorage.getItem('palau_paddle_kmh') || '5.5') || 5.5;
  let routeStartUtcMs = null;
  let routeAnalysis = null;
  let selectedHazardIdx = -1;
  let renderedHazards = [];

  const view = { cx: 0, cy: 0, mpp: 50 };
  let cssW = window.innerWidth, cssH = window.innerHeight, dpr = Math.min(window.devicePixelRatio || 1, 2);

  // Default to today's PWT date (clamped to 2026..2030)
  function getTodayPwt() {
    const d = new Date(Date.now() + RG.off(Date.now()));
    const y = Math.max(2026, Math.min(2030, d.getUTCFullYear()));
    const dateStr = `${y}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
    const min = (Math.round((d.getUTCHours() * 60 + d.getUTCMinutes()) / 15) * 15) % 1440;
    return { dateStr, min };
  }
  const initNow = getTodayPwt();
  let selDateStr = initNow.dateStr;
  let selMin = initNow.min;
  let playing = false, lastPlayTs = 0;
  const curWc = new Float64Array(6), curWs = new Float64Array(6);
  const uWeights = new Float32Array(13), vWeights = new Float32Array(13);

  let tapPt = null;
  let gpsPt = null;
  let gpsWatchId = null, gpsFollow = false;

  const N_PARTICLES = 1600;
  const pMx = new Float64Array(N_PARTICLES), pMy = new Float64Array(N_PARTICLES);
  const pAge = new Int16Array(N_PARTICLES);

  const mapWrap     = document.getElementById('mapWrap');
  const baseCanvas  = document.getElementById('baseCanvas');
  const heatCanvas  = document.getElementById('heatCanvas');
  const flowCanvas  = document.getElementById('flowCanvas');
  const uiCanvas    = document.getElementById('uiCanvas');
  const tideCanvas  = document.getElementById('tideCanvas');
  const weekCanvas  = document.getElementById('weekCanvas');
  const sparkCanvas = document.getElementById('sparkCanvas');
  const driftCanvas = document.getElementById('driftCanvas');
  const baseCtx  = baseCanvas.getContext('2d');
  const heatCtx  = heatCanvas.getContext('2d');
  const flowCtx  = flowCanvas.getContext('2d');
  const uiCtx    = uiCanvas.getContext('2d');
  const tideCtx  = tideCanvas.getContext('2d');
  const weekCtx  = weekCanvas ? weekCanvas.getContext('2d') : null;
  const sparkCtx = sparkCanvas.getContext('2d');
  const driftCtx = driftCanvas.getContext('2d');

  function persistPins() { localStorage.setItem('palau_user_pins_v1', JSON.stringify(userPins)); }
  function persistRoutes() { localStorage.setItem('palau_saved_routes_v1', JSON.stringify(savedRoutes)); }
  function persistCats() { localStorage.setItem('palau_cat_vis_v1', JSON.stringify(catVisible)); }

  // --- OPFS Worker helper ---
  let opfsWorker = null, opfsReqId = 0;
  const opfsPending = new Map();
  function getOpfsWorker() {
    if (!opfsWorker && typeof Worker !== 'undefined' && navigator.storage && navigator.storage.getDirectory) {
      opfsWorker = new Worker('./opfs-worker.js');
      opfsWorker.onmessage = (e) => {
        const { id, progress, ok, items, error } = e.data;
        const p = opfsPending.get(id);
        if (!p) return;
        if (typeof progress === 'number') { if (p.onProgress) p.onProgress(progress); return; }
        opfsPending.delete(id);
        if (ok) p.resolve(items ?? true); else p.reject(new Error(error || 'OPFS error'));
      };
      opfsWorker.onerror = (err) => {
        const msg = (err && err.message) ? err.message : 'OPFS worker failed';
        for (const p of opfsPending.values()) p.reject(new Error(msg));
        opfsPending.clear();
        opfsWorker = null;
      };
    }
    return opfsWorker;
  }
  function opfsCall(payload, onProgress) {
    return new Promise((resolve, reject) => {
      const w = getOpfsWorker();
      if (!w) return reject(new Error('OPFS unavailable (requires HTTPS)'));
      const id = ++opfsReqId;
      opfsPending.set(id, { resolve, reject, onProgress });
      w.postMessage({ id, ...payload });
    });
  }

  // --- Projection & Helpers ---
  function lonLatToMerc(lon, lat) {
    return [lon * MAX_MERC / 180.0, Math.log(Math.tan((90.0 + lat) * Math.PI / 360.0)) * R_MERC];
  }
  function mercToLonLat(mx, my) {
    return [mx * 180.0 / MAX_MERC, (Math.atan(Math.exp(my / R_MERC)) * 360.0 / Math.PI) - 90.0];
  }
  function mercToScreen(mx, my) {
    return [(mx - view.cx) / view.mpp + cssW * 0.5, (view.cy - my) / view.mpp + cssH * 0.5];
  }
  function screenToMerc(sx, sy) {
    return [view.cx + (sx - cssW * 0.5) * view.mpp, view.cy - (sy - cssH * 0.5) * view.mpp];
  }
  function compassDir(deg) {
    const dirs = ['N','NNE','NE','ENE','E','ESE','SE','SSE','S','SSW','SW','WSW','W','WNW','NW','NNW'];
    return dirs[Math.round(((deg % 360) + 360) % 360 / 22.5) % 16];
  }
  function fmtPwtTime(utcMs) {
    const d = new Date(utcMs + RG.off(utcMs));
    return `${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')} ${RG.abbr()}`;
  }
  function fmtPwtDateTime(utcMs) {
    const d = new Date(utcMs + RG.off(utcMs));
    return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')} ${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}`;
  }
  function fmtDur(sec) {
    const m = Math.max(1, Math.round(sec / 60));
    const h = Math.floor(m / 60), rm = m % 60;
    return h > 0 ? `${h}h ${String(rm).padStart(2, '0')}m` : `${rm}m`;
  }
  function setMapClockFromUtcMs(utcMs) {
    const d = new Date(utcMs + RG.off(utcMs));
    const y = Math.max(2026, Math.min(2030, d.getUTCFullYear()));
    selDateStr = `${y}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
    selMin = (Math.round((d.getUTCHours() * 60 + d.getUTCMinutes()) / 15) * 15) % 1440;
    document.getElementById('datePicker').value = selDateStr;
    document.getElementById('timeSlider').value = selMin;
  }

  // --- Pack Loaders ---
  function scheduleTileRedraw() {
    if (tileRedrawTimer) return;
    tileRedrawTimer = setTimeout(() => {
      tileRedrawTimer = 0;
      drawHeatmap();
      if (tapPt) updateTapCard();
    }, 60);
  }

  function requestPagedTile(pc, key) {
    if (!pc || !pc.index.has(key)) return;
    if (pc.cache.has(key)) {
      const v = pc.cache.get(key);
      pc.cache.delete(key);
      pc.cache.set(key, v);
      return;
    }
    if (pc.inflight.has(key)) return;
    const entry = pc.index.get(key);
    const gen = pc.gen;
    const prom = (async () => {
      try {
        const blob = pc.file.slice(entry.off, entry.off + entry.len);
        let buf;
        if (pc.codec === 'gzip') {
          const ds = new DecompressionStream('gzip');
          buf = await new Response(blob.stream().pipeThrough(ds)).arrayBuffer();
        } else {
          buf = await blob.arrayBuffer();
        }
        if (!pagedCore || pagedCore.gen !== gen) return;
        pc.cache.set(key, { u8: new Uint8Array(buf), i8: new Int8Array(buf) });
        while (pc.cache.size > pc.maxTiles) {
          const oldest = pc.cache.keys().next().value;
          pc.cache.delete(oldest);
        }
        scheduleTileRedraw();
      } catch (err) {
        console.warn('Tile load failed:', key, err);
      } finally {
        pc.inflight.delete(key);
      }
    })();
    pc.inflight.set(key, prom);
  }

  function prefetchVisibleTiles() {
    if (!pagedCore || !H) return;
    const [x0, y0, x1, y1] = H.mercBounds;
    const vx0 = view.cx - cssW * 0.5 * view.mpp;
    const vx1 = view.cx + cssW * 0.5 * view.mpp;
    const vy0 = view.cy - cssH * 0.5 * view.mpp;
    const vy1 = view.cy + cssH * 0.5 * view.mpp;
    const c0 = Math.max(0, Math.floor((vx0 - x0) / (x1 - x0) * H.nx));
    const c1 = Math.min(H.nx - 1, Math.floor((vx1 - x0) / (x1 - x0) * H.nx));
    const r0 = Math.max(0, Math.floor((y1 - vy1) / (y1 - y0) * H.ny));
    const r1 = Math.min(H.ny - 1, Math.floor((y1 - vy0) / (y1 - y0) * H.ny));
    if (c0 > c1 || r0 > r1) return;
    const ts = pagedCore.tileSize;
    const tx0 = (c0 / ts) | 0, tx1 = (c1 / ts) | 0;
    const ty0 = (r0 / ts) | 0, ty1 = (r1 / ts) | 0;
    const keys = [];
    for (let ty = ty0; ty <= ty1; ty++) {
      for (let tx = tx0; tx <= tx1; tx++) {
        const key = ty * pagedCore.tilesX + tx;
        if (pagedCore.index.has(key)) keys.push(key);
      }
    }
    if (keys.length > 0 && keys.length <= pagedCore.maxTiles) {
      for (let i = 0; i < keys.length; i++) requestPagedTile(pagedCore, keys[i]);
    }
  }

  function prefetchTileAtMerc(mx, my) {
    if (!pagedCore || !H) return;
    const [x0, y0, x1, y1] = H.mercBounds;
    const col = ((mx - x0) / (x1 - x0) * H.nx) | 0;
    const row = ((y1 - my) / (y1 - y0) * H.ny) | 0;
    if (col < 0 || col >= H.nx || row < 0 || row >= H.ny) return;
    const ts = pagedCore.tileSize;
    const key = ((row / ts) | 0) * pagedCore.tilesX + ((col / ts) | 0);
    requestPagedTile(pagedCore, key);
  }

  async function peekCoreMeta(file) {
    const headBuf = await file.slice(0, 12).arrayBuffer();
    const magic = new TextDecoder().decode(new Uint8Array(headBuf, 0, 8));
    if (magic !== 'PPACK001' && magic !== 'PPACK002') throw new Error('Not a valid .ppack core file');
    const metaLen = new DataView(headBuf).getUint32(8, true);
    const meta = JSON.parse(new TextDecoder().decode(await file.slice(12, 12 + metaLen).arrayBuffer()));
    return { magic, name: meta.name || file.name, ramMB: await coreRam(file, magic, metaLen, meta) };
  }

  async function loadCorePPack(file, pinned, forceRecenter = false) {
    const headBuf = await file.slice(0, 12).arrayBuffer();
    const magic = new TextDecoder().decode(new Uint8Array(headBuf, 0, 8));
    if (magic !== 'PPACK001' && magic !== 'PPACK002') throw new Error('Not a valid .ppack core file');
    const metaLen = new DataView(headBuf).getUint32(8, true);
    const meta = JSON.parse(new TextDecoder().decode(await file.slice(12, 12 + metaLen).arrayBuffer()));

    if (magic === 'PPACK001') {
      const flowStart = 12 + metaLen;
      const flowBlob = file.slice(flowStart, flowStart + meta.flowGzipLen);
      const reefBlob = file.slice(flowStart + meta.flowGzipLen, flowStart + meta.flowGzipLen + meta.reefJpgLen, 'image/jpeg');

      const ds = new DecompressionStream('gzip');
      const [rawBuf, bmp] = await Promise.all([
        new Response(flowBlob.stream().pipeThrough(ds)).arrayBuffer(),
        createImageBitmap(reefBlob),
      ]);
      reefImg = bmp;

      const dv = new DataView(rawBuf);
      const hdrLen = dv.getUint32(0, true);
      H = JSON.parse(new TextDecoder().decode(new Uint8Array(rawBuf, 4, hdrLen)));
      appLog('PACK', `${file.name} [${magic}] ${H.nx}x${H.ny} eta=${H.nx_e}x${H.ny_e} mllw=${H.mllwOffset ?? '?'} consts=${(H.constituents || []).length}`);
      let off = 4 + hdrLen;
      const nCells = H.nx * H.ny;
      depthU8 = new Uint8Array(rawBuf, off, nCells); off += nCells;
      uvQ = new Int8Array(rawBuf, off, 26 * nCells); off += 26 * nCells;
      etaPlanes = new Float32Array(rawBuf, off, 13 * H.nx_e * H.ny_e);
      pagedCore = null;
      coreLoadGen++;

      WX.initTerrainFromCore(H, depthU8);
    } else {
      const ovBlob = file.slice(meta.overviewOffset, meta.overviewOffset + meta.overviewLen);
      const reefBlob = file.slice(meta.reefOffset, meta.reefOffset + meta.reefLen, 'image/jpeg');
      const idxBlob = file.slice(meta.indexOffset, meta.indexOffset + meta.indexLen);

      const [ovBuf, bmp, idxBuf] = await Promise.all([
        ovBlob.arrayBuffer(),
        createImageBitmap(reefBlob),
        idxBlob.arrayBuffer(),
      ]);
      reefImg = bmp;
      H = meta;
      appLog('PACK', `${file.name} [${magic}] ${H.nx}x${H.ny} tiles=${H.tileCount || 0} eta=${H.nx_e}x${H.ny_e} mllw=${H.mllwOffset ?? '?'} consts=${(H.constituents || []).length}`);

      const ovN = H.ovNx * H.ovNy;
      const ovDepthU8 = new Uint8Array(ovBuf, 0, ovN);
      const ovUvI8 = new Int8Array(ovBuf, ovN, ovN * 26);
      etaPlanes = new Float32Array(ovBuf, H.etaRelOffset, 13 * H.nx_e * H.ny_e);

      const idxDv = new DataView(idxBuf);
      const tileIndex = new Map();
      const tCount = H.tileCount || ((idxBuf.byteLength / 12) | 0);
      for (let i = 0; i < tCount; i++) {
        const key = idxDv.getUint32(i * 12, true);
        const off = idxDv.getUint32(i * 12 + 4, true);
        const len = idxDv.getUint32(i * 12 + 8, true);
        tileIndex.set(key, { off, len });
      }

      depthU8 = null;
      uvQ = null;
      pagedCore = {
        file,
        tileSize: H.tileSize,
        tilesX: H.tilesX,
        tilesY: H.tilesY,
        ovFactor: H.ovFactor,
        ovNx: H.ovNx,
        ovNy: H.ovNy,
        ovDepthU8,
        ovUvI8,
        codec: H.tileCodec || 'raw',
        index: tileIndex,
        cache: new Map(),
        inflight: new Map(),
        maxTiles: 28,
        gen: ++coreLoadGen,
      };

      WX.initTerrainFromCore({ ...H, nx: H.ovNx, ny: H.ovNy }, ovDepthU8);
    }

    if (applyRegion(H.mercBounds[1] < 0 ? 'tas' : 'palau')) { routeAnalysis = null; loadRegionAssets(); syncMapPacks(); }
    activeCoreFilename = file.name;
    try { localStorage.setItem('palau_active_core_v1', file.name); } catch (_) {}
    rememberCore(file.name);
    loadedPacks.set(file.name, { filename: file.name, kind: 'core', name: meta.name || '50m Currents + Reef', size: file.size, pinned, file, magic, ramMB: await coreRam(file, magic, metaLen, meta) });
    renderPackPick();
    const stEl = document.getElementById('appStatus');
    if (stEl) stEl.textContent = meta.name || file.name;
    updateActiveHarmonicWeights();
    if (routePoints.length >= 2) recomputeRoute(false);
    const [bx0, by0, bx1, by1] = H.mercBounds;
    const outOfView = view.cx === 0 || view.cx < bx0 || view.cx > bx1 || view.cy < by0 || view.cy > by1;
    if (forceRecenter || outOfView) jumpPreset('full'); else renderStaticLayers();
    drawTideChart();
    if (tapPt) updateTapCard();
  }

  async function loadTilePack(file, pinned) {
    const headBuf = await file.slice(0, 16).arrayBuffer();
    const magic = new TextDecoder().decode(new Uint8Array(headBuf, 0, 8));
    if (magic !== 'PTILES01') throw new Error('Not a valid .ptiles map pack');
    const dv = new DataView(headBuf);
    const metaLen = dv.getUint32(8, true);
    const count = dv.getUint32(12, true);
    const meta = JSON.parse(new TextDecoder().decode(await file.slice(16, 16 + metaLen).arrayBuffer()));
    const idxStart = 16 + metaLen;
    const idxBuf = await file.slice(idxStart, idxStart + count * 24).arrayBuffer();
    const layerId = meta.id || file.name.replace(/\.ptiles$/i, '');
    const rec = {
      filename: file.name, kind: 'tiles', name: `${meta.name} (z${meta.minZoom}-${meta.maxZoom})`,
      size: file.size, pinned, layerId, file,
    };
    loadedPacks.set(file.name, rec);
    if (regionOfPack(rec) !== RG.cur().id) return;

    const prev = tileLayers.get(layerId);
    if (prev) { for (const v of prev.cache.values()) if (v && v.close) v.close(); }

    tileLayers.set(layerId, {
      id: layerId, name: meta.name || layerId, filename: file.name,
      minZoom: meta.minZoom, maxZoom: meta.maxZoom, mime: meta.mime || '',
      count, file, idxView: new DataView(idxBuf), cache: new Map(),
    });
    refreshLayerDropdown();
    if (activeLayerId === layerId) drawBasemap();
  }

  function findTileInPack(layer, z, x, y) {
    const target = z * STRIDE_Z + x * STRIDE_X + y;
    const iv = layer.idxView;
    let lo = 0, hi = layer.count - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >>> 1;
      const k = iv.getFloat64(mid * 24, true);
      if (k === target) return [iv.getFloat64(mid * 24 + 8, true), iv.getUint32(mid * 24 + 16, true)];
      if (k < target) lo = mid + 1; else hi = mid - 1;
    }
    return null;
  }

  function requestTileDecode(layer, z, x, y, rec) {
    const key = `${z}/${x}/${y}`;
    if (layer.cache.has(key)) return;
    layer.cache.set(key, 'loading');
    const blob = layer.mime
      ? layer.file.slice(rec[0], rec[0] + rec[1], layer.mime)
      : layer.file.slice(rec[0], rec[0] + rec[1]);
    createImageBitmap(blob).then((bmp) => {
      if (layer.cache.size > 96) {
        const firstKey = layer.cache.keys().next().value;
        const old = layer.cache.get(firstKey);
        if (old && old.close) old.close();
        layer.cache.delete(firstKey);
      }
      layer.cache.set(key, bmp);
      if (activeLayerId === layer.id) drawBasemap();
    }).catch(() => layer.cache.delete(key));
  }

  function refreshLayerDropdown() {
    const sel = document.getElementById('layerSelect');
    const prevVal = activeLayerId;
    sel.innerHTML = '<option value="reef">Reef & Islands</option>';
    for (const [id, lyr] of tileLayers) {
      const opt = document.createElement('option');
      opt.value = id; opt.textContent = lyr.name;
      sel.appendChild(opt);
    }
    if (prevVal === 'reef' || tileLayers.has(prevVal)) sel.value = prevVal;
    else { activeLayerId = 'reef'; sel.value = 'reef'; }
  }

  // --- Astronomical synthesis ---
  function computeWeightsAtUtcMs(utcMs, outWc, outWs) {
    const msArr = H.astroMonthsMs;
    let m0 = 0, lo = 0, hi = msArr.length - 2;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (msArr[mid] <= utcMs) { m0 = mid; lo = mid + 1; } else { hi = mid - 1; }
    }
    const m1 = Math.min(m0 + 1, msArr.length - 1);
    const dt0Hr = (utcMs - msArr[m0]) / 3600000.0;
    const dt1Hr = (utcMs - msArr[m1]) / 3600000.0;
    const alpha = m1 > m0 ? Math.max(0, Math.min(1, (utcMs - msArr[m0]) / (msArr[m1] - msArr[m0]))) : 0;

    const c10 = new Float64Array(10), s10 = new Float64Array(10);
    for (let k = 0; k < 10; k++) {
      const om = H.omegaRadHr[k];
      const c0 = H.astroC[k][m0], s0 = H.astroS[k][m0], c1 = H.astroC[k][m1], s1 = H.astroS[k][m1];
      const a0 = Math.hypot(c0, s0), p0 = Math.atan2(s0, c0) + om * dt0Hr;
      const a1 = Math.hypot(c1, s1), p1 = Math.atan2(s1, c1) + om * dt1Hr;
      c10[k] = (1 - alpha) * a0 * Math.cos(p0) + alpha * a1 * Math.cos(p1);
      s10[k] = (1 - alpha) * a0 * Math.sin(p0) + alpha * a1 * Math.sin(p1);
    }
    for (let k = 0; k < 6; k++) { outWc[k] = c10[k]; outWs[k] = s10[k]; }
    for (let i = 0; i < H.inferred.length; i++) {
      const inf = H.inferred[i], p = inf.parent_idx, cc = c10[6 + i], ss = s10[6 + i];
      outWc[p] += inf.re * cc + inf.im * ss;
      outWs[p] += -inf.im * cc + inf.re * ss;
    }
  }

  function getSelectedUtcMs() {
    const [Y, M, D] = selDateStr.split('-').map(Number);
    return RG.toUtc(Date.UTC(Y, M - 1, D, 0, 0, 0)) + selMin * 60000;
  }

  function updateActiveHarmonicWeights() {
    const utcMs = getSelectedUtcMs();
    if (H) {
      computeWeightsAtUtcMs(utcMs, curWc, curWs);
      const sc = H.uvScales;
      uWeights[0] = sc[0]; vWeights[0] = sc[1];
      for (let k = 0; k < 6; k++) {
        uWeights[1 + 2 * k] = sc[2 + 2 * k] * curWc[k];
        uWeights[2 + 2 * k] = sc[3 + 2 * k] * curWs[k];
        vWeights[1 + 2 * k] = sc[14 + 2 * k] * curWc[k];
        vWeights[2 + 2 * k] = sc[15 + 2 * k] * curWs[k];
      }
      currentMalakalEtaMsl = evalMalakalMllw(curWc, curWs) - H.mllwOffset;
    } else {
      currentMalakalEtaMsl = 0;
    }
    WX.prepareFieldAt(utcMs, currentMalakalEtaMsl);
    updateWxBadges();
  }

  function updateWxBadges() {
    const dot = document.getElementById('wxDot');
    const notice = document.getElementById('wxNotice');
    const covered = WX.isUtcCovered(getSelectedUtcMs());
    if (!WX.hasPack()) {
      dot.className = 'wxDot';
    } else if (covered) {
      dot.className = 'wxDot live';
    } else {
      dot.className = 'wxDot stale';
    }
    const needsWx = activeMode !== 'tides';
    if (needsWx && !covered) {
      notice.textContent = WX.hasPack()
        ? 'Selected date is outside cached forecast · Tap Wx'
        : 'No offline weather cached yet · Tap to fetch Open-Meteo';
      notice.classList.add('show');
    } else {
      notice.classList.remove('show');
    }
  }

  function updateLegend() {
    const cfg = MODE_LEGENDS[activeMode] || MODE_LEGENDS.tides;
    const [kind, top] = activeMode === 'wind' ? ['wind', 48] : activeMode === 'waves' ? ['height', 3.2] : ['cur', 2];
    document.getElementById('legTop').innerHTML = `<b>${U.f(kind, top)}+</b> ${U.lab(kind)}`;
    document.getElementById('legBot').innerHTML = `<b>0</b> ${U.lab(kind)}`;
    document.getElementById('legBar').style.background = cfg.grad;
  }

  function samplePagedCell(col, row) {
    const pc = pagedCore;
    const ts = pc.tileSize;
    const tx = (col / ts) | 0, ty = (row / ts) | 0;
    const key = ty * pc.tilesX + tx;
    const tile = pc.cache.get(key);
    if (tile) {
      const base = ((row - ty * ts) * ts + (col - tx * ts)) * 27;
      const d8 = tile.u8[base];
      return d8 === 0 ? null : [d8, tile.i8, base + 1];
    }
    if (!pc.index.has(key)) return null;
    const ox = Math.min(pc.ovNx - 1, (col / pc.ovFactor) | 0);
    const oy = Math.min(pc.ovNy - 1, (row / pc.ovFactor) | 0);
    const oi = oy * pc.ovNx + ox;
    const d8 = pc.ovDepthU8[oi];
    return d8 === 0 ? null : [d8, pc.ovUvI8, oi * 26];
  }

  function sampleFlow(mx, my) {
    if (!H) return null;
    const [x0, y0, x1, y1] = H.mercBounds;
    const col = ((mx - x0) / (x1 - x0) * H.nx) | 0;
    const row = ((y1 - my) / (y1 - y0) * H.ny) | 0;
    if (col < 0 || col >= H.nx || row < 0 || row >= H.ny) return null;
    if (pagedCore) {
      const cell = samplePagedCell(col, row);
      if (!cell) return null;
      const d8 = cell[0], arr = cell[1], off = cell[2];
      let u = uWeights[0] * sqrtLUT[arr[off] + 127];
      let v = vWeights[0] * sqrtLUT[arr[off + 1] + 127];
      for (let k = 0; k < 6; k++) {
        u += uWeights[1 + 2 * k] * sqrtLUT[arr[off + 2 + 2 * k] + 127] + uWeights[2 + 2 * k] * sqrtLUT[arr[off + 3 + 2 * k] + 127];
        v += vWeights[1 + 2 * k] * sqrtLUT[arr[off + 14 + 2 * k] + 127] + vWeights[2 + 2 * k] * sqrtLUT[arr[off + 15 + 2 * k] + 127];
      }
      const ds = (d8 - 1) / 254.0;
      return [u, v, ds * ds * 50.0];
    }
    const idx = row * H.nx + col;
    const d8 = depthU8[idx];
    if (d8 === 0) return null;
    const stride = H.nx * H.ny;
    let u = uWeights[0] * sqrtLUT[uvQ[idx] + 127];
    let v = vWeights[0] * sqrtLUT[uvQ[stride + idx] + 127];
    let pU = 2 * stride + idx, pV = 14 * stride + idx;
    for (let k = 0; k < 6; k++) {
      u += uWeights[1 + 2 * k] * sqrtLUT[uvQ[pU] + 127] + uWeights[2 + 2 * k] * sqrtLUT[uvQ[pU + stride] + 127];
      v += vWeights[1 + 2 * k] * sqrtLUT[uvQ[pV] + 127] + vWeights[2 + 2 * k] * sqrtLUT[uvQ[pV + stride] + 127];
      pU += 2 * stride; pV += 2 * stride;
    }
    const ds = (d8 - 1) / 254.0;
    return [u, v, ds * ds * 50.0];
  }

  function sampleFlowMercAtWeights(mx, my, wc, ws) {
    if (!H) return null;
    const [x0, y0, x1, y1] = H.mercBounds;
    const col = ((mx - x0) / (x1 - x0) * H.nx) | 0;
    const row = ((y1 - my) / (y1 - y0) * H.ny) | 0;
    if (col < 0 || col >= H.nx || row < 0 || row >= H.ny) return null;
    const sc = H.uvScales;
    if (pagedCore) {
      const cell = samplePagedCell(col, row);
      if (!cell) return null;
      const d8 = cell[0], arr = cell[1], off = cell[2];
      let u = sc[0] * sqrtLUT[arr[off] + 127], v = sc[1] * sqrtLUT[arr[off + 1] + 127];
      for (let k = 0; k < 6; k++) {
        u += sc[2 + 2 * k] * wc[k] * sqrtLUT[arr[off + 2 + 2 * k] + 127] + sc[3 + 2 * k] * ws[k] * sqrtLUT[arr[off + 3 + 2 * k] + 127];
        v += sc[14 + 2 * k] * wc[k] * sqrtLUT[arr[off + 14 + 2 * k] + 127] + sc[15 + 2 * k] * ws[k] * sqrtLUT[arr[off + 15 + 2 * k] + 127];
      }
      const ds = (d8 - 1) / 254.0;
      return [u, v, ds * ds * 50.0];
    }
    const idx = row * H.nx + col;
    const d8 = depthU8[idx];
    if (d8 === 0) return null;
    const stride = H.nx * H.ny;
    let u = sc[0] * sqrtLUT[uvQ[idx] + 127], v = sc[1] * sqrtLUT[uvQ[stride + idx] + 127];
    let pU = 2 * stride + idx, pV = 14 * stride + idx;
    for (let k = 0; k < 6; k++) {
      u += sc[2 + 2 * k] * wc[k] * sqrtLUT[uvQ[pU] + 127] + sc[3 + 2 * k] * ws[k] * sqrtLUT[uvQ[pU + stride] + 127];
      v += sc[14 + 2 * k] * wc[k] * sqrtLUT[uvQ[pV] + 127] + sc[15 + 2 * k] * ws[k] * sqrtLUT[uvQ[pV + stride] + 127];
      pU += 2 * stride; pV += 2 * stride;
    }
    const ds = (d8 - 1) / 254.0;
    return [u, v, ds * ds * 50.0];
  }

  function sampleFlowAtUtc(col, row, wc, ws) {
    const sc = H.uvScales;
    if (pagedCore) {
      const cell = samplePagedCell(col, row);
      if (!cell) return [0, 0];
      const arr = cell[1], off = cell[2];
      let u = sc[0] * sqrtLUT[arr[off] + 127], v = sc[1] * sqrtLUT[arr[off + 1] + 127];
      for (let k = 0; k < 6; k++) {
        u += sc[2 + 2 * k] * wc[k] * sqrtLUT[arr[off + 2 + 2 * k] + 127] + sc[3 + 2 * k] * ws[k] * sqrtLUT[arr[off + 3 + 2 * k] + 127];
        v += sc[14 + 2 * k] * wc[k] * sqrtLUT[arr[off + 14 + 2 * k] + 127] + sc[15 + 2 * k] * ws[k] * sqrtLUT[arr[off + 15 + 2 * k] + 127];
      }
      return [u, v];
    }
    const idx = row * H.nx + col;
    if (depthU8[idx] === 0) return [0, 0];
    const stride = H.nx * H.ny;
    let u = sc[0] * sqrtLUT[uvQ[idx] + 127], v = sc[1] * sqrtLUT[uvQ[stride + idx] + 127];
    let pU = 2 * stride + idx, pV = 14 * stride + idx;
    for (let k = 0; k < 6; k++) {
      u += sc[2 + 2 * k] * wc[k] * sqrtLUT[uvQ[pU] + 127] + sc[3 + 2 * k] * ws[k] * sqrtLUT[uvQ[pU + stride] + 127];
      v += sc[14 + 2 * k] * wc[k] * sqrtLUT[uvQ[pV] + 127] + sc[15 + 2 * k] * ws[k] * sqrtLUT[uvQ[pV + stride] + 127];
      pU += 2 * stride; pV += 2 * stride;
    }
    return [u, v];
  }

  function sampleEtaMsl(mx, my, wc, ws) {
    const [x0, y0, x1, y1] = H.mercBounds;
    const c = Math.max(0, Math.min(H.nx_e - 1, ((mx - x0) / (x1 - x0) * H.nx_e) | 0));
    const r = Math.max(0, Math.min(H.ny_e - 1, ((y1 - my) / (y1 - y0) * H.ny_e) | 0));
    const idx = r * H.nx_e + c, st = H.nx_e * H.ny_e;
    let e = etaPlanes[idx];
    for (let k = 0; k < 6; k++) e += etaPlanes[(1 + 2 * k) * st + idx] * wc[k] + etaPlanes[(2 + 2 * k) * st + idx] * ws[k];
    return e;
  }

  function evalMalakalMllw(wc, ws) {
    const mh = H.malakalEtaH;
    let e = mh[0];
    for (let k = 0; k < 6; k++) e += mh[1 + 2 * k] * wc[k] + mh[2 + 2 * k] * ws[k];
    return e + H.mllwOffset;
  }

  function speedColorRGBA(kt) {
    const t = Math.max(0, Math.min(1, kt / 2.0));
    let r, g, b;
    if (t < 0.25) { const f = t / 0.25; r = 34 + 18 * f; g = 211; b = 238 - 85 * f; }
    else if (t < 0.50) { const f = (t - 0.25) / 0.25; r = 52 + 198 * f; g = 211 - 7 * f; b = 153 - 132 * f; }
    else if (t < 0.75) { const f = (t - 0.50) / 0.25; r = 250 + f; g = 204 - 58 * f; b = 21 + 39 * f; }
    else if (t < 0.92) { const f = (t - 0.75) / 0.17; r = 251 - 12 * f; g = 146 - 78 * f; b = 60 + 8 * f; }
    else { const f = (t - 0.92) / 0.08; r = 239 - 7 * f; g = 68 + 53 * f; b = 68 + 181 * f; }
    return [r | 0, g | 0, b | 0];
  }

  // --- Rendering ---
  function drawBasemap() {
    baseCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
    baseCtx.fillStyle = '#071622';
    baseCtx.fillRect(0, 0, cssW, cssH);

    if (reefImg && H) {
      const [x0, y0, x1, y1] = H.mercBounds;
      const [sx0, sy0] = mercToScreen(x0, y1);
      const [sx1, sy1] = mercToScreen(x1, y0);
      baseCtx.drawImage(reefImg, sx0, sy0, sx1 - sx0, sy1 - sy0);
    }

    const lyr = tileLayers.get(activeLayerId);
    if (!lyr) return;

    const idealZ = Math.round(Math.log2((2 * MAX_MERC) / (256 * view.mpp)));
    const z = Math.max(lyr.minZoom, Math.min(lyr.maxZoom, idealZ));
    const nTiles = 1 << z;
    const tileSpan = (2 * MAX_MERC) / nTiles;
    const [mxL, myT] = screenToMerc(0, 0);
    const [mxR, myB] = screenToMerc(cssW, cssH);
    const tx0 = Math.max(0, Math.floor((mxL + MAX_MERC) / tileSpan));
    const tx1 = Math.min(nTiles - 1, Math.floor((mxR + MAX_MERC) / tileSpan));
    const ty0 = Math.max(0, Math.floor((MAX_MERC - myT) / tileSpan));
    const ty1 = Math.min(nTiles - 1, Math.floor((MAX_MERC - myB) / tileSpan));

    for (let tx = tx0; tx <= tx1; tx++) {
      for (let ty = ty0; ty <= ty1; ty++) {
        const xL = -MAX_MERC + tx * tileSpan;
        const yT = MAX_MERC - ty * tileSpan;
        const [sx, sy] = mercToScreen(xL, yT);
        const sz = tileSpan / view.mpp;

        let drew = false, requestedExact = false;
        const exactRec = findTileInPack(lyr, z, tx, ty);
        if (exactRec) {
          const bmp = lyr.cache.get(`${z}/${tx}/${ty}`);
          if (bmp && bmp !== 'loading') {
            baseCtx.drawImage(bmp, sx, sy, sz + 0.6, sz + 0.6);
            drew = true;
          } else {
            requestTileDecode(lyr, z, tx, ty, exactRec);
            requestedExact = true;
          }
        }
        if (!drew) {
          for (let pz = z - 1; pz >= lyr.minZoom; pz--) {
            const shift = z - pz;
            const px = tx >> shift, py = ty >> shift;
            const pRec = findTileInPack(lyr, pz, px, py);
            if (!pRec) continue;
            const pBmp = lyr.cache.get(`${pz}/${px}/${py}`);
            if (pBmp && pBmp !== 'loading') {
              const sc = 1 << shift;
              const cw = pBmp.width / sc, ch = pBmp.height / sc;
              baseCtx.drawImage(pBmp, (tx & (sc - 1)) * cw, (ty & (sc - 1)) * ch, cw, ch, sx, sy, sz + 0.6, sz + 0.6);
              break;
            } else if (!requestedExact) {
              requestTileDecode(lyr, pz, px, py, pRec);
              break;
            }
          }
        }
      }
    }
  }

  const heatOff = document.createElement('canvas');
  const heatOffCtx = heatOff.getContext('2d');
  let heatBounds = null;

  const squallOff = document.createElement('canvas');
  const squallOffCtx = squallOff.getContext('2d');
  let squallBounds = null;

  function drawHeatmapFast() {
    heatCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
    heatCtx.clearRect(0, 0, cssW, cssH);
    heatCtx.imageSmoothingEnabled = true;
    if (showHeat && heatBounds && heatOff.width > 0) {
      const [sx0, sy0] = mercToScreen(heatBounds[0], heatBounds[3]);
      const [sx1, sy1] = mercToScreen(heatBounds[2], heatBounds[1]);
      heatCtx.drawImage(heatOff, sx0, sy0, sx1 - sx0, sy1 - sy0);
    }
    if (showSqualls && squallBounds && squallOff.width > 0) {
      const [sx0, sy0] = mercToScreen(squallBounds[0], squallBounds[3]);
      const [sx1, sy1] = mercToScreen(squallBounds[2], squallBounds[1]);
      heatCtx.drawImage(squallOff, sx0, sy0, sx1 - sx0, sy1 - sy0);
    }
  }

  function drawSquallOverlay(curBounds, utcMs) {
    if (!showSqualls || !WX.prepareFieldAt(utcMs, currentMalakalEtaMsl)) {
      squallBounds = null;
      return;
    }
    const scale = 6;
    const sw = Math.max(1, Math.ceil(cssW / scale)), sh = Math.max(1, Math.ceil(cssH / scale));
    if (squallOff.width !== sw || squallOff.height !== sh) { squallOff.width = sw; squallOff.height = sh; }
    const img = squallOffCtx.createImageData(sw, sh), data = img.data;
    let hasRain = false;

    for (let py = 0; py < sh; py++) {
      const my = view.cy - ((py + 0.5) * scale - cssH * 0.5) * view.mpp;
      for (let px = 0; px < sw; px++) {
        const mx = view.cx + ((px + 0.5) * scale - cssW * 0.5) * view.mpp;
        const s = WX.sampleAtMerc(mx, my, utcMs, currentMalakalEtaMsl, 0, 0);
        if (!s || !s.valid || s.precipMm < 0.25) continue;
        hasRain = true;
        const o = (py * sw + px) * 4;
        const isStorm = (s.wxCode >= 95) || s.wxIcon === '⛈' || s.precipMm >= 6.0;
        const streak = ((px + py * 2) % 5 === 0) ? 1.24 : 0.86;
        if (isStorm) {
          data[o] = 192; data[o + 1] = 110; data[o + 2] = 252;
          data[o + 3] = Math.min(120, Math.round((48 + Math.min(14, s.precipMm) * 5.2) * streak));
        } else {
          const [r, g, b] = WX.rainColorRGBA(s.precipMm);
          data[o] = r; data[o + 1] = g; data[o + 2] = b;
          data[o + 3] = Math.min(104, Math.round((28 + Math.min(10, s.precipMm) * 9.0) * streak));
        }
      }
    }

    if (!hasRain) {
      squallBounds = null;
      return;
    }
    squallOffCtx.putImageData(img, 0, 0);
    squallBounds = curBounds;
    heatCtx.imageSmoothingEnabled = true;
    heatCtx.drawImage(squallOff, 0, 0, cssW, cssH);
  }

  function drawHeatmap() {
    heatCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
    heatCtx.clearRect(0, 0, cssW, cssH);
    const curBounds = [
      view.cx - cssW * 0.5 * view.mpp,
      view.cy - cssH * 0.5 * view.mpp,
      view.cx + cssW * 0.5 * view.mpp,
      view.cy + cssH * 0.5 * view.mpp,
    ];
    const utcMs = getSelectedUtcMs();

    if (!showHeat) {
      heatBounds = null;
      drawSquallOverlay(curBounds, utcMs);
      return;
    }

    // --- TIDES MODE (50m harmonic current speed heatmap) ---
    if (activeMode === 'tides') {
      if (H) {
        const scale = 3;
        const hw = Math.max(1, Math.ceil(cssW / scale)), hh = Math.max(1, Math.ceil(cssH / scale));
        if (heatOff.width !== hw || heatOff.height !== hh) { heatOff.width = hw; heatOff.height = hh; }
        const img = heatOffCtx.createImageData(hw, hh), data = img.data;
        const [x0, y0, x1, y1] = H.mercBounds;
        const invW = H.nx / (x1 - x0), invH = H.ny / (y1 - y0);
        if (pagedCore) {
          prefetchVisibleTiles();
          const pc = pagedCore, ts = pc.tileSize, txN = pc.tilesX, ovF = pc.ovFactor, ovNx = pc.ovNx, ovNy = pc.ovNy;
          const ovD = pc.ovDepthU8, ovUV = pc.ovUvI8;
          for (let py = 0; py < hh; py++) {
            const my = view.cy - ((py + 0.5) * scale - cssH * 0.5) * view.mpp;
            const row = ((y1 - my) * invH) | 0;
            if (row < 0 || row >= H.ny) continue;
            const ty = (row / ts) | 0, lr = row - ty * ts, oy = Math.min(ovNy - 1, (row / ovF) | 0);
            for (let px = 0; px < hw; px++) {
              const mx = view.cx + ((px + 0.5) * scale - cssW * 0.5) * view.mpp;
              const col = ((mx - x0) * invW) | 0;
              if (col < 0 || col >= H.nx) continue;
              const tx = (col / ts) | 0, key = ty * txN + tx;
              const tile = pc.cache.get(key);
              let arr, off;
              if (tile) {
                const base = (lr * ts + (col - tx * ts)) * 27;
                if (tile.u8[base] === 0) continue;
                arr = tile.i8; off = base + 1;
              } else {
                if (!pc.index.has(key)) continue;
                const oi = oy * ovNx + Math.min(ovNx - 1, (col / ovF) | 0);
                if (ovD[oi] === 0) continue;
                arr = ovUV; off = oi * 26;
              }
              let u = uWeights[0] * sqrtLUT[arr[off] + 127], v = vWeights[0] * sqrtLUT[arr[off + 1] + 127];
              for (let k = 0; k < 6; k++) {
                u += uWeights[1 + 2 * k] * sqrtLUT[arr[off + 2 + 2 * k] + 127] + uWeights[2 + 2 * k] * sqrtLUT[arr[off + 3 + 2 * k] + 127];
                v += vWeights[1 + 2 * k] * sqrtLUT[arr[off + 14 + 2 * k] + 127] + vWeights[2 + 2 * k] * sqrtLUT[arr[off + 15 + 2 * k] + 127];
              }
              const kt = Math.hypot(u, v) * KT_PER_MS;
              if (kt < 0.08) continue;
              const [r, g, b] = speedColorRGBA(kt);
              const o = (py * hw + px) * 4;
              data[o] = r; data[o + 1] = g; data[o + 2] = b;
              data[o + 3] = Math.min(130, Math.round((kt - 0.08) / 1.4 * 120 + 20));
            }
          }
        } else {
          const stride = H.nx * H.ny;
          for (let py = 0; py < hh; py++) {
            const my = view.cy - ((py + 0.5) * scale - cssH * 0.5) * view.mpp;
            const row = ((y1 - my) * invH) | 0;
            if (row < 0 || row >= H.ny) continue;
            const baseRow = row * H.nx;
            for (let px = 0; px < hw; px++) {
              const mx = view.cx + ((px + 0.5) * scale - cssW * 0.5) * view.mpp;
              const col = ((mx - x0) * invW) | 0;
              if (col < 0 || col >= H.nx) continue;
              const idx = baseRow + col;
              if (depthU8[idx] === 0) continue;
              let u = uWeights[0] * sqrtLUT[uvQ[idx] + 127], v = vWeights[0] * sqrtLUT[uvQ[stride + idx] + 127];
              let pU = 2 * stride + idx, pV = 14 * stride + idx;
              for (let k = 0; k < 6; k++) {
                u += uWeights[1 + 2 * k] * sqrtLUT[uvQ[pU] + 127] + uWeights[2 + 2 * k] * sqrtLUT[uvQ[pU + stride] + 127];
                v += vWeights[1 + 2 * k] * sqrtLUT[uvQ[pV] + 127] + vWeights[2 + 2 * k] * sqrtLUT[uvQ[pV + stride] + 127];
                pU += 2 * stride; pV += 2 * stride;
              }
              const kt = Math.hypot(u, v) * KT_PER_MS;
              if (kt < 0.08) continue;
              const [r, g, b] = speedColorRGBA(kt);
              const o = (py * hw + px) * 4;
              data[o] = r; data[o + 1] = g; data[o + 2] = b;
              data[o + 3] = Math.min(130, Math.round((kt - 0.08) / 1.4 * 120 + 20));
            }
          }
        }
        heatOffCtx.putImageData(img, 0, 0);
        heatBounds = curBounds;
        heatCtx.imageSmoothingEnabled = true;
        heatCtx.drawImage(heatOff, 0, 0, cssW, cssH);
      } else {
        heatBounds = null;
      }
      drawSquallOverlay(curBounds, utcMs);
      return;
    }

    // --- WIND / WAVES MODES (Localized Windy-Style Heatmap) ---
    if (!WX.prepareFieldAt(utcMs, currentMalakalEtaMsl)) {
      heatBounds = null;
      squallBounds = null;
      return;
    }
    const scale = 5;
    const hw = Math.max(1, Math.ceil(cssW / scale)), hh = Math.max(1, Math.ceil(cssH / scale));
    if (heatOff.width !== hw || heatOff.height !== hh) { heatOff.width = hw; heatOff.height = hh; }
    const img = heatOffCtx.createImageData(hw, hh), data = img.data;

    for (let py = 0; py < hh; py++) {
      const my = view.cy - ((py + 0.5) * scale - cssH * 0.5) * view.mpp;
      for (let px = 0; px < hw; px++) {
        const mx = view.cx + ((px + 0.5) * scale - cssW * 0.5) * view.mpp;
        const fl = activeMode === 'waves' ? sampleFlow(mx, my) : null;
        const s = WX.sampleAtMerc(mx, my, utcMs, currentMalakalEtaMsl, fl ? fl[0] : 0, fl ? fl[1] : 0);
        if (!s) continue;
        const o = (py * hw + px) * 4;

        if (activeMode === 'wind') {
          const [r, g, b] = WX.windColorRGBA(s.windKt);
          data[o] = r; data[o + 1] = g; data[o + 2] = b;
          data[o + 3] = s.land ? 58 : 126;
        } else if (activeMode === 'waves') {
          if (s.land) continue;
          const [r, g, b] = WX.waveColorRGBA(s.waveH);
          data[o] = r; data[o + 1] = g; data[o + 2] = b;
          data[o + 3] = Math.min(148, Math.round(52 + s.waveH * 55));
        }
      }
    }
    heatOffCtx.putImageData(img, 0, 0);
    heatBounds = curBounds;
    heatCtx.imageSmoothingEnabled = true;
    heatCtx.drawImage(heatOff, 0, 0, cssW, cssH);
    drawSquallOverlay(curBounds, utcMs);
  }

  function drawArrow(ctx, x0, y0, x1, y1, color, width = 3, dashed = false) {
    ctx.save();
    if (dashed) ctx.setLineDash([6, 4]);
    ctx.strokeStyle = color; ctx.lineWidth = width; ctx.lineCap = 'round';
    ctx.beginPath(); ctx.moveTo(x0, y0); ctx.lineTo(x1, y1); ctx.stroke();
    ctx.setLineDash([]);
    const ang = Math.atan2(y1 - y0, x1 - x0);
    const hl = 8 + width;
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.lineTo(x1 - hl * Math.cos(ang - 0.42), y1 - hl * Math.sin(ang - 0.42));
    ctx.lineTo(x1 - hl * Math.cos(ang + 0.42), y1 - hl * Math.sin(ang + 0.42));
    ctx.closePath(); ctx.fill();
    ctx.restore();
  }

  function drawMarkers() {
    renderedMarkers = [];
    const labelBoxes = [];
    const collides = (x, y, w, h) => {
      for (const b of labelBoxes) {
        if (x < b[0] + b[2] && x + w > b[0] && y < b[1] + b[3] && y + h > b[1]) return true;
      }
      return false;
    };

    const allItems = [
      ...userPins.map((p) => ({ ...p, isUser: true, prio: 0 })),
      ...builtInPois.map((p) => ({ ...p, isUser: false, color: (CAT_META[p.cat] || CAT_META.custom).color })),
    ];

    uiCtx.font = '600 11px -apple-system, BlinkMacSystemFont, sans-serif';
    uiCtx.textAlign = 'center';

    for (const p of allItems) {
      if (!catVisible[p.cat] && !(p.isUser && catVisible.custom)) continue;
      if (!p.isUser) {
        if (p.prio >= 3 && view.mpp > 18) continue;
        if (p.prio === 2 && view.mpp > 42) continue;
      }
      const [mx, my] = lonLatToMerc(p.lon, p.lat);
      const [sx, sy] = mercToScreen(mx, my);
      const _hbM = document.getElementById('hudBottom'); const _botLim = _hbM ? _hbM.getBoundingClientRect().top - 4 : (cssH - 125); if (sx < -30 || sx > cssW + 30 || sy < 52 || sy > _botLim) continue;

      const meta = CAT_META[p.cat] || CAT_META.custom;
      const col = p.color || meta.color;

      if (p.cat === 'island' && !p.isUser) {
        const tw = uiCtx.measureText(p.name).width + 6;
        if (collides(sx - tw / 2, sy - 7, tw, 14)) continue;
        labelBoxes.push([sx - tw / 2, sy - 7, tw, 14]);
        uiCtx.fillStyle = 'rgba(4,15,25,0.82)'; uiCtx.fillText(p.name, sx + 1, sy + 1);
        uiCtx.fillStyle = 'rgba(226,240,250,0.86)'; uiCtx.fillText(p.name, sx, sy);
        renderedMarkers.push({ sx, sy, poi: p });
        continue;
      }

      const rad = p.isUser ? 8.5 : 7;
      uiCtx.beginPath(); uiCtx.arc(sx, sy, rad, 0, Math.PI * 2);
      uiCtx.fillStyle = col; uiCtx.fill();
      uiCtx.lineWidth = p.isUser ? 2 : 1.5;
      uiCtx.strokeStyle = '#06131d'; uiCtx.stroke();

      uiCtx.fillStyle = '#04131f';
      uiCtx.font = `800 ${p.isUser ? 10 : 9}px sans-serif`;
      uiCtx.fillText(meta.sym, sx, sy + 3.5);

      uiCtx.font = `${p.isUser ? '700' : '600'} 10.5px -apple-system, BlinkMacSystemFont, sans-serif`;
      const tw = uiCtx.measureText(p.name).width + 8;
      const lx = sx - tw / 2, ly = sy + rad + 2;
      if (p.isUser || view.mpp < 28 || !collides(lx, ly, tw, 14)) {
        if (!collides(lx, ly, tw, 14)) {
          labelBoxes.push([lx, ly, tw, 14]);
          uiCtx.fillStyle = 'rgba(4, 15, 25, 0.80)';
          uiCtx.fillRect(lx, ly, tw, 14);
          uiCtx.fillStyle = '#eef6fb';
          uiCtx.fillText(p.name, sx, ly + 10.5);
        }
      }
      renderedMarkers.push({ sx, sy, poi: p });
    }
  }

  function drawRouteOverlay() {
    renderedHazards = [];
    if (routePoints.length === 0) return;

    if (routeAnalysis && routeAnalysis.samples.length > 0) {
      const segColors = ['#34d399', '#facc15', '#fb923c', '#ef4444'];
      uiCtx.lineCap = 'round';
      for (const s of routeAnalysis.samples) {
        const [x0, y0] = mercToScreen(s.mx0, s.my0);
        const [x1, y1] = mercToScreen(s.mx1, s.my1);
        uiCtx.strokeStyle = 'rgba(4,15,25,0.85)'; uiCtx.lineWidth = 7;
        uiCtx.beginPath(); uiCtx.moveTo(x0, y0); uiCtx.lineTo(x1, y1); uiCtx.stroke();
        uiCtx.strokeStyle = segColors[s.severity] || '#34d399'; uiCtx.lineWidth = 4;
        uiCtx.beginPath(); uiCtx.moveTo(x0, y0); uiCtx.lineTo(x1, y1); uiCtx.stroke();
      }
    } else if (routePoints.length >= 2) {
      uiCtx.strokeStyle = '#38bdf8'; uiCtx.lineWidth = 3.5;
      uiCtx.beginPath();
      routePoints.forEach((pt, i) => {
        const [mx, my] = lonLatToMerc(pt.lon, pt.lat);
        const [sx, sy] = mercToScreen(mx, my);
        if (i === 0) uiCtx.moveTo(sx, sy); else uiCtx.lineTo(sx, sy);
      });
      uiCtx.stroke();
    }

    routePoints.forEach((pt, i) => {
      const [mx, my] = lonLatToMerc(pt.lon, pt.lat);
      const [sx, sy] = mercToScreen(mx, my);
      uiCtx.beginPath(); uiCtx.arc(sx, sy, i === 0 || i === routePoints.length - 1 ? 6.5 : 4.5, 0, Math.PI * 2);
      uiCtx.fillStyle = i === 0 ? '#34d399' : (i === routePoints.length - 1 ? '#f87171' : '#ffffff');
      uiCtx.fill();
      uiCtx.lineWidth = 2; uiCtx.strokeStyle = '#06131d'; uiCtx.stroke();
    });

    if (routeAnalysis && selectedHazardIdx >= 0 && routeAnalysis.hazards[selectedHazardIdx]) {
      const hz = routeAnalysis.hazards[selectedHazardIdx];
      const [sx, sy] = mercToScreen(hz.mx, hz.my);
      const arrowPx = 68;

      const cRad = (hz.cogDeg - 90) * Math.PI / 180;
      drawArrow(uiCtx, sx, sy, sx + Math.cos(cRad) * arrowPx, sy + Math.sin(cRad) * arrowPx, '#34d399', 2.5, true);

      if (hz.ferryDegAbs >= 3 && hz.holdable) {
        const sRad = (hz.steerDeg - 90) * Math.PI / 180;
        drawArrow(uiCtx, sx, sy, sx + Math.cos(sRad) * (arrowPx * 0.92), sy + Math.sin(sRad) * (arrowPx * 0.92), '#38bdf8', 3, false);
      }

      const vxUncomp = Math.sin(hz.cogDeg * Math.PI / 180) * routeAnalysis.paddleMs + hz.u;
      const vyUncomp = Math.cos(hz.cogDeg * Math.PI / 180) * routeAnalysis.paddleMs + hz.v;
      const uLen = Math.hypot(vxUncomp, vyUncomp);
      if (uLen > 0.05) {
        const scalePx = arrowPx / Math.max(0.5, routeAnalysis.paddleMs);
        const dxEnd = sx + vxUncomp * scalePx, dyEnd = sy - vyUncomp * scalePx;
        drawArrow(uiCtx, sx, sy, dxEnd, dyEnd, '#fb923c', 3, false);
        uiCtx.save();
        uiCtx.setLineDash([3, 3]);
        uiCtx.strokeStyle = 'rgba(248,113,113,0.9)'; uiCtx.lineWidth = 1.8;
        uiCtx.beginPath();
        uiCtx.moveTo(sx + Math.cos(cRad) * arrowPx, sy + Math.sin(cRad) * arrowPx);
        uiCtx.lineTo(dxEnd, dyEnd);
        uiCtx.stroke();
        uiCtx.restore();
      }
    }

    // Tricky Current / Wave Warning Badges (clickable)
    if (routeAnalysis && routeAnalysis.hazards.length > 0) {
      for (let i = 0; i < routeAnalysis.hazards.length; i++) {
        const hz = routeAnalysis.hazards[i];
        const [sx, sy] = mercToScreen(hz.mx, hz.my);
        const isSel = i === selectedHazardIdx;
        const r = isSel ? 14 : 11.5;

        uiCtx.beginPath();
        uiCtx.moveTo(sx, sy - r);
        uiCtx.lineTo(sx + r * 0.95, sy + r * 0.8);
        uiCtx.lineTo(sx - r * 0.95, sy + r * 0.8);
        uiCtx.closePath();
        uiCtx.fillStyle = hz.severity >= 3 ? '#ef4444' : '#f59e0b';
        uiCtx.fill();
        uiCtx.lineWidth = isSel ? 2.5 : 1.8;
        uiCtx.strokeStyle = isSel ? '#ffffff' : '#06131d';
        uiCtx.stroke();

        uiCtx.fillStyle = '#04131f';
        uiCtx.font = '800 10.5px sans-serif';
        uiCtx.textAlign = 'center';
        uiCtx.fillText(String(hz.num), sx, sy + r * 0.55);

        renderedHazards.push({ sx, sy, idx: i });
      }
    }
  }

  function drawUIOverlay() {
    uiCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
    uiCtx.clearRect(0, 0, cssW, cssH);

    drawMarkers();
    drawRouteOverlay();

    if (gpsPt) {
      const [sx, sy] = mercToScreen(gpsPt.mx, gpsPt.my);
      const accPx = Math.max(9, Math.min(65, (gpsPt.acc || 12) / view.mpp));
      uiCtx.beginPath(); uiCtx.arc(sx, sy, accPx, 0, Math.PI * 2);
      uiCtx.fillStyle = 'rgba(56, 189, 248, 0.20)'; uiCtx.fill();
      uiCtx.strokeStyle = 'rgba(56, 189, 248, 0.55)'; uiCtx.lineWidth = 1; uiCtx.stroke();
      if (Number.isFinite(gpsPt.cogDeg) && gpsPt.sogKt > 0.3) {
        const rad = (gpsPt.cogDeg - 90) * Math.PI / 180;
        uiCtx.fillStyle = 'rgba(56, 189, 248, 0.92)';
        uiCtx.beginPath();
        uiCtx.moveTo(sx + Math.cos(rad) * 18, sy + Math.sin(rad) * 18);
        uiCtx.lineTo(sx + Math.cos(rad + 2.4) * 9, sy + Math.sin(rad + 2.4) * 9);
        uiCtx.lineTo(sx + Math.cos(rad - 2.4) * 9, sy + Math.sin(rad - 2.4) * 9);
        uiCtx.closePath(); uiCtx.fill();
      }
      uiCtx.beginPath(); uiCtx.arc(sx, sy, 6.5, 0, Math.PI * 2);
      uiCtx.fillStyle = '#38bdf8'; uiCtx.fill();
      uiCtx.lineWidth = 2.5; uiCtx.strokeStyle = '#ffffff'; uiCtx.stroke();
    }

    if (tapPt) {
      const [sx, sy] = mercToScreen(tapPt.mx, tapPt.my);
      if (gpsPt) {
        const [gx, gy] = mercToScreen(gpsPt.mx, gpsPt.my);
        uiCtx.save();
        uiCtx.setLineDash([5, 5]);
        uiCtx.strokeStyle = 'rgba(52, 211, 153, 0.85)'; uiCtx.lineWidth = 2;
        uiCtx.beginPath(); uiCtx.moveTo(gx, gy); uiCtx.lineTo(sx, sy); uiCtx.stroke();
        uiCtx.restore();
      }
      const s = sampleFlow(tapPt.mx, tapPt.my);
      if (activeMode === 'tides' && s) {
        const spd = Math.hypot(s[0], s[1]);
        if (spd > 0.02) {
          const len = Math.min(48, 16 + spd * KT_PER_MS * 18);
          const ang = Math.atan2(-s[1], s[0]);
          drawArrow(uiCtx, sx, sy, sx + Math.cos(ang) * len, sy + Math.sin(ang) * len, '#ffffff', 2.8, false);
        }
      } else if (activeMode !== 'tides') {
        const wx = WX.sampleAtMerc(tapPt.mx, tapPt.my, getSelectedUtcMs(), currentMalakalEtaMsl, s ? s[0] : 0, s ? s[1] : 0);
        if (wx && wx.valid) {
          const vu = activeMode === 'waves' ? wx.waveU : wx.windU;
          const vv = activeMode === 'waves' ? wx.waveV : wx.windV;
          const mag = Math.hypot(vu, vv);
          if (mag > 0.05) {
            const len = activeMode === 'waves' ? Math.min(48, 16 + wx.waveH * 18) : Math.min(48, 14 + wx.windKt * 1.4);
            const ang = Math.atan2(-vv, vu);
            drawArrow(uiCtx, sx, sy, sx + Math.cos(ang) * len, sy + Math.sin(ang) * len, '#facc15', 2.8, false);
          }
        }
      }
      uiCtx.beginPath(); uiCtx.arc(sx, sy, 6, 0, Math.PI * 2);
      uiCtx.fillStyle = '#facc15'; uiCtx.fill();
      uiCtx.lineWidth = 2; uiCtx.strokeStyle = '#06131d'; uiCtx.stroke();
    }

    // Scale bar
    const targetM = view.mpp * 80;
    const [niceM, scaleText] = U.scaleBar(targetM);
    const barPx = niceM / view.mpp;
    const _hb = document.getElementById('hudBottom'); const _hbTop = _hb ? _hb.getBoundingClientRect().top : (cssH - 154); const bx = cssW - barPx - 14, by = Math.min(cssH - 58, _hbTop - 16);
    uiCtx.fillStyle = 'rgba(6, 19, 29, 0.72)';
    uiCtx.fillRect(bx - 6, by - 14, barPx + 12, 22);
    uiCtx.strokeStyle = '#e2f1fa'; uiCtx.lineWidth = 2;
    uiCtx.beginPath(); uiCtx.moveTo(bx, by + 4); uiCtx.lineTo(bx + barPx, by + 4); uiCtx.stroke();
    uiCtx.fillStyle = '#e2f1fa'; uiCtx.font = '700 10.5px sans-serif'; uiCtx.textAlign = 'right';
    uiCtx.fillText(scaleText, bx + barPx, by - 2);
    uiDrawExtras();
  }

  function resetParticles() {
    flowCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
    flowCtx.clearRect(0, 0, cssW, cssH);
    if (!showFlow) return;
    const [mxL, myT] = screenToMerc(0, 0), [mxR, myB] = screenToMerc(cssW, cssH);
    let xMin = mxL, xMax = mxR, yMin = myB, yMax = myT;
    if (H && activeMode === 'tides') {
      const [bx0, by0, bx1, by1] = H.mercBounds;
      xMin = Math.max(mxL, bx0); xMax = Math.min(mxR, bx1);
      yMin = Math.max(myB, by0); yMax = Math.min(myT, by1);
    }
    for (let i = 0; i < N_PARTICLES; i++) {
      pMx[i] = xMin + Math.random() * Math.max(1, xMax - xMin);
      pMy[i] = yMin + Math.random() * Math.max(1, yMax - yMin);
      pAge[i] = (Math.random() * 65) | 0;
    }
  }

  function renderStaticLayers() {
    drawBasemap();
    drawHeatmap();
    drawUIOverlay();
    resetParticles();
  }

  function resize() {
    cssW = mapWrap.clientWidth || window.innerWidth; cssH = mapWrap.clientHeight || window.innerHeight;
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    for (const c of [baseCanvas, heatCanvas, flowCanvas, uiCanvas]) {
      c.width = Math.round(cssW * dpr); c.height = Math.round(cssH * dpr);
    }
    renderStaticLayers();
    drawTideChart();
    if (tapPt) updateTapCard();
    if (selectedHazardIdx >= 0) renderDriftCard();
  }

  // --- Switchable Timelines (24h Detail, 7-Day Windy Overview & Mini) ---
  const WK_DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const WK_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

  function pwtMidnightUtc(utcMs) {
    const d = new Date(utcMs + RG.off(utcMs));
    return RG.toUtc(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), 0, 0, 0));
  }

  function getTimelineAnchor() {
    if (tapPt) {
      return {
        mx: tapPt.mx,
        my: tapPt.my,
        label: tapPt.poi ? tapPt.poi.name : 'Selected spot',
      };
    }
    const [mx, my] = lonLatToMerc(134.35, 7.18);
    return { mx, my, label: 'Rock Islands' };
  }

  function computeRainChipInfo(utcMs) {
    const anc = getTimelineAnchor();
    if (!WX.isUtcCovered(utcMs)) {
      return { shortTxt: WX.hasPack() ? 'Out of Wx' : 'Load Wx', cls: '', covered: false };
    }
    const nowS = WX.sampleAtMerc(anc.mx, anc.my, utcMs, 0, 0, 0);
    if (!nowS || !nowS.valid) return { shortTxt: 'Wx —', cls: '', covered: false };

    if (nowS.precipMm >= 0.3) {
      const storm = (nowS.wxCode >= 95) || nowS.wxIcon === '⛈' || nowS.precipMm >= 6.0;
      return {
        shortTxt: `${storm ? '⛈' : '🌧'} ${U.s('rain', nowS.precipMm)}/h`,
        cls: storm ? 'storm' : 'rain',
        covered: true,
      };
    }

    for (let h = 1; h <= 18; h++) {
      const t = utcMs + h * 3600000;
      if (!WX.isUtcCovered(t)) break;
      const s = WX.sampleAtMerc(anc.mx, anc.my, t, 0, 0, 0);
      if (s && s.valid && s.precipMm >= 0.35) {
        const d = new Date(t + RG.off(t));
        const hh = `${String(d.getUTCHours()).padStart(2, '0')}:00`;
        const storm = (s.wxCode >= 95) || s.wxIcon === '⛈' || s.precipMm >= 6.0;
        return {
          shortTxt: `${storm ? '⛈' : '🌦'} ${hh}`,
          cls: storm ? 'storm' : '',
          covered: true,
        };
      }
    }
    return { shortTxt: `${nowS.wxIcon || '☀'} Dry 18h+`, cls: '', covered: true };
  }

  function ensureWeekWindow(selUtc) {
    const meta = WX.getPackMeta();
    const spanMs = 7 * 86400000;
    if (weekStartUtcMs == null) {
      if (meta && selUtc >= pwtMidnightUtc(meta.startUtcMs) && selUtc < pwtMidnightUtc(meta.startUtcMs) + spanMs) {
        weekStartUtcMs = pwtMidnightUtc(meta.startUtcMs);
      } else {
        weekStartUtcMs = pwtMidnightUtc(selUtc);
      }
    } else if (selUtc < weekStartUtcMs || selUtc >= weekStartUtcMs + spanMs) {
      if (meta && selUtc >= pwtMidnightUtc(meta.startUtcMs) && selUtc < pwtMidnightUtc(meta.startUtcMs) + spanMs) {
        weekStartUtcMs = pwtMidnightUtc(meta.startUtcMs);
      } else {
        weekStartUtcMs = pwtMidnightUtc(selUtc);
      }
    }
    return weekStartUtcMs;
  }

  function drawMiniWindArrow(ctx, x, y, windFromDeg, len) {
    // Point arrow in direction wind blows TOWARD (matches map particles)
    const toRad = ((windFromDeg + 180) - 90) * Math.PI / 180;
    const dx = Math.cos(toRad), dy = Math.sin(toRad);
    const x0 = x - dx * (len * 0.5), y0 = y - dy * (len * 0.5);
    const x1 = x + dx * (len * 0.5), y1 = y + dy * (len * 0.5);
    ctx.save();
    ctx.strokeStyle = 'rgba(255,255,255,0.92)';
    ctx.fillStyle = 'rgba(255,255,255,0.92)';
    ctx.lineWidth = 1.4;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(x0, y0);
    ctx.lineTo(x1, y1);
    ctx.stroke();
    const ang = Math.atan2(y1 - y0, x1 - x0);
    const hl = 3.8;
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.lineTo(x1 - hl * Math.cos(ang - 0.55), y1 - hl * Math.sin(ang - 0.55));
    ctx.lineTo(x1 - hl * Math.cos(ang + 0.55), y1 - hl * Math.sin(ang + 0.55));
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  }

  function buildWeekCache(startUtc) {
    const anc = getTimelineAnchor();
    const meta = WX.getPackMeta();
    const key = [
      startUtc,
      Math.round(anc.mx / 200),
      Math.round(anc.my / 200),
      meta ? meta.fetchedAtUtcMs : 0,
      WX.isMicroEnabled() ? 1 : 0,
      H ? 1 : 0,
    ].join('|');
    if (weekCache && weekCache.key === key) return weekCache;

    const slots = [];
    let hasWx = false;
    for (let i = 0; i < 56; i++) {
      const utcMs = startUtc + i * 3 * 3600000;
      const s = WX.isUtcCovered(utcMs) ? WX.sampleAtMerc(anc.mx, anc.my, utcMs, 0, 0, 0) : null;
      if (s && s.valid) hasWx = true;
      slots.push({ utcMs, wx: (s && s.valid) ? s : null });
    }

    const days = [];
    const iconRank = (wx) => {
      if (!wx) return 0;
      if ((wx.wxCode >= 95) || wx.wxIcon === '⛈') return 5;
      if (wx.precipMm >= 2.0) return 4;
      if (wx.precipMm >= 0.3) return 3;
      if ((wx.cloudPct || 0) >= 65) return 2;
      return 1;
    };
    for (let d = 0; d < 7; d++) {
      const dUtc = startUtc + d * 86400000;
      const dt = new Date(dUtc + RG.off(dUtc));
      let maxWind = 0, maxGust = 0, maxWave = 0, rainSum = 0, bestRank = -1, dayIcon = '';
      let wxCount = 0;
      for (let k = 0; k < 8; k++) {
        const s = slots[d * 8 + k].wx;
        if (!s) continue;
        wxCount++;
        if (s.windKt > maxWind) maxWind = s.windKt;
        if (s.gustKt > maxGust) maxGust = s.gustKt;
        if (!s.land && s.waveH > maxWave) maxWave = s.waveH;
        rainSum += s.precipMm * 3;
        // Prefer daytime hours (06:00-18:00 -> k=2..6) for weather icon
        const r = iconRank(s) + (k >= 2 && k <= 6 ? 0.5 : 0);
        if (r > bestRank) { bestRank = r; dayIcon = s.wxIcon || '☀'; }
      }
      days.push({
        label: `${WK_DAYS[dt.getUTCDay()]} ${dt.getUTCDate()}`,
        maxWind,
        maxGust,
        maxWave,
        rainSum,
        icon: dayIcon,
        hasWx: wxCount > 0,
      });
    }

    let tides = null;
    if (H) {
      tides = new Float32Array(169);
      const wc = new Float64Array(6), ws = new Float64Array(6);
      for (let h = 0; h <= 168; h++) {
        computeWeightsAtUtcMs(startUtc + h * 3600000, wc, ws);
        tides[h] = evalMalakalMllw(wc, ws);
      }
    }

    weekCache = { key, startUtc, slots, days, tides, hasWx, spotLabel: anc.label };
    return weekCache;
  }

  function drawWeekTimeline() {
    if (!weekCanvas || !weekCtx) return;
    const selUtc = getSelectedUtcMs();
    const startUtc = ensureWeekWindow(selUtc);
    const cache = buildWeekCache(startUtc);

    const rect = weekCanvas.getBoundingClientRect();
    const w = Math.max(180, Math.round(rect.width)), h = Math.max(90, Math.round(rect.height));
    weekCanvas.width = w * dpr; weekCanvas.height = h * dpr;
    weekCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
    weekCtx.clearRect(0, 0, w, h);

    const dayW = w / 7;
    const yHead = 18;
    const yRain = 46;
    const yWind = 82;
    const yBot = h;
    const selDayIdx = Math.max(0, Math.min(6, Math.floor((selUtc - startUtc) / 86400000)));

    // 1. Alternating day backgrounds & header strip
    for (let d = 0; d < 7; d++) {
      const x = d * dayW;
      if (d === selDayIdx) {
        weekCtx.fillStyle = 'rgba(56, 189, 248, 0.16)';
        weekCtx.fillRect(x, 0, dayW, yHead);
      } else if (d % 2 === 1) {
        weekCtx.fillStyle = 'rgba(255, 255, 255, 0.03)';
        weekCtx.fillRect(x, 0, dayW, h);
      }
      weekCtx.fillStyle = d === selDayIdx ? '#7dd3fc' : '#b7d4e5';
      weekCtx.font = d === selDayIdx ? '800 10px -apple-system, sans-serif' : '700 9.5px -apple-system, sans-serif';
      weekCtx.textAlign = 'center';
      weekCtx.fillText(cache.days[d].label, x + dayW * 0.5, 12.5);
    }

    // Horizontal band separators
    weekCtx.strokeStyle = 'rgba(148, 200, 230, 0.16)';
    weekCtx.lineWidth = 1;
    for (const y of [yHead, yRain, yWind]) {
      weekCtx.beginPath(); weekCtx.moveTo(0, y + 0.5); weekCtx.lineTo(w, y + 0.5); weekCtx.stroke();
    }

    if (cache.hasWx) {
      const slotW = w / 56;
      // 2. Rain bars & probability shading (yHead..yRain)
      for (let i = 0; i < 56; i++) {
        const s = cache.slots[i].wx;
        if (!s) continue;
        const x = i * slotW;
        if (s.precipProb >= 20) {
          const ph = Math.min(yRain - yHead - 3, (s.precipProb / 100) * (yRain - yHead - 4));
          weekCtx.fillStyle = 'rgba(56, 189, 248, 0.14)';
          weekCtx.fillRect(x, yRain - ph, slotW, ph);
        }
        if (s.precipMm >= 0.15) {
          const rh = Math.max(2, Math.min(yRain - yHead - 3, (s.precipMm / 8.0) * (yRain - yHead - 4)));
          const isStorm = (s.wxCode >= 95) || s.wxIcon === '⛈' || s.precipMm >= 6.0;
          weekCtx.fillStyle = isStorm ? 'rgba(216, 130, 255, 0.92)' : 'rgba(56, 189, 248, 0.88)';
          weekCtx.fillRect(x + 0.4, yRain - rh, Math.max(1.2, slotW - 0.8), rh);
        }
      }
      // Daily icons & rain totals
      for (let d = 0; d < 7; d++) {
        const info = cache.days[d];
        if (!info.hasWx) continue;
        const cx = (d + 0.5) * dayW;
        weekCtx.font = '12px sans-serif';
        weekCtx.textAlign = 'center';
        weekCtx.fillText(info.icon, cx, yHead + 14);
        if (info.rainSum >= 1.0) {
          weekCtx.font = '700 8.5px -apple-system, sans-serif';
          weekCtx.fillStyle = '#bae6fd';
          weekCtx.fillText(`${Math.round(info.rainSum)}mm`, cx, yRain - 2.5);
        }
      }

      // 3. Windy-style thermal wind ribbon + direction arrows (yRain..yWind)
      for (let i = 0; i < 56; i++) {
        const s = cache.slots[i].wx;
        if (!s) continue;
        const x = i * slotW;
        const [r, g, b] = WX.windColorRGBA(s.windKt);
        weekCtx.fillStyle = `rgba(${r},${g},${b},0.78)`;
        weekCtx.fillRect(x, yRain + 1, slotW + 0.6, yWind - yRain - 1);
        if (s.gustKt - s.windKt >= 4.5) {
          const [gr, gg, gb] = WX.windColorRGBA(s.gustKt);
          weekCtx.fillStyle = `rgba(${gr},${gg},${gb},0.92)`;
          weekCtx.fillRect(x, yRain + 1, slotW + 0.6, 4);
        }
      }
      const arrowOffsets = dayW >= 62 ? [2, 6] : [4];
      for (let d = 0; d < 7; d++) {
        const info = cache.days[d];
        if (!info.hasWx) continue;
        for (const k of arrowOffsets) {
          const s = cache.slots[d * 8 + k].wx;
          if (!s) continue;
          const ax = (d * 8 + k + 0.5) * slotW;
          drawMiniWindArrow(weekCtx, ax, yRain + 13, s.windFromDeg, 10);
        }
        const cx = (d + 0.5) * dayW;
        weekCtx.font = '800 9.5px -apple-system, sans-serif';
        weekCtx.textAlign = 'center';
        weekCtx.fillStyle = 'rgba(4,14,22,0.78)';
        weekCtx.fillText(`${Math.round(info.maxWind)}kt`, cx + 0.8, yWind - 4.2);
        weekCtx.fillStyle = '#ffffff';
        weekCtx.fillText(`${Math.round(info.maxWind)}kt`, cx, yWind - 5);
      }
    } else {
      // Friendly offline hint when no weather pack is loaded
      weekCtx.fillStyle = 'rgba(147, 180, 200, 0.78)';
      weekCtx.font = '600 11px -apple-system, sans-serif';
      weekCtx.textAlign = 'center';
      weekCtx.fillText('Tap Wx to load 7-day Wind, Rain & Swell forecast', w * 0.5, (yHead + yWind) * 0.5 + 3);
    }

    // 4. Bottom band: 7-day Spring/Neap Malakal Tide + Color-Coded Wave/Swell curve (yWind..yBot)
    if (cache.tides) {
      const yTide = (v) => yBot - 3 - ((v + 0.1) / 2.3) * (yBot - yWind - 7);
      weekCtx.beginPath();
      weekCtx.moveTo(0, yBot);
      for (let i = 0; i <= 168; i++) weekCtx.lineTo((i / 168) * w, yTide(cache.tides[i]));
      weekCtx.lineTo(w, yBot);
      weekCtx.closePath();
      weekCtx.fillStyle = 'rgba(56, 189, 248, 0.18)';
      weekCtx.fill();

      weekCtx.beginPath();
      for (let i = 0; i <= 168; i++) {
        const x = (i / 168) * w, y = yTide(cache.tides[i]);
        if (i === 0) weekCtx.moveTo(x, y); else weekCtx.lineTo(x, y);
      }
      weekCtx.strokeStyle = 'rgba(125, 211, 252, 0.55)';
      weekCtx.lineWidth = 1.1;
      weekCtx.stroke();
    }

    if (cache.hasWx) {
      const slotW = w / 56;
      let maxWaveScale = 1.6;
      for (let i = 0; i < 56; i++) {
        const s = cache.slots[i].wx;
        if (s && !s.land && s.waveH > maxWaveScale) maxWaveScale = s.waveH;
      }
      const yWv = (m) => yBot - 3 - Math.min(1, m / maxWaveScale) * (yBot - yWind - 14);
      weekCtx.lineWidth = 2.1;
      for (let i = 0; i < 55; i++) {
        const s0 = cache.slots[i].wx, s1 = cache.slots[i + 1].wx;
        if (!s0 || !s1 || s0.land || s1.land) continue;
        const [r, g, b] = WX.waveColorRGBA((s0.waveH + s1.waveH) * 0.5);
        weekCtx.strokeStyle = `rgb(${r},${g},${b})`;
        weekCtx.beginPath();
        weekCtx.moveTo((i + 0.5) * slotW, yWv(s0.waveH));
        weekCtx.lineTo((i + 1.5) * slotW, yWv(s1.waveH));
        weekCtx.stroke();
      }
      for (let d = 0; d < 7; d++) {
        const info = cache.days[d];
        if (!info.hasWx || info.maxWave <= 0.02) continue;
        weekCtx.font = '700 8.5px -apple-system, sans-serif';
        weekCtx.textAlign = 'center';
        weekCtx.fillStyle = '#e2f4ff';
        weekCtx.fillText(`${info.maxWave.toFixed(1)}m`, (d + 0.5) * dayW, yWind + 10);
      }
    }

    // Subtle left-edge band tags
    weekCtx.font = '700 7.5px -apple-system, sans-serif';
    weekCtx.textAlign = 'left';
    weekCtx.fillStyle = 'rgba(226, 244, 255, 0.55)';
    weekCtx.fillText('RAIN', 3, yHead + 9);
    weekCtx.fillText('WIND', 3, yRain + 9);
    weekCtx.fillText(cache.hasWx ? 'WAVE/TIDE' : 'TIDE', 3, yWind + 9);

    // Vertical day dividers
    weekCtx.strokeStyle = 'rgba(148, 200, 230, 0.24)';
    weekCtx.lineWidth = 1;
    for (let d = 1; d < 7; d++) {
      const x = Math.round(d * dayW) + 0.5;
      weekCtx.beginPath(); weekCtx.moveTo(x, 0); weekCtx.lineTo(x, h); weekCtx.stroke();
    }

    // Playhead cursor line + top caret
    const frac = Math.max(0, Math.min(1, (selUtc - startUtc) / (7 * 86400000)));
    const cx = frac * w;
    weekCtx.strokeStyle = '#ffffff';
    weekCtx.lineWidth = 2;
    weekCtx.beginPath(); weekCtx.moveTo(cx, 0); weekCtx.lineTo(cx, h); weekCtx.stroke();
    weekCtx.fillStyle = '#38bdf8';
    weekCtx.beginPath();
    weekCtx.moveTo(cx, 8); weekCtx.lineTo(cx - 5, 0); weekCtx.lineTo(cx + 5, 0);
    weekCtx.closePath(); weekCtx.fill();

    // Sync 7-day slider & live readout strip
    const wSlider = document.getElementById('weekSlider');
    if (wSlider) wSlider.value = String(Math.max(0, Math.min(335, Math.round((selUtc - startUtc) / 1800000))));
    const rd = document.getElementById('weekReadout');
    if (rd) {
      const anc = getTimelineAnchor();
      const s = WX.isUtcCovered(selUtc) ? WX.sampleAtMerc(anc.mx, anc.my, selUtc, currentMalakalEtaMsl, 0, 0) : null;
      if (s && s.valid) {
        const rainTxt = s.precipMm >= 0.2 ? ` · ${s.wxIcon} ${s.precipMm.toFixed(1)}mm` : ` · ${s.wxIcon}`;
        const wvTxt = s.land ? '' : ` · 🌊${s.waveH.toFixed(1)}m`;
        rd.textContent = `${tapPt ? '📍' : ''}${anc.label}: 💨${Math.round(s.windKt)}kt ${compassDir(s.windFromDeg)}${wvTxt}${rainTxt}`;
      } else {
        rd.textContent = H ? `${anc.label} · 7-Day Tide Range (Tap Wx for weather)` : 'Tap Wx to load 7-day forecast';
      }
    }
  }

  function drawTideChart() { uiRefresh(); }

  function updateGpsPill() {
    const pill = document.getElementById('gpsPill');
    if (!gpsPt) { pill.classList.remove('show'); return; }
    pill.classList.add('show');
    document.getElementById('gpsSog').innerHTML = `<b>${(gpsPt.sogKt || 0).toFixed(1)}</b> kt`;
    document.getElementById('gpsCog').textContent = Number.isFinite(gpsPt.cogDeg) && gpsPt.sogKt > 0.3
      ? `COG ${Math.round(gpsPt.cogDeg)}° ${compassDir(gpsPt.cogDeg)}` : 'COG —';
    document.getElementById('gpsAcc').textContent = `±${Math.round(gpsPt.acc || 0)}m`;
    const s = sampleFlow(gpsPt.mx, gpsPt.my);
    if (s) {
      const kt = Math.hypot(s[0], s[1]) * KT_PER_MS;
      const deg = ((Math.atan2(s[0], s[1]) * 180 / Math.PI) + 360) % 360;
      document.getElementById('gpsCur').textContent = kt < 0.05 ? 'Cur Slack' : `Cur ${kt.toFixed(2)}kt →${compassDir(deg)}`;
    } else {
      document.getElementById('gpsCur').textContent = 'Cur —';
    }
    const wxEl = document.getElementById('gpsWx');
    const wx = WX.sampleAtMerc(gpsPt.mx, gpsPt.my, getSelectedUtcMs(), currentMalakalEtaMsl, s ? s[0] : 0, s ? s[1] : 0);
    if (wx && wx.valid) {
      wxEl.style.display = 'inline';
      wxEl.textContent = `Wind ${Math.round(wx.windKt)}kt ${compassDir(wx.windFromDeg)} · ${wx.waveH.toFixed(1)}m`;
    } else {
      wxEl.style.display = 'none';
    }
  }

  function updateTapCard() { uiRefresh(); }

  // --- Route Planner & Drift Inspector ---
  function recomputeRoute(preserveHazard = false) {
    const statsEl = document.getElementById('routeStats');
    const hazEl = document.getElementById('routeHazards');
    if (routeStartUtcMs == null) routeStartUtcMs = getSelectedUtcMs();
    document.getElementById('routeStartLabel').textContent = `Launch: ${fmtPwtTime(routeStartUtcMs)}`;

    if (routePoints.length < 2) {
      routeAnalysis = null;
      selectedHazardIdx = -1;
      document.getElementById('driftCard').classList.remove('show');
      statsEl.innerHTML = routePoints.length === 1
        ? 'Start point placed. Tap more waypoints along your paddle route.'
        : 'Tap the map (or any marker) to build a kayak route. Scrub the tide slider below to test different launch times.';
      hazEl.innerHTML = '';
      drawUIOverlay();
      return;
    }

    const routeApi = {
      lonLatToMerc,
      hasModel: () => !!H,
      computeWeightsAtUtcMs,
      sampleFlowMercAtWeights,
      sampleEtaMsl,
      sampleWeather: WX.isRouteWxEnabled()
        ? (mx, my, utcMs, eta, u, v) => WX.sampleAtMerc(mx, my, utcMs, eta, u, v)
        : null,
    };
    routeAnalysis = window.PalauRouteEngine.analyzeRoute(routePoints, routeSpeedKmh, routeStartUtcMs, routeApi);

    const a = routeAnalysis;
    const deltaMin = Math.round((a.estSec - a.stillWaterSec) / 60);
    const deltaTxt = deltaMin === 0 ? 'neutral' : (deltaMin > 0 ? `${fmtDur(deltaMin * 60)} slower` : `${fmtDur(-deltaMin * 60)} faster`);
    const wxSummary = a.wxUsed
      ? `<br><span style="color:#fbbf24;">💨 Max Wind ${U.s('wind', a.maxWindKt)} · 🌊 Max Wave ${U.s('height', a.maxWaveM)} · 🌧 Rain ${Math.round(a.maxPrecipProb)}%</span>`
      : '';

    statsEl.innerHTML =
      `<b>${U.dist(a.totalDistM)}</b> · ` +
      `Est: <b>${fmtDur(a.estSec)}</b> <span style="color:#93b4c8;">(${fmtDur(a.fastSec)}–${fmtDur(a.slowSec)}, ${deltaTxt})</span><br>` +
      `ETA: <b>${fmtPwtTime(a.endUtcMs)}</b> · Max current: <b>${U.s('cur', a.maxCurKt)}</b>` +
      (a.unholdableCount > 0 ? ` · <span style="color:#f87171;font-weight:800;">⚠ Unholdable sections</span>` : '') +
      wxSummary;

    if (a.hazards.length === 0) {
      hazEl.innerHTML = '<span style="font-size:11px;color:#34d399;font-weight:700;">✓ No major tidal or wave hazards along this route.</span>';
      selectedHazardIdx = -1;
      document.getElementById('driftCard').classList.remove('show');
    } else {
      if (!preserveHazard || selectedHazardIdx >= a.hazards.length) selectedHazardIdx = -1;
      hazEl.innerHTML = a.hazards.map((hz, i) =>
        `<button class="hazChip ${hz.severity >= 3 ? 'sev3' : ''} ${i === selectedHazardIdx ? 'active' : ''}" data-hz="${i}">⚠ #${hz.num} · ${hz.reason}</button>`
      ).join('');
      hazEl.querySelectorAll('[data-hz]').forEach((b) => b.addEventListener('click', () => {
        selectHazard(Number(b.dataset.hz));
      }));
    }
    drawUIOverlay();
    if (selectedHazardIdx >= 0) renderDriftCard();
  }

  function selectHazard(idx) {
    if (!routeAnalysis || idx < 0 || idx >= routeAnalysis.hazards.length) return;
    selectedHazardIdx = idx;
    const hz = routeAnalysis.hazards[idx];
    tapPt = null;
    document.getElementById('tapCard').classList.remove('show');
    view.cx = hz.mx; view.cy = hz.my;
    if (view.mpp > 14) view.mpp = 10;
    clampView();
    setMapClockFromUtcMs(hz.arrivalUtcMs);
    updateActiveHarmonicWeights();
    renderStaticLayers();
    drawTideChart();
    document.querySelectorAll('#routeHazards .hazChip').forEach((c, i) => c.classList.toggle('active', i === idx));
    renderDriftCard();
  }

  function renderDriftCard() {
    const card = document.getElementById('driftCard');
    if (!routeAnalysis || selectedHazardIdx < 0 || !routeAnalysis.hazards[selectedHazardIdx]) {
      card.classList.remove('show'); return;
    }
    const hz = routeAnalysis.hazards[selectedHazardIdx];
    document.getElementById('driftTitle').textContent =
      `⚠ Spot #${hz.num}/${routeAnalysis.hazards.length} (${U.dist(hz.distFromStartM)} · ${fmtPwtTime(hz.arrivalUtcMs)})`;

    // Track-up vector diagram
    const rect = driftCanvas.getBoundingClientRect();
    const w = Math.max(200, Math.round(rect.width)), h = 124;
    driftCanvas.width = w * dpr; driftCanvas.height = h * dpr;
    driftCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
    driftCtx.clearRect(0, 0, w, h);

    const ox = w * 0.5, oy = h - 22, sc = 76 / Math.max(0.8, routeAnalysis.paddleMs);
    drawArrow(driftCtx, ox, oy, ox, oy - routeAnalysis.paddleMs * sc, '#34d399', 2.5, true);
    if (hz.holdable && hz.ferryDegAbs >= 2) {
      const fRad = (hz.crossMs >= 0 ? -1 : 1) * hz.ferryDegAbs * Math.PI / 180;
      drawArrow(driftCtx, ox, oy, ox + Math.sin(fRad) * routeAnalysis.paddleMs * sc, oy - Math.cos(fRad) * routeAnalysis.paddleMs * sc, '#38bdf8', 3, false);
    }
    const ux = hz.crossMs * sc;
    const uy = (routeAnalysis.paddleMs + hz.alongMs) * sc;
    drawArrow(driftCtx, ox, oy, ox + ux, oy - Math.max(-12, uy), '#fb923c', 3, false);

    driftCtx.fillStyle = '#93b4c8'; driftCtx.font = '10px sans-serif'; driftCtx.textAlign = 'left';
    driftCtx.fillText('--- Green: Intended Track (UP)', 8, 14);
    driftCtx.fillStyle = '#38bdf8'; driftCtx.fillText('— Blue: Steer Ferry Heading', 8, 27);
    driftCtx.fillStyle = '#fb923c'; driftCtx.fillText('— Orange: Actual Drift if No Crab', 8, 40);

    const gridEl = document.getElementById('driftGrid');
    const alongWord = hz.alongKmh >= 0 ? `Push +${U.s('boat', hz.alongKmh)}` : `Head ${U.s('boat', hz.alongKmh)}`;
    const wxCells = routeAnalysis.wxUsed
      ? `<div class="driftCell"><div class="driftLbl">Local Wind & Drag</div><div class="driftVal">${U.s('wind', hz.windKt)} ${compassDir(hz.windFromDeg)} (${hz.windDragKmh >= 0 ? '+' : ''}${U.s('boat', hz.windDragKmh)})</div></div>` +
        `<div class="driftCell"><div class="driftLbl">Local Waves / Rip</div><div class="driftVal">${U.s('height', hz.waveH)} ${hz.ripRisk !== 'none' ? '· ' + hz.ripRisk.toUpperCase() : ''}</div></div>`
      : '';

    gridEl.innerHTML =
      `<div class="driftCell"><div class="driftLbl">Steer Heading (Ferry)</div><div class="driftVal" style="color:#38bdf8;">${hz.holdable ? `${Math.round(hz.steerDeg)}° (${Math.round(hz.ferryDegAbs)}° ${hz.crabSide})` : 'UNHOLDABLE'}</div></div>` +
      `<div class="driftCell"><div class="driftLbl">Net Speed Over Ground</div><div class="driftVal">${U.s('boat', hz.sogKmh)} (${alongWord})</div></div>` +
      `<div class="driftCell"><div class="driftLbl">Tidal Current</div><div class="driftVal">${U.s('cur', hz.curKt)} → ${compassDir(hz.curToDeg)}</div></div>` +
      `<div class="driftCell"><div class="driftLbl">Uncompensated Drift</div><div class="driftVal" style="color:#fb923c;">${U.small(hz.driftPer10MinM)} / 10 min (${hz.driftSide})</div></div>` +
      wxCells;

    const tipEl = document.getElementById('driftTip');
    const jumpBtn = document.getElementById('btnJumpBestWindow');
    if (hz.bestWindow && Math.abs(hz.bestWindow.offMin) >= 15) {
      const sign = hz.bestWindow.offMin > 0 ? '+' : '';
      tipEl.textContent = `Better window: shift launch by ${sign}${hz.bestWindow.offMin} min (arrive ${fmtPwtTime(hz.bestWindow.utcMs)} → ${U.s('cur', hz.bestWindow.curKt)}, SOG ${U.s('boat', hz.bestWindow.sogKmh)}).`;
      jumpBtn.style.display = 'block';
      jumpBtn.onclick = () => {
        routeStartUtcMs += hz.bestWindow.offMin * 60000;
        setMapClockFromUtcMs(routeStartUtcMs);
        updateActiveHarmonicWeights();
        recomputeRoute(false);
        renderStaticLayers();
        drawTideChart();
      };
    } else {
      tipEl.textContent = hz.reason;
      jumpBtn.style.display = 'none';
    }
    card.classList.add('show');
  }

  // --- Particle Animation Loop (Tides + Windy-Style Wind / Waves / Rain) ---
  function animate(ts) {
    requestAnimationFrame(animate);

    if (playing) {
      if (ts - lastPlayTs > (timelineMode === '7d' ? 180 : 140)) {
        lastPlayTs = ts;
        if (timelineMode === '7d') {
          const startUtc = ensureWeekWindow(getSelectedUtcMs());
          let nextUtc = getSelectedUtcMs() + 3600000;
          if (nextUtc >= startUtc + 7 * 86400000) nextUtc = startUtc;
          setMapClockFromUtcMs(nextUtc);
        } else {
          selMin = (selMin + 15) % 1440;
          document.getElementById('timeSlider').value = selMin;
        }
        onTimeChanged(false);
      }
    }

    if (!showFlow) return;
    const utcMs = getSelectedUtcMs();
    const isTides = activeMode === 'tides';
    if (isTides && !H) return;
    if (!isTides && !WX.prepareFieldAt(utcMs, currentMalakalEtaMsl)) return;

    const isWaves = activeMode === 'waves';
    flowCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
    flowCtx.globalCompositeOperation = 'destination-in';
    flowCtx.fillStyle = isTides ? 'rgba(0, 0, 0, 0.90)' : (isWaves ? 'rgba(0, 0, 0, 0.92)' : 'rgba(0, 0, 0, 0.935)');
    flowCtx.fillRect(0, 0, cssW, cssH);
    flowCtx.globalCompositeOperation = 'source-over';

    const [mxL, myT] = screenToMerc(0, 0), [mxR, myB] = screenToMerc(cssW, cssH);
    let xMin = mxL, xMax = mxR, yMin = myB, yMax = myT;
    if (isTides && H) {
      const [bx0, by0, bx1, by1] = H.mercBounds;
      xMin = Math.max(mxL, bx0); xMax = Math.min(mxR, bx1);
      yMin = Math.max(myB, by0); yMax = Math.min(myT, by1);
    }

    flowCtx.lineWidth = isTides ? 1.5 : (isWaves ? 1.35 : 1.15);
    flowCtx.lineCap = 'round';
    const dtScale = view.mpp * (isTides ? 2.6 : (isWaves ? 0.52 : 0.22));

    for (let i = 0; i < N_PARTICLES; i++) {
      let mx = pMx[i], my = pMy[i], age = pAge[i];
      if (age <= 0 || mx < xMin || mx > xMax || my < yMin || my > yMax) {
        mx = xMin + Math.random() * Math.max(1, xMax - xMin);
        my = yMin + Math.random() * Math.max(1, yMax - yMin);
        age = isTides ? (28 + ((Math.random() * 50) | 0)) : (48 + ((Math.random() * 72) | 0));
      }

      let u = 0, v = 0, col = null, valid = false;
      if (isTides) {
        const s = sampleFlow(mx, my);
        if (s) {
          u = s[0]; v = s[1];
          const kt = Math.hypot(u, v) * KT_PER_MS;
          if (kt > 0.03) {
            const [r, g, b] = speedColorRGBA(kt);
            col = `rgba(${r},${g},${b},0.92)`;
            valid = true;
          }
        }
      } else {
        const wx = WX.sampleAtMerc(mx, my, utcMs, currentMalakalEtaMsl, 0, 0);
        if (wx && wx.valid) {
          if (isWaves) {
            if (!wx.land && wx.waveH > 0.08) {
              const mag = Math.hypot(wx.waveU, wx.waveV);
              if (mag > 0.02) {
                const k = Math.pow(mag, 0.72) / mag;
                u = wx.waveU * k; v = wx.waveV * k;
                const alpha = Math.min(0.82, 0.42 + wx.waveH * 0.18);
                col = `rgba(235, 248, 255, ${alpha.toFixed(2)})`;
                valid = true;
              }
            }
          } else {
            const spd = Math.hypot(wx.windU, wx.windV);
            if (wx.windKt > 0.8 && spd > 0.05) {
              // Sub-linear visual speed so breezes stay readable and gusts don't streak frantically
              const k = Math.pow(spd, 0.72) / spd;
              u = wx.windU * k; v = wx.windV * k;
              const alpha = wx.land ? 0.30 : Math.min(0.80, 0.40 + wx.windKt * 0.016);
              col = `rgba(255, 255, 255, ${alpha.toFixed(2)})`;
              valid = true;
            }
          }
        }
      }

      if (!valid) {
        pAge[i] = 0;
        continue;
      }

      const nmx = mx + u * dtScale;
      const nmy = my + v * dtScale;
      const [sx0, sy0] = mercToScreen(mx, my);
      const [sx1, sy1] = mercToScreen(nmx, nmy);

      flowCtx.strokeStyle = col;
      flowCtx.beginPath();
      flowCtx.moveTo(sx0, sy0);
      flowCtx.lineTo(sx1, sy1);
      flowCtx.stroke();

      pMx[i] = nmx; pMy[i] = nmy; pAge[i] = age - 1;
    }
  }

  // --- Map Pan, Pinch-Zoom & Tap Gestures ---
  function clampView() {
    let x0, y0, x1, y1, maxMpp = 260;
    if (H && H.mercBounds) {
      const [bx0, by0, bx1, by1] = H.mercBounds;
      const padX = (bx1 - bx0) * 0.25, padY = (by1 - by0) * 0.25;
      x0 = bx0 - padX; y0 = by0 - padY; x1 = bx1 + padX; y1 = by1 + padY;
      maxMpp = Math.max(260, Math.max(bx1 - bx0, by1 - by0) / Math.max(240, Math.min(cssW, cssH)) * 1.45);
    } else {
      const bb = RG.cur().bbox;
      [x0, y0] = lonLatToMerc(bb[0], bb[1]); [x1, y1] = lonLatToMerc(bb[2], bb[3]);
      maxMpp = 2000;
    }
    view.mpp = Math.max(1.2, Math.min(maxMpp, Number.isFinite(view.mpp) ? view.mpp : maxMpp));
    view.cx = Math.max(x0, Math.min(x1, view.cx));
    view.cy = Math.max(y0, Math.min(y1, view.cy));
  }

  const pointers = new Map();
  let dragMoved = false, hadMultiTouch = false;
  let downX = 0, downY = 0, lastDragX = 0, lastDragY = 0;
  let pinch = null;
  let fastRaf = 0, settleTimer = 0;

  function pointerPos(e) {
    const r = mapWrap.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  }

  function scheduleFastRender(withSettle = false) {
    if (!fastRaf) {
      fastRaf = requestAnimationFrame(() => {
        fastRaf = 0;
        drawBasemap();
        drawHeatmapFast();
        drawUIOverlay();
        flowCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
        flowCtx.clearRect(0, 0, cssW, cssH);
      });
    }
    if (withSettle) {
      clearTimeout(settleTimer);
      settleTimer = setTimeout(() => { settleTimer = 0; renderStaticLayers(); }, 120);
    }
  }

  function startPinch() {
    const pts = [...pointers.values()];
    if (pts.length !== 2) { pinch = null; return; }
    const dist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
    const midX = (pts[0].x + pts[1].x) * 0.5;
    const midY = (pts[0].y + pts[1].y) * 0.5;
    const [anchorMx, anchorMy] = screenToMerc(midX, midY);
    pinch = { startDist: Math.max(10, dist), startMpp: view.mpp, anchorMx, anchorMy };
    dragMoved = true;
    hadMultiTouch = true;
    gpsFollow = false;
    document.getElementById('btnFollow').classList.remove('good');
  }

  // Block native iOS Safari gesture zoom on the map container
  for (const ev of ['gesturestart', 'gesturechange', 'gestureend']) {
    mapWrap.addEventListener(ev, (e) => e.preventDefault(), { passive: false });
  }

  mapWrap.addEventListener('pointerdown', (e) => {
    try { mapWrap.setPointerCapture(e.pointerId); } catch (_) {}
    const pos = pointerPos(e);
    if (e.isPrimary) { pointers.clear(); pinch = null; }
    pointers.set(e.pointerId, pos);
    clearTimeout(settleTimer);
    if (pointers.size === 1) {
      dragMoved = false;
      hadMultiTouch = false;
      pinch = null;
      downX = lastDragX = pos.x;
      downY = lastDragY = pos.y;
    } else if (pointers.size === 2) {
      startPinch();
    } else {
      hadMultiTouch = true;
      pinch = null;
    }
  });

  mapWrap.addEventListener('pointermove', (e) => {
    if (!pointers.has(e.pointerId)) return;
    const pos = pointerPos(e);
    pointers.set(e.pointerId, pos);

    if (pointers.size === 1) {
      if (!dragMoved && Math.hypot(pos.x - downX, pos.y - downY) > 6) {
        dragMoved = true;
      }
      if (dragMoved) {
        const dx = pos.x - lastDragX, dy = pos.y - lastDragY;
        lastDragX = pos.x; lastDragY = pos.y;
        gpsFollow = false; document.getElementById('btnFollow').classList.remove('good');
        view.cx -= dx * view.mpp; view.cy += dy * view.mpp;
        clampView();
        scheduleFastRender(false);
      }
    } else if (pointers.size === 2) {
      if (!pinch) startPinch();
      const pts = [...pointers.values()];
      const dist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
      const midX = (pts[0].x + pts[1].x) * 0.5;
      const midY = (pts[0].y + pts[1].y) * 0.5;
      if (dist > 8 && pinch) {
        view.mpp = pinch.startMpp * (pinch.startDist / dist);
        clampView();
        view.cx = pinch.anchorMx - (midX - cssW * 0.5) * view.mpp;
        view.cy = pinch.anchorMy + (midY - cssH * 0.5) * view.mpp;
        clampView();
        scheduleFastRender(false);
      }
    }
  });

  function onPointerEnd(e) {
    if (!pointers.has(e.pointerId)) return;
    const prevSize = pointers.size;
    const endPos = pointerPos(e);
    pointers.delete(e.pointerId);

    if (pointers.size === 2) {
      startPinch();
      return;
    }
    if (pointers.size === 1) {
      // Hand off cleanly to the remaining finger with ZERO jump
      pinch = null;
      const rem = pointers.values().next().value;
      downX = lastDragX = rem.x;
      downY = lastDragY = rem.y;
      dragMoved = true;
      return;
    }

    // All fingers lifted
    const wasTap = prevSize === 1 && !dragMoved && !hadMultiTouch;
    pinch = null;
    hadMultiTouch = false;

    if (!wasTap) {
      if (fastRaf) { cancelAnimationFrame(fastRaf); fastRaf = 0; }
      clearTimeout(settleTimer);
      renderStaticLayers();
      return;
    }

    const sx = endPos.x, sy = endPos.y;
    // Check hazard badge click first
    for (const h of renderedHazards) {
      if (Math.hypot(h.sx - sx, h.sy - sy) < 18) { selectHazard(h.idx); return; }
    }
    // Check marker hit
    let hitPoi = null, bestD = 20;
    for (const m of renderedMarkers) {
      const d = Math.hypot(m.sx - sx, m.sy - sy);
      if (d < bestD) { bestD = d; hitPoi = m.poi; }
    }

    const [mx, my] = hitPoi ? lonLatToMerc(hitPoi.lon, hitPoi.lat) : screenToMerc(sx, sy);
    const [lon, lat] = hitPoi ? [hitPoi.lon, hitPoi.lat] : mercToLonLat(mx, my);

    if (routeMode && routeDrawing) {
      routePoints.push({ lat, lon, name: hitPoi ? hitPoi.name : '' });
      recomputeRoute(false);
      return;
    }

    tapPt = { mx, my, lon, lat, poi: hitPoi };
    weekCache = null;
    drawUIOverlay();
    updateTapCard();
    drawTideChart();
  }
  mapWrap.addEventListener('pointerup', onPointerEnd);
  mapWrap.addEventListener('pointercancel', onPointerEnd);
  mapWrap.addEventListener('lostpointercapture', onPointerEnd);

  mapWrap.addEventListener('wheel', (e) => {
    e.preventDefault();
    const pos = pointerPos(e);
    const [mxBefore, myBefore] = screenToMerc(pos.x, pos.y);
    const dy = Math.max(-120, Math.min(120, e.deltaY));
    const scale = Math.exp(dy * (e.ctrlKey ? 0.01 : 0.0022));
    view.mpp *= scale;
    clampView();
    view.cx = mxBefore - (pos.x - cssW * 0.5) * view.mpp;
    view.cy = myBefore + (pos.y - cssH * 0.5) * view.mpp;
    clampView();
    gpsFollow = false; document.getElementById('btnFollow').classList.remove('good');
    scheduleFastRender(true);
  }, { passive: false });

  function jumpPreset(key) {
    if (key === 'full' && H && H.mercBounds) {
      const [bx0, by0, bx1, by1] = H.mercBounds;
      view.cx = 0.5 * (bx0 + bx1);
      view.cy = 0.5 * (by0 + by1);
      view.mpp = Math.max((bx1 - bx0) / Math.max(300, cssW * 0.92), (by1 - by0) / Math.max(300, cssH * 0.92));
      clampView(); renderStaticLayers();
      return;
    }
    const P = RG.cur().presets, p = P[key] || P.full;
    const [mx, my] = lonLatToMerc(p.lon, p.lat);
    view.cx = mx; view.cy = my;
    view.mpp = (p.spanKm * 1000) / Math.max(300, Math.min(cssW, cssH));
    clampView(); renderStaticLayers();
  }

  function onTimeChanged(syncRouteStart = true) {
    updateActiveHarmonicWeights();
    drawHeatmap();
    drawUIOverlay();
    drawTideChart();
    if (tapPt) updateTapCard();
    if (gpsPt) updateGpsPill();
    if (syncRouteStart && routeMode && routePoints.length >= 2) {
      routeStartUtcMs = getSelectedUtcMs();
      recomputeRoute(false);
    }
  }

  // --- Mode Bar & Weather Modal ---
  function setShowSqualls(on) {
    showSqualls = !!on;
    try { localStorage.setItem('palau_show_squalls_v1', showSqualls ? '1' : '0'); } catch (_) {}
    const b = document.getElementById('btnSquall');
    const lbl = document.getElementById('squallStateLbl');
    if (b) b.classList.toggle('active', showSqualls);
    if (lbl) lbl.textContent = showSqualls ? 'ON' : 'OFF';
    drawHeatmap();
  }

  function setActiveMode(mode) {
    if (mode === 'rain') {
      setShowSqualls(true);
      mode = 'wind';
    }
    activeMode = mode;
    document.querySelectorAll('#modeBar .modeBtn').forEach((b) => {
      b.classList.toggle('active', b.dataset.mode === mode);
    });
    updateLegend();
    updateWxBadges();
    drawHeatmap();
    drawUIOverlay();
    resetParticles();
    if (tapPt) updateTapCard();
  }

  document.querySelectorAll('#modeBar .modeBtn').forEach((b) => {
    b.addEventListener('click', () => setActiveMode(b.dataset.mode));
  });
  const btnSquall = document.getElementById('btnSquall');
  if (btnSquall) btnSquall.addEventListener('click', () => setShowSqualls(!showSqualls));

  function renderWxModal() {
    const banner = document.getElementById('wxMetaBanner');
    const dailyEl = document.getElementById('wxDailyList');
    document.getElementById('chkMicroPhysics').checked = WX.isMicroEnabled();
    document.getElementById('chkRouteWx').checked = WX.isRouteWxEnabled();

    const meta = WX.getPackMeta();
    if (!meta) {
      banner.innerHTML = 'No offline weather cached yet. Tap <b>Fetch Live 7-Day Forecast</b> on Koror Wi-Fi (~200 KB) or load the <b>Sample Trade-Wind Test</b> to try offline Wind/Wave overlays immediately.';
      dailyEl.innerHTML = '<div style="font-size:12px;color:#93b4c8;padding:8px 0;">No daily forecast cached.</div>';
      return;
    }

    const ageHr = Math.max(0, (Date.now() - meta.fetchedAtUtcMs) / 3600000);
    const terrainTxt = WX.hasDem && WX.hasDem() ? '10m USGS DEM + Reef Grid: Ready' : (WX.hasTerrain() ? '150m Terrain & Reef Grid: Ready' : 'Load .ppack core for island/reef physics');
    banner.innerHTML =
      `<b>${meta.source}</b><br>` +
      `Covers: <b>${fmtPwtDateTime(meta.startUtcMs)}</b> → <b>${fmtPwtDateTime(meta.endUtcMs)} ${RG.abbr()}</b> (${meta.hours}h)<br>` +
      `<span style="color:#34d399;">Cached ${ageHr < 1 ? 'just now' : `${ageHr.toFixed(1)}h ago`} · ${terrainTxt}</span>`;

    const days = WX.getDailySummaries();
    dailyEl.innerHTML = days.map((d) =>
      `<div class="listRow dayRow" data-wx-day="${d.dateStr}">` +
      `<div><b>${d.icon} ${d.dateStr}</b><div style="font-size:11px;color:#93b4c8;">Wind ${U.s('wind', d.maxWindKt)} (G${U.f('wind', d.maxGustKt)}) ${compassDir(d.domFromDeg)} · Swell ${U.s('height', d.maxSwellM)}</div></div>` +
      `<div style="text-align:right;"><span class="tag">${d.rainMm > 0.2 ? U.s('rain', d.rainMm) : 'Dry'}</span></div>` +
      `</div>`
    ).join('');

    dailyEl.querySelectorAll('[data-wx-day]').forEach((row) => {
      row.addEventListener('click', () => {
        selDateStr = row.dataset.wxDay;
        selMin = 540; // 09:00 PWT
        document.getElementById('datePicker').value = selDateStr;
        document.getElementById('timeSlider').value = selMin;
        document.getElementById('wxModal').classList.remove('show');
        if (activeMode === 'tides') setActiveMode('wind');
        onTimeChanged(true);
      });
    });
  }

  const wxModal = document.getElementById('wxModal');
  document.getElementById('btnWx').addEventListener('click', () => { renderWxModal(); wxModal.classList.add('show'); });
  document.getElementById('wxNotice').addEventListener('click', () => { renderWxModal(); wxModal.classList.add('show'); });
  document.getElementById('btnCloseWx').addEventListener('click', () => wxModal.classList.remove('show'));

  document.getElementById('btnFetchWx').addEventListener('click', async () => {
    const st = document.getElementById('wxStatus');
    try {
      st.style.color = '#fbbf24';
      await WX.fetchOpenMeteo(7, (msg) => { st.textContent = msg; });
      st.style.color = '#34d399';
      st.textContent = '✓ 7-day Open-Meteo wind, rain & marine swell cached offline!';
      const today = getTodayPwt();
      selDateStr = today.dateStr; selMin = today.min;
      document.getElementById('datePicker').value = selDateStr;
      document.getElementById('timeSlider').value = selMin;
      updateActiveHarmonicWeights();
      renderWxModal();
      renderStaticLayers();
      drawTideChart();
      if (tapPt) updateTapCard();
      if (routePoints.length >= 2) recomputeRoute(false);
    } catch (err) {
      st.style.color = '#f87171';
      st.textContent = `Fetch failed (offline?): ${err.message}`;
    }
  });

  document.getElementById('btnDemoWx').addEventListener('click', () => {
    const st = document.getElementById('wxStatus');
    WX.loadDemoTradeWind(getSelectedUtcMs());
    st.style.color = '#34d399';
    st.textContent = '✓ Sample 72h Palau Trade-Wind & Squall pack loaded for current map date!';
    updateActiveHarmonicWeights();
    renderWxModal();
    if (activeMode === 'tides') setActiveMode('wind'); else renderStaticLayers();
    drawTideChart();
    if (tapPt) updateTapCard();
    if (routePoints.length >= 2) recomputeRoute(false);
  });

  document.getElementById('btnImportPwx').addEventListener('click', () => document.getElementById('pwxFilePicker').click());
  document.getElementById('pwxFilePicker').addEventListener('change', async (e) => {
    const f = e.target.files && e.target.files[0];
    if (!f) return;
    const st = document.getElementById('wxStatus');
    try {
      WX.importPackText(await f.text());
      st.style.color = '#34d399';
      st.textContent = `✓ Imported ${f.name}`;
      updateActiveHarmonicWeights();
      renderWxModal();
      renderStaticLayers();
    } catch (err) {
      st.style.color = '#f87171';
      st.textContent = `Import error: ${err.message}`;
    }
    e.target.value = '';
  });

  document.getElementById('btnExportPwx').addEventListener('click', () => {
    const txt = WX.exportPackText();
    if (!txt) { document.getElementById('wxStatus').textContent = 'No weather pack cached to export.'; return; }
    downloadFile(`palau_weather_${selDateStr}.pwx`, txt, 'application/json');
  });

  document.getElementById('btnClearWx').addEventListener('click', () => {
    WX.clearPack();
    weekStartUtcMs = null; weekCache = null;
    document.getElementById('wxStatus').textContent = 'Weather cache cleared.';
    drawTideChart();
    updateWxBadges();
    renderWxModal();
    renderStaticLayers();
    if (tapPt) updateTapCard();
    if (routePoints.length >= 2) recomputeRoute(false);
  });

  document.getElementById('chkMicroPhysics').addEventListener('change', (e) => {
    WX.setMicroEnabled(e.target.checked);
    updateActiveHarmonicWeights();
    renderStaticLayers();
    if (tapPt) updateTapCard();
    if (routePoints.length >= 2) recomputeRoute(false);
  });

  document.getElementById('chkRouteWx').addEventListener('change', (e) => {
    WX.setRouteWxEnabled(e.target.checked);
    if (routePoints.length >= 2) recomputeRoute(false);
  });

  // --- Top HUD & Time Controls ---
  document.getElementById('layerSelect').addEventListener('change', (e) => { activeLayerId = e.target.value; trimTileCaches(); drawBasemap(); });
  document.getElementById('presetSelect').addEventListener('change', (e) => { gpsFollow = false; document.getElementById('btnFollow').classList.remove('good'); jumpPreset(e.target.value); });
  document.getElementById('btnFlow').addEventListener('click', (e) => { showFlow = !showFlow; e.target.classList.toggle('active', showFlow); resetParticles(); });
  document.getElementById('btnHeat').addEventListener('click', (e) => { showHeat = !showHeat; e.target.classList.toggle('active', showHeat); drawHeatmap(); });

  document.getElementById('btnGps').addEventListener('click', (e) => {
    if (gpsWatchId != null) {
      navigator.geolocation.clearWatch(gpsWatchId);
      gpsWatchId = null; gpsPt = null; gpsFollow = false;
      e.target.classList.remove('good');
      document.getElementById('btnFollow').style.display = 'none';
      updateGpsPill(); drawUIOverlay();
      return;
    }
    if (!navigator.geolocation) { alert('Geolocation not supported.'); return; }
    e.target.classList.add('good');
    document.getElementById('btnFollow').style.display = 'inline-block';
    gpsWatchId = navigator.geolocation.watchPosition((pos) => {
      const { latitude: lat, longitude: lon, accuracy: acc, speed, heading } = pos.coords;
      const [mx, my] = lonLatToMerc(lon, lat);
      gpsPt = {
        lat, lon, mx, my, acc,
        sogKt: Number.isFinite(speed) && speed >= 0 ? speed * KT_PER_MS : 0,
        cogDeg: Number.isFinite(heading) ? heading : NaN,
      };
      if (gpsFollow) { view.cx = mx; view.cy = my; clampView(); renderStaticLayers(); }
      else drawUIOverlay();
      updateGpsPill();
      uiOnGps();
    }, (err) => {
      alert(`GPS error: ${err.message}`);
    }, { enableHighAccuracy: true, maximumAge: 3000, timeout: 15000 });
  });

  document.getElementById('btnFollow').addEventListener('click', (e) => {
    gpsFollow = !gpsFollow;
    e.target.classList.toggle('good', gpsFollow);
    if (gpsFollow && gpsPt) { view.cx = gpsPt.mx; view.cy = gpsPt.my; clampView(); renderStaticLayers(); }
  });

  document.getElementById('btnCloseTap').addEventListener('click', () => {
    tapPt = null; weekCache = null; document.getElementById('tapCard').classList.remove('show'); drawUIOverlay(); drawTideChart();
  });

  function setTimelineMode(mode) {
    if (!['24h', '7d', 'mini'].includes(mode)) mode = '24h';
    timelineMode = mode;
    if (mode !== 'mini') lastExpandedTl = mode;
    try { localStorage.setItem('palau_timeline_mode_v1', mode); } catch (_) {}
    const dock = document.getElementById('hudBottom');
    if (dock) dock.dataset.tl = mode;
    document.querySelectorAll('#tlSwitcher .tlBtn').forEach((b) => {
      b.classList.toggle('active', b.dataset.tl === mode);
      if (b.dataset.tl === 'mini') b.textContent = mode === 'mini' ? '▴' : '▾';
    });
    const backBtn = document.getElementById('btnStepBack');
    const fwdBtn = document.getElementById('btnStepFwd');
    if (backBtn && fwdBtn) {
      backBtn.textContent = mode === '7d' ? '-3h' : '-1h';
      fwdBtn.textContent = mode === '7d' ? '+3h' : '+1h';
    }
    requestAnimationFrame(() => {
      drawTideChart();
      drawUIOverlay();
    });
  }

  document.querySelectorAll('#tlSwitcher .tlBtn').forEach((b) => {
    b.addEventListener('click', () => {
      const target = b.dataset.tl;
      if (target === 'mini' && timelineMode === 'mini') setTimelineMode(lastExpandedTl);
      else setTimelineMode(target);
    });
  });

  const clockAreaEl = document.getElementById('clockArea');
  if (clockAreaEl) {
    clockAreaEl.addEventListener('click', () => {
      setTimelineMode(timelineMode === 'mini' ? lastExpandedTl : 'mini');
    });
  }

  const wxChip24El = document.getElementById('wxChip24');
  if (wxChip24El) {
    wxChip24El.addEventListener('click', () => {
      if (!WX.hasPack()) { renderWxModal(); wxModal.classList.add('show'); }
      else setTimelineMode('7d');
    });
  }

  function jumpToNow() {
    const now = getTodayPwt();
    selDateStr = now.dateStr; selMin = now.min;
    weekStartUtcMs = null; weekCache = null;
    document.getElementById('datePicker').value = selDateStr;
    document.getElementById('timeSlider').value = selMin;
    onTimeChanged(true);
  }

  function shiftByMs(deltaMs) {
    const minUtc = RG.toUtc(Date.UTC(2026, 0, 1));
    const maxUtc = RG.toUtc(Date.UTC(2030, 11, 31, 23, 45));
    const nextUtc = Math.max(minUtc, Math.min(maxUtc, getSelectedUtcMs() + deltaMs));
    setMapClockFromUtcMs(nextUtc);
    onTimeChanged(true);
  }

  document.getElementById('timeSlider').addEventListener('input', (e) => { selMin = Number(e.target.value); onTimeChanged(true); });
  document.getElementById('datePicker').addEventListener('change', (e) => { if (e.target.value) { selDateStr = e.target.value; onTimeChanged(true); } });
  document.getElementById('btnPlay').addEventListener('click', (e) => {
    playing = !playing; e.target.textContent = playing ? '⏸' : '▶'; e.target.classList.toggle('active', playing);
  });
  document.getElementById('btnStepBack').addEventListener('click', () => shiftByMs(timelineMode === '7d' ? -3 * 3600000 : -3600000));
  document.getElementById('btnStepFwd').addEventListener('click', () => shiftByMs(timelineMode === '7d' ? 3 * 3600000 : 3600000));
  document.getElementById('btnNow').addEventListener('click', jumpToNow);

  const btnNow7d = document.getElementById('btnNow7d');
  if (btnNow7d) btnNow7d.addEventListener('click', jumpToNow);
  const btnWeekPrev = document.getElementById('btnWeekPrev');
  if (btnWeekPrev) btnWeekPrev.addEventListener('click', () => {
    weekStartUtcMs = ensureWeekWindow(getSelectedUtcMs()) - 7 * 86400000;
    weekCache = null;
    shiftByMs(-7 * 86400000);
  });
  const btnWeekNext = document.getElementById('btnWeekNext');
  if (btnWeekNext) btnWeekNext.addEventListener('click', () => {
    weekStartUtcMs = ensureWeekWindow(getSelectedUtcMs()) + 7 * 86400000;
    weekCache = null;
    shiftByMs(7 * 86400000);
  });

  const weekSliderEl = document.getElementById('weekSlider');
  if (weekSliderEl) {
    weekSliderEl.addEventListener('input', (e) => {
      const startUtc = ensureWeekWindow(getSelectedUtcMs());
      setMapClockFromUtcMs(startUtc + Number(e.target.value) * 1800000);
      onTimeChanged(true);
    });
  }

  // Direct touch/pointer scrubbing on both 24h & 7d timeline canvases
  function attachCanvasScrub(canvas, onFrac) {
    if (!canvas) return;
    let activeId = null, rafId = 0, pendingFrac = 0;
    const apply = () => { rafId = 0; onFrac(pendingFrac); };
    const updateFromEv = (e) => {
      const r = canvas.getBoundingClientRect();
      if (r.width <= 0) return;
      pendingFrac = Math.max(0, Math.min(1, (e.clientX - r.left) / r.width));
      if (!rafId) rafId = requestAnimationFrame(apply);
    };
    canvas.addEventListener('pointerdown', (e) => {
      activeId = e.pointerId;
      try { canvas.setPointerCapture(e.pointerId); } catch (_) {}
      updateFromEv(e);
    });
    canvas.addEventListener('pointermove', (e) => {
      if (activeId !== e.pointerId) return;
      updateFromEv(e);
    });
    const end = (e) => { if (activeId === e.pointerId) activeId = null; };
    canvas.addEventListener('pointerup', end);
    canvas.addEventListener('pointercancel', end);
  }

  attachCanvasScrub(tideCanvas, (f) => {
    selMin = Math.max(0, Math.min(1425, Math.round((f * 1440) / 15) * 15));
    document.getElementById('timeSlider').value = selMin;
    onTimeChanged(true);
  });

  attachCanvasScrub(weekCanvas, (f) => {
    const startUtc = ensureWeekWindow(getSelectedUtcMs());
    const step = Math.max(0, Math.min(335, Math.round(f * 335)));
    setMapClockFromUtcMs(startUtc + step * 1800000);
    onTimeChanged(true);
  });

  // --- Route Panel Controls ---
  function toggleRoutePanel(open) {
    routeMode = open;
    document.getElementById('routePanel').classList.toggle('show', open);
    document.getElementById('btnRoute').classList.toggle('active', open);
    if (open) {
      routeStartUtcMs = getSelectedUtcMs();
      document.getElementById('routeSpeedInput').value = U.f('boat', routeSpeedKmh, 1);
      recomputeRoute(false);
    } else {
      selectedHazardIdx = -1;
      document.getElementById('driftCard').classList.remove('show');
      drawUIOverlay();
    }
  }
  document.getElementById('btnRoute').addEventListener('click', () => toggleRoutePanel(!routeMode));
  document.getElementById('btnRouteClose').addEventListener('click', () => toggleRoutePanel(false));
  document.getElementById('btnRouteDraw').addEventListener('click', (e) => {
    routeDrawing = !routeDrawing;
    e.target.classList.toggle('active', routeDrawing);
    e.target.textContent = routeDrawing ? '+ Tap Map' : 'Inspect Map';
  });
  document.getElementById('btnRouteUndo').addEventListener('click', () => { routePoints.pop(); recomputeRoute(false); });
  document.getElementById('btnRouteRev').addEventListener('click', () => { routePoints.reverse(); recomputeRoute(false); });
  document.getElementById('btnRouteClear').addEventListener('click', () => { routePoints = []; recomputeRoute(false); });
  document.getElementById('btnRouteUseMapTime').addEventListener('click', () => {
    routeStartUtcMs = getSelectedUtcMs();
    recomputeRoute(false);
  });
  document.getElementById('routeSpeedInput').addEventListener('change', (e) => {
    routeSpeedKmh = Math.max(2, Math.min(12, U.back('boat', parseFloat(e.target.value)) || 5.5));
    e.target.value = U.f('boat', routeSpeedKmh, 1);
    localStorage.setItem('palau_paddle_kmh', String(routeSpeedKmh));
    recomputeRoute(false);
  });
  document.getElementById('btnRouteSave').addEventListener('click', () => {
    if (routePoints.length < 2) return;
    const name = prompt('Save route as:', `Route ${savedRoutes.length + 1}`);
    if (!name) return;
    savedRoutes.push({ id: `rt_${Date.now()}`, name: name.trim(), points: routePoints.map((p) => ({ lat: p.lat, lon: p.lon })) });
    persistRoutes();
    alert(`Saved "${name.trim()}" (${routePoints.length} waypoints).`);
  });
  document.getElementById('btnTapAddRoute').addEventListener('click', () => {
    if (!tapPt) return;
    if (!routeMode) toggleRoutePanel(true);
    routePoints.push({ lat: tapPt.lat, lon: tapPt.lon, name: tapPt.poi ? tapPt.poi.name : '' });
    recomputeRoute(false);
  });
  document.getElementById('btnCloseDrift').addEventListener('click', () => {
    selectedHazardIdx = -1;
    document.getElementById('driftCard').classList.remove('show');
    document.querySelectorAll('#routeHazards .hazChip').forEach((c) => c.classList.remove('active'));
    drawUIOverlay();
  });
  document.getElementById('btnDriftPrev').addEventListener('click', () => {
    if (!routeAnalysis || !routeAnalysis.hazards.length) return;
    selectHazard((selectedHazardIdx - 1 + routeAnalysis.hazards.length) % routeAnalysis.hazards.length);
  });
  document.getElementById('btnDriftNext').addEventListener('click', () => {
    if (!routeAnalysis || !routeAnalysis.hazards.length) return;
    selectHazard((selectedHazardIdx + 1) % routeAnalysis.hazards.length);
  });

  // --- Pin Editor & Pins/GPX/KML Manager ---
  let editPinCtx = null, editColor = SWATCHES[0];
  function openPinEditor(cfg) {
    editPinCtx = cfg;
    const isGroup = cfg.mode === 'group';
    document.getElementById('pinEditTitle').textContent = isGroup ? `Restyle Group (${cfg.groupName})` : (cfg.pin ? 'Edit Pin' : 'New Custom Pin');
    document.getElementById('editPinNameLbl').style.display = isGroup ? 'none' : 'block';
    document.getElementById('editPinName').style.display = isGroup ? 'none' : 'block';
    document.getElementById('editPinNoteWrap').style.display = isGroup ? 'none' : 'block';
    document.getElementById('btnDeletePinEdit').style.display = (!isGroup && cfg.pin) ? 'inline-block' : 'none';

    if (!isGroup) {
      document.getElementById('editPinName').value = cfg.pin ? cfg.pin.name : (cfg.defaultName || 'My Waypoint');
      document.getElementById('editPinNote').value = cfg.pin ? (cfg.pin.note || '') : '';
      const lat = cfg.pin ? cfg.pin.lat : cfg.lat, lon = cfg.pin ? cfg.pin.lon : cfg.lon;
      document.getElementById('editPinCoords').textContent = `${lat.toFixed(5)}°N, ${lon.toFixed(5)}°E`;
    }
    const cat = cfg.pin ? cfg.pin.cat : (cfg.defaultCat || 'custom');
    document.getElementById('editPinCat').value = CAT_META[cat] ? cat : 'custom';
    editColor = (cfg.pin && cfg.pin.color) || (CAT_META[cat] || CAT_META.custom).color;

    const swEl = document.getElementById('editPinSwatches');
    swEl.innerHTML = SWATCHES.map((c) => `<div class="swatch ${c === editColor ? 'sel' : ''}" data-c="${c}" style="background:${c};"></div>`).join('');
    swEl.querySelectorAll('.swatch').forEach((s) => s.addEventListener('click', () => {
      editColor = s.dataset.c;
      swEl.querySelectorAll('.swatch').forEach((x) => x.classList.toggle('sel', x === s));
    }));
    document.getElementById('pinEditModal').classList.add('show');
  }

  document.getElementById('btnClosePinEdit').addEventListener('click', () => document.getElementById('pinEditModal').classList.remove('show'));
  document.getElementById('btnSavePinEdit').addEventListener('click', () => {
    if (!editPinCtx) return;
    const cat = document.getElementById('editPinCat').value;
    if (editPinCtx.mode === 'group') {
      for (const p of userPins) {
        if ((p.group || 'My Pins') === editPinCtx.groupName) { p.cat = cat; p.color = editColor; }
      }
    } else if (editPinCtx.pin) {
      editPinCtx.pin.name = document.getElementById('editPinName').value.trim() || 'Waypoint';
      editPinCtx.pin.cat = cat;
      editPinCtx.pin.color = editColor;
      editPinCtx.pin.note = document.getElementById('editPinNote').value.trim();
    } else {
      userPins.push({
        id: `pin_${Date.now()}`,
        name: document.getElementById('editPinName').value.trim() || 'Waypoint',
        lat: editPinCtx.lat, lon: editPinCtx.lon,
        cat, color: editColor,
        note: document.getElementById('editPinNote').value.trim(),
        group: 'My Pins',
      });
    }
    persistPins();
    document.getElementById('pinEditModal').classList.remove('show');
    drawUIOverlay();
    if (tapPt) updateTapCard();
    renderPinsModal();
  });

  document.getElementById('btnDeletePinEdit').addEventListener('click', () => {
    if (!editPinCtx || !editPinCtx.pin) return;
    userPins = userPins.filter((p) => p.id !== editPinCtx.pin.id);
    persistPins();
    document.getElementById('pinEditModal').classList.remove('show');
    tapPt = null; document.getElementById('tapCard').classList.remove('show');
    drawUIOverlay(); renderPinsModal();
  });

  document.getElementById('btnTapSavePin').addEventListener('click', () => {
    if (!tapPt) return;
    openPinEditor({ mode: 'new', lat: tapPt.lat, lon: tapPt.lon, defaultName: tapPt.poi ? tapPt.poi.name : 'Waypoint', defaultCat: tapPt.poi ? tapPt.poi.cat : 'custom' });
  });
  document.getElementById('btnTapEditPin').addEventListener('click', () => {
    if (!tapPt || !tapPt.poi || !tapPt.poi.isUser) return;
    const orig = userPins.find((p) => p.id === tapPt.poi.id);
    if (orig) openPinEditor({ mode: 'edit', pin: orig });
  });

  let pinsTab = 'pins';
  function renderCatChips() {
    const el = document.getElementById('catChips');
    el.innerHTML = Object.entries(CAT_META).map(([k, m]) =>
      `<button class="catChip ${catVisible[k] ? 'on' : ''}" data-cat="${k}" style="${catVisible[k] ? `background:${m.color};` : ''}">${m.sym} ${m.label}</button>`
    ).join('');
    el.querySelectorAll('[data-cat]').forEach((b) => b.addEventListener('click', () => {
      const k = b.dataset.cat;
      catVisible[k] = !catVisible[k];
      persistCats(); renderCatChips(); drawUIOverlay();
    }));
  }

  function renderPinsModal() {
    document.getElementById('pinsTabPins').classList.toggle('active', pinsTab === 'pins');
    document.getElementById('pinsTabRoutes').classList.toggle('active', pinsTab === 'routes');
    document.getElementById('pinsTabPalau').classList.toggle('active', pinsTab === 'palau');
    const q = (document.getElementById('pinsSearch').value || '').toLowerCase().trim();
    const listEl = document.getElementById('pinsList');
    const grpBar = document.getElementById('groupStyleBar');
    grpBar.innerHTML = '';

    if (pinsTab === 'pins') {
      const groups = [...new Set(userPins.map((p) => p.group || 'My Pins'))];
      if (groups.length > 0) {
        grpBar.innerHTML = groups.map((g) => `<button class="btn" style="font-size:11px;margin-right:4px;margin-bottom:4px;" data-restyle="${g}">🎨 Style "${g}"</button>`).join('');
        grpBar.querySelectorAll('[data-restyle]').forEach((b) => b.addEventListener('click', () => {
          openPinEditor({ mode: 'group', groupName: b.dataset.restyle });
        }));
      }
      const items = userPins.filter((p) => !q || p.name.toLowerCase().includes(q) || (p.note || '').toLowerCase().includes(q));
      listEl.innerHTML = items.length ? items.map((p) => {
        const m = CAT_META[p.cat] || CAT_META.custom;
        return `<div class="listRow"><div style="cursor:pointer;flex:1;" data-go-pin="${p.id}"><b style="color:${p.color || m.color};">${m.sym}</b> <b>${p.name}</b><div style="font-size:10.5px;color:#93b4c8;">${p.group || 'My Pins'} · ${p.lat.toFixed(4)}, ${p.lon.toFixed(4)}</div></div><button class="btn" data-edit-pin="${p.id}">Edit</button></div>`;
      }).join('') : '<div style="font-size:12px;color:#93b4c8;padding:10px 0;">No custom pins yet. Tap anywhere on the map to save one, or import a GPX/KML file.</div>';

      listEl.querySelectorAll('[data-go-pin]').forEach((el) => el.addEventListener('click', () => {
        const p = userPins.find((x) => x.id === el.dataset.goPin);
        if (!p) return;
        const [mx, my] = lonLatToMerc(p.lon, p.lat);
        view.cx = mx; view.cy = my; if (view.mpp > 15) view.mpp = 10;
        tapPt = { mx, my, lon: p.lon, lat: p.lat, poi: { ...p, isUser: true } };
        document.getElementById('pinsModal').classList.remove('show');
        renderStaticLayers(); updateTapCard();
      }));
      listEl.querySelectorAll('[data-edit-pin]').forEach((b) => b.addEventListener('click', () => {
        const p = userPins.find((x) => x.id === b.dataset.editPin);
        if (p) openPinEditor({ mode: 'edit', pin: p });
      }));
    } else if (pinsTab === 'routes') {
      const items = savedRoutes.filter((r) => !q || r.name.toLowerCase().includes(q));
      listEl.innerHTML = items.length ? items.map((r) =>
        `<div class="listRow"><div style="flex:1;"><b>${r.name}</b><div style="font-size:10.5px;color:#93b4c8;">${r.points.length} waypoints</div></div><button class="btn active" data-load-rt="${r.id}">Load</button><button class="btn bad" data-del-rt="${r.id}">✕</button></div>`
      ).join('') : '<div style="font-size:12px;color:#93b4c8;padding:10px 0;">No saved routes yet.</div>';

      listEl.querySelectorAll('[data-load-rt]').forEach((b) => b.addEventListener('click', () => {
        const r = savedRoutes.find((x) => x.id === b.dataset.loadRt);
        if (!r) return;
        routePoints = r.points.map((p) => ({ lat: p.lat, lon: p.lon }));
        document.getElementById('pinsModal').classList.remove('show');
        toggleRoutePanel(true);
        const [mx, my] = lonLatToMerc(routePoints[0].lon, routePoints[0].lat);
        view.cx = mx; view.cy = my; clampView(); renderStaticLayers();
      }));
      listEl.querySelectorAll('[data-del-rt]').forEach((b) => b.addEventListener('click', () => {
        savedRoutes = savedRoutes.filter((x) => x.id !== b.dataset.delRt);
        persistRoutes(); renderPinsModal();
      }));
    } else {
      const items = builtInPois.filter((p) => !q || p.name.toLowerCase().includes(q) || p.cat.includes(q)).slice(0, 80);
      listEl.innerHTML = items.map((p, idx) => {
        const m = CAT_META[p.cat] || CAT_META.custom;
        return `<div class="listRow" style="cursor:pointer;" data-go-osm="${idx}"><div><b style="color:${m.color};">${m.sym}</b> <b>${p.name}</b><div style="font-size:10.5px;color:#93b4c8;">${m.label}</div></div></div>`;
      }).join('');
      listEl.querySelectorAll('[data-go-osm]').forEach((el) => el.addEventListener('click', () => {
        const p = items[Number(el.dataset.goOsm)];
        if (!p) return;
        const [mx, my] = lonLatToMerc(p.lon, p.lat);
        view.cx = mx; view.cy = my; if (view.mpp > 18) view.mpp = 12;
        tapPt = { mx, my, lon: p.lon, lat: p.lat, poi: { ...p, isUser: false, color: (CAT_META[p.cat] || CAT_META.custom).color } };
        document.getElementById('pinsModal').classList.remove('show');
        renderStaticLayers(); updateTapCard();
      }));
    }
  }

  document.getElementById('btnPins').addEventListener('click', () => { renderCatChips(); renderPinsModal(); document.getElementById('pinsModal').classList.add('show'); });
  document.getElementById('btnClosePins').addEventListener('click', () => document.getElementById('pinsModal').classList.remove('show'));
  document.getElementById('pinsTabPins').addEventListener('click', () => { pinsTab = 'pins'; renderPinsModal(); });
  document.getElementById('pinsTabRoutes').addEventListener('click', () => { pinsTab = 'routes'; renderPinsModal(); });
  document.getElementById('pinsTabPalau').addEventListener('click', () => { pinsTab = 'palau'; renderPinsModal(); });
  document.getElementById('pinsSearch').addEventListener('input', renderPinsModal);

  document.getElementById('btnImportGpx').addEventListener('click', () => document.getElementById('gpxFilePicker').click());
  document.getElementById('gpxFilePicker').addEventListener('change', async (e) => {
    const files = [...(e.target.files || [])];
    const G = window.PalauGpxKml || {};
    const parseFn = G.parseGpxOrKml || G.parseText || G.parse;
    if (!parseFn) { document.getElementById('pinsStatus').textContent = 'GPX/KML parser missing.'; return; }
    let addedP = 0, addedR = 0;
    for (const f of files) {
      try {
        const res = parseFn(await f.text(), f.name);
        const wpts = res.waypoints || res.pins || [];
        const rts = res.routes || res.tracks || [];
        const grp = f.name.replace(/\.(gpx|kml|xml)$/i, '');
        for (const w of wpts) {
          userPins.push({ id: `pin_${Date.now()}_${addedP}`, name: w.name || 'Imported', lat: w.lat, lon: w.lon, cat: w.cat || 'custom', color: w.color || (CAT_META[w.cat] || CAT_META.custom).color, note: w.note || w.desc || '', group: w.group || grp });
          addedP++;
        }
        for (const r of rts) {
          if (r.points && r.points.length >= 2) {
            savedRoutes.push({ id: `rt_${Date.now()}_${addedR}`, name: r.name || grp, points: r.points });
            addedR++;
          }
        }
      } catch (err) {
        document.getElementById('pinsStatus').textContent = `Error reading ${f.name}: ${err.message}`;
      }
    }
    persistPins(); persistRoutes();
    document.getElementById('pinsStatus').textContent = `Imported ${addedP} pins & ${addedR} routes.`;
    renderPinsModal(); drawUIOverlay();
    e.target.value = '';
  });

  function downloadFile(filename, content, mime) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([content], { type: mime }));
    a.download = filename; a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  }

  document.getElementById('btnExportGpx').addEventListener('click', () => {
    const G = window.PalauGpxKml || {};
    const fn = G.exportGpx || G.toGpx || G.buildGpx;
    if (fn) downloadFile('palau_kayak_nav.gpx', fn(userPins, savedRoutes), 'application/gpx+xml');
  });
  document.getElementById('btnExportKml').addEventListener('click', () => {
    const G = window.PalauGpxKml || {};
    const fn = G.exportKml || G.toKml || G.buildKml;
    if (fn) downloadFile('palau_kayak_nav.kml', fn(userPins, savedRoutes), 'application/vnd.google-earth.kml+xml');
  });

  // --- Packs Modal & OPFS Auto-Restore ---
  const packModal = document.getElementById('packModal');
  function renderPackList() {
    const el = document.getElementById('packList');
    renderPackPick();
    if (loadedPacks.size === 0) {
      el.innerHTML = '<div style="font-size:12px;color:#93b4c8;text-align:center;padding:8px;">No offline packs loaded yet.</div>';
      return;
    }
    const row = (p) => {
      const isActive = p.kind === 'core' && p.filename === activeCoreFilename;
      const coreCtrl = p.kind === 'core'
        ? (isActive
            ? `<span class="tag" style="background:#065f46;color:#a7f3d0;">In use</span>`
            : `<button class="btn" data-use="${esc(p.filename)}">Use</button>`)
        : '';
      return `<div class="listRow"><div style="min-width:0;overflow-wrap:anywhere"><b>${esc(p.name)}</b><div style="font-size:10.5px;color:#93b4c8;">${esc(p.filename)} · ${(p.size / 1048576).toFixed(1)} MB${p.kind === 'core' ? ramText(p) : ''}</div></div>` +
        `<div style="display:flex;gap:6px;align-items:center;">${coreCtrl}<span class="tag ${p.pinned ? '' : 'mem'}">${p.pinned ? 'Pinned' : 'Session'}</span>` +
        `<button class="btn bad" data-rm="${esc(p.filename)}">✕</button></div></div>`;
    };
    el.innerHTML = Object.values(RG.LIST).map((r) => {
      const list = [...loadedPacks.values()].filter((p) => regionOfPack(p) === r.id)
        .sort((a, b) => a.kind.localeCompare(b.kind) || a.filename.localeCompare(b.filename));
      if (!list.length) return '';
      const where = r.id === RG.cur().id ? 'open now' : 'not in memory';
      return `<h4 style="margin:12px 0 4px">${r.name} <small style="font-weight:400;color:#93b4c8">(${where})</small></h4>` + list.map(row).join('');
    }).join('');
    el.querySelectorAll('button[data-use]').forEach((b) => b.addEventListener('click', async () => {
      const rec = loadedPacks.get(b.dataset.use);
      const st = document.getElementById('packStatus');
      if (!rec || !rec.file) return;
      if (st) st.textContent = `Switching to ${rec.name}…`;
      await switchRegion(regionOfPack(rec), rec.filename);
      if (st) st.textContent = activeCoreFilename === rec.filename ? `✓ In use: ${rec.name}` : 'Could not open that pack';
      renderPackList();
    }));
    el.querySelectorAll('button[data-rm]').forEach((b) => b.addEventListener('click', async () => {
      const fn = b.dataset.rm;
      const rec = loadedPacks.get(fn);
      if (!rec || !confirm(`Remove ${fn} from this phone? You would need signal or the Files copy to add it again.`)) return;
      if (rec.pinned) { try { await opfsCall({ cmd: 'delete', filename: fn, name: fn }); } catch (_) {} }
      loadedPacks.delete(fn);
      if (rec.kind === 'core' && fn === activeCoreFilename) {
        unloadCore();
        await loadFirstGood(preferredCores(RG.cur().id), false);
      }
      await syncMapPacks(); renderPackList(); renderStaticLayers();
    }));
  }

  document.getElementById('btnPacks').addEventListener('click', () => { renderPackList(); packModal.classList.add('show'); });
  document.getElementById('btnCloseModal').addEventListener('click', () => packModal.classList.remove('show'));
  document.getElementById('btnPickFiles').addEventListener('click', () => document.getElementById('filePicker').click());

  document.getElementById('filePicker').addEventListener('change', async (e) => {
    const files = [...(e.target.files || [])];
    const pin = document.getElementById('chkPinOpfs').checked;
    const st = document.getElementById('packStatus');
    const pb = document.getElementById('progBar'), pf = document.getElementById('progFill');

    for (const file of files) {
      try {
        st.textContent = `Loading ${file.name}…`;
        let pinned = false;
        let loadFile = file;
        if (pin && getOpfsWorker()) {
          if (navigator.storage && navigator.storage.persist) {
            navigator.storage.persist().catch(() => {});
          }
          pb.style.display = 'block'; pf.style.width = '0%';
          await opfsCall({ cmd: 'write', filename: file.name, name: file.name, file }, (p) => { pf.style.width = `${Math.round(p * 100)}%`; });
          pinned = true; pb.style.display = 'none';
          try {
            const root = await navigator.storage.getDirectory();
            const fh = await root.getFileHandle(file.name);
            loadFile = await fh.getFile();
          } catch (_) {}
        }
        if (loadFile.name.toLowerCase().endsWith('.ppack')) await loadCorePPack(loadFile, pinned, true);
        else if (loadFile.name.toLowerCase().endsWith('.ptiles')) await loadTilePack(loadFile, pinned);
        else throw new Error('Expected .ppack or .ptiles file');
        st.textContent = `✓ Loaded ${file.name}`;
      } catch (err) {
        pb.style.display = 'none';
        st.textContent = `Error: ${err.message}`;
      }
    }
    renderPackList();
    e.target.value = '';
  });

  // ===== v23 Paddle UI: region switch, bottom sheet, location timeline, paddle mode =====
  const $ = (id) => document.getElementById(id);
  const sheet = $('hudBottom');
  let nDays = [1, 3, 5].includes(Number(localStorage.getItem('paddle_days'))) ? Number(localStorage.getItem('paddle_days')) : 3;
  let winStart = null, lastTap = null;
  let uiRaf = 0, uiTab = 'now', series = null, chartCssW = 0, chartCssH = 0;
  const stash = {};
  var uiLaunches, uiHome;

  function uiRefresh() { if (!uiRaf) uiRaf = requestAnimationFrame(() => { uiRaf = 0; uiRender(); }); }

  function anchor() {
    if (tapPt) return { mx: tapPt.mx, my: tapPt.my, lat: tapPt.lat, lon: tapPt.lon, label: tapPt.poi ? tapPt.poi.name : 'Selected spot' };
    const a = gpsPt && inRegion(gpsPt) ? { ...gpsPt, label: 'My location' } : RG.cur().anchor;
    const [mx, my] = lonLatToMerc(a.lon, a.lat);
    return { mx, my, lat: a.lat, lon: a.lon, label: a.label };
  }
  function inRegion(p) { const [w, s, e, n] = RG.cur().bbox; return p.lon >= w && p.lon <= e && p.lat >= s && p.lat <= n; }

  const hm = (utc) => { const d = new Date(utc + RG.off(utc)); return `${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}`; };
  function dayStart(utc) { const d = new Date(utc + RG.off(utc)); return RG.toUtc(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate())); }

  // Sunrise / sunset (NOAA approximation, good to a few minutes)
  function sunTimes(day0, lat, lon) {
    const rad = Math.PI / 180, noon = day0 + 43200000;
    const n = noon / 86400000 + 2440587.5 - 2451545.0;
    const g = (357.529 + 0.98560028 * n) * rad;
    const q = 280.459 + 0.98564736 * n;
    const L = (q + 1.915 * Math.sin(g) + 0.020 * Math.sin(2 * g)) * rad;
    const eps = 23.439 * rad;
    const dec = Math.asin(Math.sin(eps) * Math.sin(L));
    const ra = Math.atan2(Math.cos(eps) * Math.sin(L), Math.cos(L)) / rad;
    const eqMin = ((((q - ra) % 360) + 540) % 360 - 180) * 4;
    const cosH = (Math.sin(-0.833 * rad) - Math.sin(lat * rad) * Math.sin(dec)) / (Math.cos(lat * rad) * Math.cos(dec));
    const half = Math.acos(Math.max(-1, Math.min(1, cosH))) / rad / 15 * 3600000;
    const d = new Date(noon + RG.off(noon));
    const solarNoon = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), 12) - (lon / 15) * 3600000 - eqMin * 60000;
    return [solarNoon - half, solarNoon + half];
  }

  // Paddle rating: 0 good, 1 caution, 2 poor, null = no forecast (never shown as good)
  // [caution limit, poor limit] in kt and m
  // Your own limits replace these; they are saved on this device
  const DEFAULT_LIMITS = { wind: [12, 18], gust: [18, 25], wave: [0.5, 1.0], cur: [0.8, 1.4], off: [8, 14] };
  const LIMIT_ROWS = { wind: ['Wind', 'wind'], gust: ['Gusts', 'wind'], wave: ['Waves', 'height'], cur: ['Current', 'cur'], off: ['Offshore wind', 'wind'] };
  const LIMITS = JSON.parse(JSON.stringify(DEFAULT_LIMITS));
  try {
    const saved = JSON.parse(localStorage.getItem('paddle_limits_v1')) || {};
    for (const k in LIMITS) if (Array.isArray(saved[k]) && saved[k][0] > 0 && saved[k][1] >= saved[k][0]) LIMITS[k] = saved[k];
  } catch (_) {}
  const RATING = ['Good', 'Caution', 'Poor'], RATING_COL = ['#34d399', '#fbbf24', '#f87171'];
  function assess(p) {
    if (!p.wx) return null;
    const w = p.wx, why = [];
    let level = 0;
    const add = (l, text) => { if (l) { level = Math.max(level, l); why.push(text); } };
    const over = (x, k) => (x >= LIMITS[k][1] ? 2 : x >= LIMITS[k][0] ? 1 : 0);
    add(over(w.windKt, 'wind'), `wind ${U.s('wind', w.windKt)}`);
    add(over(w.gustKt, 'gust'), `gusts ${U.s('wind', w.gustKt)}`);
    add(over(w.waveH, 'wave'), `waves ${U.s('height', w.waveH)}`);
    add(over(p.kt || 0, 'cur'), `current ${U.s('cur', p.kt || 0)}`);
    add(w.wxCode >= 95 ? 2 : 0, 'thunderstorm');
    add(w.ripRisk === 'standing' ? 2 : w.ripRisk === 'steep' ? 1 : 0, 'wind against tide');
    if (isOffshore(p)) add(over(w.windKt, 'off'), `offshore wind ${U.s('wind', w.windKt)}`);
    return { level, why };
  }
  function rate(p) { const a = assess(p); return a && a.level; }

  // One window (1, 3 or 5 days) at the chosen point: tide every 30 min, weather less often
  function sampleAt(a, utc, wc, ws) {
    const o = { utc, tide: null, u: 0, v: 0, kt: null, depth: null, eta: 0 };
    if (H && a.mx >= H.mercBounds[0] && a.mx <= H.mercBounds[2] && a.my >= H.mercBounds[1] && a.my <= H.mercBounds[3]) {
      computeWeightsAtUtcMs(utc, wc, ws);
      o.eta = sampleEtaMsl(a.mx, a.my, wc, ws);
      o.tide = o.eta + (H.mllwOffset || 0);
      const fl = sampleFlowMercAtWeights(a.mx, a.my, wc, ws);
      if (fl) { o.u = fl[0]; o.v = fl[1]; o.kt = Math.hypot(o.u, o.v) * KT_PER_MS; o.depth = Math.max(0, fl[2] + o.eta); }
    }
    return o;
  }
  function wxAt(a, p) {
    const s = WX.isUtcCovered(p.utc) ? WX.sampleAtMerc(a.mx, a.my, p.utc, p.eta, p.u, p.v) : null;
    p.wx = s && s.valid ? s : null;
    p.lat = a.lat; p.lon = a.lon;
    return p;
  }
  function windowStart() {
    const day = dayStart(getSelectedUtcMs());
    if (winStart === null || nDays === 1 || day < winStart || day >= winStart + nDays * 86400000 - 3600000) winStart = day;
    return winStart;
  }
  function buildSeries() {
    const a = anchor(), t0 = windowStart(), meta = WX.getPackMeta();
    if (H) prefetchTileAtMerc(a.mx, a.my);
    let tileReady = false;
    if (pagedCore) {
      const [x0, y0, x1, y1] = H.mercBounds, ts = pagedCore.tileSize;
      const col = ((a.mx - x0) / (x1 - x0) * H.nx) | 0, row = ((y1 - a.my) / (y1 - y0) * H.ny) | 0;
      tileReady = pagedCore.cache.has(((row / ts) | 0) * pagedCore.tilesX + ((col / ts) | 0));
    }
    const key = [RG.cur().id, Math.round(a.mx / 50), Math.round(a.my / 50), t0, nDays, meta ? meta.fetchedAtUtcMs : 0, coreLoadGen, tileReady, WX.isMicroEnabled()].join('|');
    if (series && series.key === key) return series;
    const wc = new Float64Array(6), ws = new Float64Array(6), pts = [], wxs = [], suns = [];
    const every = nDays === 1 ? 2 : 6; // weather each 1 h or 3 h
    for (let i = 0; i <= nDays * 48; i++) {
      const p = sampleAt(a, t0 + i * 1800000, wc, ws);
      pts.push(p);
      if (i % every === 0) wxs.push(wxAt(a, p));
    }
    for (let d = 0; d < nDays; d++) suns.push(sunTimes(dayStart(t0 + d * 86400000 + 43200000), a.lat, a.lon));
    const rain = [];
    for (let t = t0 + 3600000; t <= t0 + nDays * 86400000 + 172800000; t += 3600000) {
      const r = WX.isUtcCovered(t) ? WX.rainAt(a.mx, a.my, t) : null;
      if (r) rain.push({ utc: t, mm: r.mm, prob: r.prob });
    }
    series = { key, a, t0, span: nDays * 86400000, pts, wxs, suns, rain };
    return series;
  }

  const kmh = (kt) => kt * 1.852;
  // Wet hour: at least 0.2 mm. Below 40% chance it is only "possible".
  const wet = (r) => r.mm >= 0.2;
  function rainSummary(sr, from) {
    const ahead = sr.rain.filter((r) => r.utc > from);
    if (!ahead.length) return 'No rain forecast loaded';
    const day = (utc) => { const d = new Date(utc + RG.off(utc)); return dayStart(utc) === dayStart(from) ? '' : `${WK_DAYS[d.getUTCDay()]} `; };
    const i = ahead.findIndex(wet);
    if (i < 0) return `Dry until at least ${day(ahead[ahead.length - 1].utc)}${hm(ahead[ahead.length - 1].utc)}`;
    let end = i, mm = 0, prob = 0;
    for (let k = i; k < ahead.length && k <= end + 2; k++) if (wet(ahead[k])) end = k;
    for (let k = i; k <= end; k++) { mm += ahead[k].mm; prob = Math.max(prob, ahead[k].prob); }
    const start = ahead[i].utc - 3600000;
    const when = start <= from ? `now until ${day(ahead[end].utc)}${hm(ahead[end].utc)}` : `${day(start)}${hm(start)}–${hm(ahead[end].utc)}`;
    return `Rain ${prob < 40 ? 'possible' : 'likely'} ${when} · ${U.s('rain', mm)} (${Math.round(prob)}%)`;
  }
  const windColor = (k) => k < 12 ? '#dcee68' : k < 20 ? '#aede52' : k < 29 ? '#62ad2e' : k < 39 ? '#55bdee' : k < 50 ? '#3f8fe0' : k < 62 ? '#f2a03d' : '#e0524a';
  function arrow(c, x, y, toDeg, s, fill) {
    c.save(); c.translate(x, y); c.rotate(toDeg * Math.PI / 180);
    c.beginPath();
    for (const [px, py] of [[0, -8], [7, 0], [3, 0], [3, 7], [-3, 7], [-3, 0], [-7, 0]]) c.lineTo(px * s, py * s);
    c.closePath(); c.fillStyle = fill; c.fill(); c.lineWidth = 1; c.strokeStyle = 'rgba(0,0,0,.45)'; c.stroke();
    c.restore();
  }
  function pill(c, text, x, y, right) {
    c.font = '600 9px -apple-system, sans-serif';
    const w = c.measureText(text).width + 8, l = right ? x - w : x;
    c.fillStyle = 'rgba(255,255,255,.85)'; c.fillRect(l, y - 6, w, 12);
    c.fillStyle = '#6b7280'; c.textAlign = 'left'; c.fillText(text, l + 4, y + 3);
  }

  function drawChart(sr) {
    const cv = $('chart'), full = sheet.dataset.snap === 'full';
    const HEAD = 12, windH = full ? 130 : 44, rainH = full ? 80 : 26, seaH = full ? 130 : 36, curH = full ? 52 : 0;
    const h = HEAD + windH + rainH + seaH + curH;
    const w = Math.max(240, Math.round(cv.parentNode.clientWidth));
    if (w !== chartCssW || h !== chartCssH) { cv.width = w * dpr; cv.height = h * dpr; cv.style.height = h + 'px'; chartCssW = w; chartCssH = h; }
    const c = cv.getContext('2d');
    c.setTransform(dpr, 0, 0, dpr, 0, 0);
    const X = (utc) => (utc - sr.t0) / sr.span * w;
    const line = (list, get, Y, color, width) => {
      c.beginPath(); let pen = false;
      for (const p of list) { const v = get(p); if (v === null) { pen = false; continue; } c[pen ? 'lineTo' : 'moveTo'](X(p.utc), Y(v)); pen = true; }
      c.strokeStyle = color; c.lineWidth = width; c.stroke();
    };
    const area = (list, get, Y, floor, color) => {
      if (!list.length) return;
      c.beginPath(); c.moveTo(X(list[0].utc), floor);
      for (const p of list) c.lineTo(X(p.utc), Y(get(p)));
      c.lineTo(X(list[list.length - 1].utc), floor); c.fillStyle = color; c.fill();
    };
    const note = (text, y) => { c.fillStyle = '#6b7280'; c.font = '600 10px -apple-system, sans-serif'; c.textAlign = 'center'; c.fillText(text, w / 2, y); };
    const divider = (y) => { c.fillStyle = 'rgba(90,100,130,.3)'; c.fillRect(0, y, w, 1); };

    // Night / day / twilight bands
    c.fillStyle = '#d8ddfa'; c.fillRect(0, 0, w, h);
    for (const [rise, set] of sr.suns) {
      c.fillStyle = '#fff'; c.fillRect(X(rise), 0, X(set) - X(rise), h);
      c.fillStyle = '#fbeeb4'; c.fillRect(X(rise) - 1, 0, 3, h); c.fillRect(X(set) - 1, 0, 3, h);
    }
    for (let d = 0; d < nDays; d++) {
      const t = sr.t0 + d * 86400000 + 43200000, dt = new Date(t + RG.off(t));
      c.fillStyle = '#c3c8de'; if (d) c.fillRect(d * w / nDays, 0, 1, h);
      c.textAlign = 'left'; c.fillStyle = '#4b5563'; c.font = '700 10px -apple-system, sans-serif';
      const wd = WK_DAYS[dt.getUTCDay()], x = d * w / nDays + 5;
      c.fillText(wd, x, 10);
      const adv = c.measureText(wd).width;
      c.font = '400 10px -apple-system, sans-serif'; c.fillText(` ${dt.getUTCDate()}${nDays < 5 ? ' ' + WK_MONTHS[dt.getUTCMonth()] : ''}`, x + adv, 10);
    }

    // Panel 1: wind
    const wx = sr.wxs.filter((p) => p.wx);
    let top = HEAD;
    let base = top + windH;
    if (wx.length) {
      const peak = Math.max(...wx.map((p) => U.v('wind', Math.max(p.wx.windKt, p.wx.gustKt))));
      const step = [2, 5, 10, 15, 20, 25, 30, 50].find((n) => n * 3 * 0.92 >= peak) || 60;
      const wMax = step * 3, inner = windH - 10, Y = (v) => base - 4 - v / wMax * inner;
      for (const n of full ? [1, 2, 3] : [2]) {
        c.fillStyle = 'rgba(90,100,130,.18)'; c.fillRect(0, Y(step * n), w, 1);
        pill(c, `${step * n} ${U.lab('wind')}`, 2, Y(step * n), false);
      }
      const get = (p) => U.v('wind', p.wx.windKt);
      line(wx, get, Y, '#5aa0e6', 1.5);
      c.setLineDash([4, 3]);
      line(wx, (p) => U.v('wind', p.wx.gustKt), Y, '#e8590c', 1.5);
      c.setLineDash([]);
      const gap = full ? 17 : 13, size = full ? (nDays === 5 ? 0.85 : 1) : (nDays === 5 ? 0.6 : 0.7);
      let last = -99;
      for (const p of wx) {
        const x = X(p.utc);
        if (x - last < gap || x < 5 || x > w - 5) continue;
        last = x;
        arrow(c, x, Math.max(top + 6, Math.min(base - 8, Y(get(p)))), p.wx.windToDeg, size, windColor(kmh(p.wx.windKt)));
      }
      c.font = '700 9px -apple-system, sans-serif'; c.textAlign = 'right';
      c.fillStyle = 'rgba(255,255,255,.85)'; c.fillRect(w - 44, top + 1, 42, 11);
      c.fillStyle = '#e8590c'; c.fillText('┄ Gust', w - 4, top + 10);
    } else note('No forecast for these days · tap Weather', top + windH / 2);
    // Paddle rating strip
    const cols = ['#34d399', '#fbbf24', '#f87171'];
    const stepW = sr.wxs.length > 1 ? w / (sr.wxs.length - 1) : w;
    sr.wxs.forEach((p) => { const r = rate(p); if (r !== null) { c.fillStyle = cols[r]; c.fillRect(X(p.utc) - stepW / 2, base - 3, stepW + 0.5, 3); } });

    // Panel 2: rain. Bar height = amount each hour, stronger colour = more likely
    top = base; base = top + rainH;
    divider(top);
    const shown = sr.rain.filter((r) => r.utc <= sr.t0 + sr.span);
    const capMm = Math.max(4, ...shown.map((r) => r.mm));
    const barTop = top + (full ? 30 : 11), barFloor = base - 1;
    const barW = Math.max(1, X(sr.t0 + 3600000) - 0.5);
    for (const r of shown) {
      if (!wet(r)) continue;
      const bh = Math.max(2, Math.sqrt(r.mm / capMm) * (barFloor - barTop));
      c.globalAlpha = 0.35 + 0.65 * Math.min(1, r.prob / 80);
      c.fillStyle = r.mm >= 7.6 ? '#5b21b6' : r.mm >= 2.5 ? '#1d4ed8' : '#3b9ae8';
      c.fillRect(X(r.utc - 3600000), barFloor - bh, barW, bh);
    }
    c.globalAlpha = 1;
    if (full && shown.length) {
      c.setLineDash([2, 3]);
      line(shown, (r) => r.prob, (v) => barFloor - v / 100 * (barFloor - barTop), '#64748b', 1);
      c.setLineDash([]);
    }
    // Daily totals
    c.font = '700 9px -apple-system, sans-serif';
    for (let d = 0; full && d < nDays; d++) {
      const from = sr.t0 + d * 86400000, hours = shown.filter((r) => r.utc > from && r.utc <= from + 86400000);
      if (!hours.length) continue;
      const mm = hours.reduce((s, r) => s + r.mm, 0);
      const text = mm < 0.2 ? 'Dry' : U.s('rain', mm);
      c.textAlign = 'right';
      const x = (d + 1) * w / nDays - 3, y = top + 24;
      c.fillStyle = 'rgba(255,255,255,.85)'; c.fillRect(x - c.measureText(text).width - 2, y - 8, c.measureText(text).width + 4, 10);
      c.fillStyle = mm < 0.2 ? '#6b7280' : '#1d4ed8'; c.fillText(text, x, y);
    }
    c.textAlign = 'left'; c.fillStyle = '#4b5563';
    c.fillText(rainSummary(sr, getSelectedUtcMs()), 4, top + (full ? 11 : 10));

    // Panel 3: tide and waves on one height scale
    top = base; base = top + seaH;
    divider(top);
    const tides = sr.pts.filter((p) => p.tide !== null);
    const tv = (p) => U.v('height', p.tide), wv = (p) => U.v('height', p.wx.waveH);
    const lo = Math.min(0, ...tides.map(tv));
    const hi = Math.max(U.v('height', 1), ...tides.map(tv), ...wx.map(wv));
    const padTop = full ? 16 : 10, padBot = full ? 14 : 9;
    const Y = (v) => base - padBot - (v - lo) / (hi - lo) * (seaH - padTop - padBot);
    const grid = [0.5, 1, 2, 5, 10].find((n) => n * 3 >= hi) || 10;
    for (let v = grid; v <= hi; v += grid) {
      c.fillStyle = 'rgba(90,100,130,.18)'; c.fillRect(0, Y(v), w, 1);
      pill(c, `${v} ${U.lab('height')}`, w - 2, Y(v), true);
      if (!full) break;
    }
    area(wx, wv, Y, Y(Math.max(0, lo)), 'rgba(124,58,237,.22)');
    line(wx, wv, Y, '#7c3aed', 2);
    area(tides, tv, Y, base, 'rgba(70,150,225,.18)');
    line(tides, tv, Y, '#1d7ad6', 2);
    c.font = '700 9px -apple-system, sans-serif'; c.textAlign = 'center'; c.fillStyle = '#1e3a5f';
    for (let i = 1; i < tides.length - 1; i++) {
      const a = tides[i - 1].tide, v = tides[i].tide, b = tides[i + 1].tide;
      const isHi = v > a && v >= b, isLo = v < a && v <= b;
      if ((!isHi && !isLo) || (!full && !isHi)) continue;
      const t = U.f('height', v), at = hm(tides[i].utc);
      const label = nDays === 1 ? `${t} ${U.lab('height')} ${at}` : nDays === 3 ? (full ? `${t} ${at}` : at) : full ? t : '';
      if (label) c.fillText(label, Math.max(20, Math.min(w - 20, X(tides[i].utc))), isHi ? Y(tv(tides[i])) - 3 : Math.min(base - 1, Y(tv(tides[i])) + 9));
    }
    if (!tides.length) note('No tide model here', top + seaH / 2 + 3);
    top = base;

    if (full) {
      const strip = (title, th, list, get, color, min, bars, d) => {
        divider(top);
        const max = Math.max(0, ...list.map((p) => get(p) || 0)), floor = top + th - 3;
        const sy = (v) => floor - v / Math.max(min, max) * (th - 18);
        if (bars) { c.fillStyle = color; list.forEach((p) => { const v = get(p); if (v > 0) c.fillRect(X(p.utc) - 2, sy(v), 4, floor - sy(v)); }); }
        else line(list, get, sy, color, 2);
        pill(c, `${title} · max ${max.toFixed(d)}`, 2, top + 8, false);
        top += th;
      };
      strip(`Current ${U.lab('cur')}`, curH, sr.pts, (p) => (p.kt === null ? null : U.v('cur', p.kt)), '#0f9d6c', U.v('cur', 1), false, 1);
    }

    // Selected time marker
    const x = Math.max(4, Math.min(w - 4, X(getSelectedUtcMs())));
    c.fillStyle = '#2f63d6'; c.fillRect(x - 1, HEAD + 2, 2, h - HEAD - 2);
    c.beginPath(); c.arc(x, HEAD + 3, 3.5, 0, 7); c.fillStyle = '#fff'; c.fill(); c.strokeStyle = '#2f63d6'; c.lineWidth = 2; c.stroke();
  }

  function renderDays() {
    const today = dayStart(Date.now()), sel = dayStart(getSelectedUtcMs());
    let html = '', found = false;
    for (let i = 0; i < 7; i++) {
      const t = dayStart(today + i * 86400000 + 43200000), d = new Date(t + RG.off(t));
      found = found || t === sel;
      html += `<button data-day="${t}" class="${t === sel ? 'on' : ''}">${i === 0 ? 'Today' : `${WK_DAYS[d.getUTCDay()]} ${d.getUTCDate()}`}</button>`;
    }
    if (!found) { const d = new Date(sel + RG.off(sel)); html += `<button data-day="${sel}" class="on">${d.getUTCDate()} ${WK_MONTHS[d.getUTCMonth()]}</button>`; }
    const el = $('dayChips');
    if (el.dataset.html !== html) { el.innerHTML = html; el.dataset.html = html; }
  }

  // Longest daylight stretch rated good or caution on the selected day
  function bestWindow(sr, sun) {
    const day = sr.wxs.filter((p) => p.utc >= sun[0] && p.utc <= sun[1] && p.utc >= Date.now() - 1800000);
    for (const max of [0, 1]) {
      let best = null, run = [];
      for (const p of [...day, null]) {
        const r = p && rate(p);
        if (p && r !== null && r <= max) run.push(p);
        else { if (run.length > 1 && (!best || run.length > best.length)) best = run; run = []; }
      }
      if (best) return `${max ? 'Caution' : 'Good'} ${hm(best[0].utc)}–${hm(best[best.length - 1].utc)}`;
    }
    return sr.wxs.some((p) => p.wx) ? 'None left in daylight' : 'Needs weather';
  }

  function uiRender() {
    checkScan();
    const reg = RG.cur();
    document.documentElement.dataset.region = reg.id;
    document.querySelectorAll('#regionSeg button').forEach((b) => b.classList.toggle('on', b.dataset.region === reg.id));
    const meta = WX.getPackMeta(), pill = $('wxPill'), utc = getSelectedUtcMs();
    const ageH = meta ? Math.round((Date.now() - meta.fetchedAtUtcMs) / 3600000) : 0;
    const fresh = meta && WX.isUtcCovered(utc) && ageH < 12;
    pill.className = meta ? (fresh ? 'live' : 'stale') : '';
    pill.innerHTML = `Weather<br>${!meta ? 'tap to get' : !WX.isUtcCovered(utc) ? 'out of range' : ageH < 1 ? 'just now' : ageH + ' h old'}`;
    $('fabGps').classList.toggle('on', gpsWatchId != null);
    if (tapPt !== lastTap) { lastTap = tapPt; if (tapPt && sheet.dataset.snap === 'mini') setSnap('half'); }
    if (uiTab === 'paddle') renderPaddle();
    if (uiTab !== 'now' || sheet.dataset.snap === 'mini') return;

    const sr = buildSeries(), a = sr.a, wc = new Float64Array(6), ws = new Float64Array(6);
    const p = wxAt(a, sampleAt(a, utc, wc, ws)), later = sampleAt(a, utc + 900000, wc, ws);
    const d = new Date(utc + RG.off(utc));
    $('placeName').textContent = a.label;
    const rating = p.kt === null ? null : assess(p); // no water data, no rating
    $('placeSub').innerHTML = !H ? `No ${reg.name} pack · More → Offline packs`
      : `${rating ? `<b style="color:${RATING_COL[rating.level]}">● ${RATING[rating.level]}${isOffshore(p) ? ' offshore' : ''}</b> · ` : ''}${WK_DAYS[d.getUTCDay()]} ${d.getUTCDate()} ${hm(utc)} ${reg.abbr}`;
    const set = (id, v) => { $(id).textContent = v; };
    set('lTide', `Tide ${U.lab('height')}`); set('lWind', `Wind ${U.lab('wind')}`); set('lWave', `Wave ${U.lab('height')}`); set('lCur', `Cur ${U.lab('cur')}`);
    set('tTide', p.tide === null ? '—' : `${U.f('height', p.tide)}${later.tide > p.tide ? '↑' : '↓'}`);
    set('tWind', p.wx ? `${U.f('wind', p.wx.windKt)} g${U.f('wind', p.wx.gustKt)} ${compassDir(p.wx.windFromDeg)}` : '—');
    set('tWave', p.wx && !p.wx.land ? U.f('height', p.wx.waveH) : '—');
    set('tCur', p.kt === null ? '—' : `${U.f('cur', p.kt)} ${compassDir(Math.atan2(p.u, p.v) * 180 / Math.PI)}`);
    document.querySelectorAll('#daySeg button').forEach((b) => b.classList.toggle('on', Number(b.dataset.n) === nDays));
    renderDays();
    drawChart(sr);
    if (sheet.dataset.snap !== 'full') return;
    const sun = sunTimes(dayStart(utc), a.lat, a.lon);
    const cell = (k, v) => `<div><i>${k}</i>${v}</div>`;
    let nav = 'Turn on GPS';
    if (gpsPt) {
      const m = window.PalauRouteEngine.haversineM(gpsPt.lat, gpsPt.lon, a.lat, a.lon);
      nav = `${U.dist(m)} @ ${Math.round(window.PalauRouteEngine.bearingDeg(gpsPt.lat, gpsPt.lon, a.lat, a.lon))}°`;
    }
    $('infoList').innerHTML =
      `<div class="wide"><i>Paddle rating (coloured line under the wind graph)</i>${rating ? `<b style="color:${RATING_COL[rating.level]}">${RATING[rating.level]}</b>${rating.why.length ? ': ' + rating.why.join(', ') : ': within all limits'}` : p.kt === null ? 'No water data here, so no rating. Tap on the water.' : 'No forecast for this time'}${launchNear(a.lat, a.lon) ? '' : '<br><small>Offshore wind not checked here. Set a launch point.</small>'}</div>` +
      `<div class="wide"><i>Rain</i>${rainSummary(sr, utc)}</div>` +
      cell('Best paddle window', bestWindow(sr, sun)) +
      cell('Daylight', `${hm(sun[0])} – ${hm(sun[1])}`) +
      cell('Gusts / swell', p.wx ? `${U.s('wind', p.wx.gustKt)} · ${U.s('height', p.wx.swellH)} @ ${p.wx.swellT.toFixed(0)}s` : '—') +
      cell('Sky', p.wx ? `${p.wx.wxIcon} ${p.wx.wxDesc}, ${U.s('temp', p.wx.tempC)}` : '—') +
      cell('Rain / pressure', p.wx ? `${Math.round(p.wx.precipProb)}% · ${Math.round(p.wx.pressureHpa)} hPa` : '—') +
      cell('Depth now', p.depth === null ? '—' : U.s('height', p.depth)) +
      cell('From me', nav) +
      cell('Position', `${a.lat.toFixed(4)}, ${a.lon.toFixed(4)}`);
  }

  // --- Sheet: swipe up / down, scrub the chart sideways ---
  function setSnap(s) {
    sheet.dataset.snap = s;
    sheet.style.height = '';
    document.body.classList.toggle('sheetFull', s === 'full');
    requestAnimationFrame(() => {
      // keep the selected pin visible above the sheet
      if (tapPt && s !== 'full') {
        const sy = mercToScreen(tapPt.mx, tapPt.my)[1], lim = window.innerHeight - sheet.offsetHeight - 50;
        if (sy > lim) { view.cy -= (sy - lim) * view.mpp; clampView(); renderStaticLayers(); }
      }
      uiRefresh();
    });
  }
  const snapHeights = () => {
    const safe = parseFloat(getComputedStyle($('tabs')).paddingBottom) || 0;
    return { mini: 54 + safe, half: 224 + safe, full: Math.round(window.innerHeight * 0.84) };
  };
  function scrubAt(clientX) {
    if (!series) return;
    const r = $('chart').getBoundingClientRect();
    const f = Math.max(0, Math.min(1, (clientX - r.left) / r.width));
    const utc = Math.min(series.t0 + series.span - 900000, series.t0 + Math.round(f * series.span / 900000) * 900000);
    setMapClockFromUtcMs(utc);
    if (!scrubRaf) scrubRaf = requestAnimationFrame(() => { scrubRaf = 0; onTimeChanged(false); });
  }
  let scrubRaf = 0;
  let g = null;
  function gStart(x, y, target) {
    g = { x, y, target, mode: null, h: sheet.offsetHeight, lastY: y, lastT: performance.now(), vel: 0 };
  }
  function gMove(x, y, e) {
    if (!g) return;
    const dx = x - g.x, dy = y - g.y;
    if (!g.mode) {
      if (Math.hypot(dx, dy) < 7) return;
      const body = $('sheetBody'), inBody = body.contains(g.target);
      if (Math.abs(dx) > Math.abs(dy)) g.mode = g.target.id === 'chart' ? 'scrub' : 'native';
      else {
        const canScroll = inBody && (sheet.dataset.snap === 'full' || uiTab !== 'now') && body.scrollHeight > body.clientHeight + 2 &&
          (dy < 0 ? body.scrollTop + body.clientHeight < body.scrollHeight - 2 : body.scrollTop > 0);
        g.mode = canScroll ? 'native' : 'drag';
        if (g.mode === 'drag') sheet.classList.add('dragging');
      }
    }
    if (g.mode === 'native') return;
    if (e.cancelable) e.preventDefault();
    if (g.mode === 'scrub') { scrubAt(x); return; }
    const now = performance.now();
    g.vel = (y - g.lastY) / Math.max(1, now - g.lastT); g.lastY = y; g.lastT = now;
    const s = snapHeights();
    sheet.style.height = Math.max(s.mini, Math.min(s.full, g.h - dy)) + 'px';
  }
  function gEnd(x, e) {
    if (!g) return;
    const { mode, target } = g, order = ['mini', 'half', 'full'], s = snapHeights();
    if (mode === 'drag') {
      sheet.classList.remove('dragging');
      const now = sheet.offsetHeight, flick = Math.abs(g.vel) > 0.45 && performance.now() - g.lastT < 90;
      let pick = order.reduce((a, b) => (Math.abs(s[b] - now) < Math.abs(s[a] - now) ? b : a));
      if (flick) pick = g.vel < 0 ? (order.find((k) => s[k] > now + 4) || 'full') : ([...order].reverse().find((k) => s[k] < now - 4) || 'mini');
      setSnap(pick);
    } else if (!mode) {
      if (target.id === 'grab') setSnap(order[(order.indexOf(sheet.dataset.snap) + 1) % 3]);
      else if (target.id === 'chart') { scrubAt(x); setTimeout(() => onTimeChanged(true), 60); }
    }
    if (mode === 'scrub') onTimeChanged(true);
    // a swipe that began on a button must not also press it
    if (mode === 'drag' && e.cancelable) e.preventDefault();
    g = null;
  }
  sheet.addEventListener('touchstart', (e) => { if (e.touches.length === 1) gStart(e.touches[0].clientX, e.touches[0].clientY, e.target); }, { passive: true });
  sheet.addEventListener('touchmove', (e) => gMove(e.touches[0].clientX, e.touches[0].clientY, e), { passive: false });
  sheet.addEventListener('touchend', (e) => { const t = e.changedTouches[0]; gEnd(t.clientX, e); if (t.target.id === 'chart' || t.target.id === 'grab') e.preventDefault(); }, { passive: false });
  sheet.addEventListener('touchcancel', () => { sheet.classList.remove('dragging'); sheet.style.height = ''; g = null; });
  // mouse, for previewing on a computer
  sheet.addEventListener('mousedown', (e) => gStart(e.clientX, e.clientY, e.target));
  window.addEventListener('mousemove', (e) => { if (g) gMove(e.clientX, e.clientY, e); });
  window.addEventListener('mouseup', (e) => gEnd(e.clientX, e));
  document.querySelectorAll('#daySeg button').forEach((b) => b.addEventListener('click', () => {
    nDays = Number(b.dataset.n); winStart = null;
    try { localStorage.setItem('paddle_days', String(nDays)); } catch (_) {}
    uiRefresh();
  }));

  let snapBeforeMore = null;
  function setTab(t) {
    if (t === 'more' && uiTab !== 'more') { snapBeforeMore = sheet.dataset.snap; setSnap('full'); }
    else if (t !== 'more' && uiTab === 'more' && snapBeforeMore) { setSnap(snapBeforeMore); snapBeforeMore = null; }
    uiTab = t;
    if (t === 'more') renderPackPick();
    document.querySelectorAll('#tabs button').forEach((b) => b.classList.toggle('on', b.dataset.tab === t));
    document.querySelectorAll('.pane').forEach((p) => p.classList.toggle('on', p.id === `pane-${t}`));
    if (routeMode !== (t === 'route')) toggleRoutePanel(t === 'route');
    if (sheet.dataset.snap === 'mini' && t !== 'more') setSnap('half'); else uiRefresh();
  }
  document.querySelectorAll('#tabs button').forEach((b) => b.addEventListener('click', () => setTab(b.dataset.tab)));

  $('dayChips').addEventListener('click', (e) => {
    const t = Number(e.target.dataset.day);
    if (!t) return;
    const u = getSelectedUtcMs();
    winStart = t;
    setMapClockFromUtcMs(t + (u - dayStart(u)));
    onTimeChanged(true);
  });
  $('uiNow').addEventListener('click', jumpToNow);
  $('uiPlay').addEventListener('click', () => { $('btnPlay').click(); $('uiPlay').textContent = playing ? '⏸' : '▶'; });
  $('uiDate').addEventListener('click', () => {
    const el = $('datePicker');
    $('moreInfo').appendChild(el);
    el.style.cssText = 'width:100%';
    try { el.showPicker(); } catch (_) { el.focus(); }
  });
  function pinAsTap() {
    if (!tapPt) { const a = anchor(); tapPt = { mx: a.mx, my: a.my, lat: a.lat, lon: a.lon, poi: null }; drawUIOverlay(); }
  }
  $('uiSavePin').addEventListener('click', () => { pinAsTap(); $('btnTapSavePin').click(); });
  $('uiAddRoute').addEventListener('click', () => { pinAsTap(); const pt = tapPt; setTab('route'); routePoints.push({ lat: pt.lat, lon: pt.lon, name: pt.poi ? pt.poi.name : '' }); recomputeRoute(false); });

  // --- Move existing controls into the new layout ---
  $('pane-route').append($('routePanel'), $('bestBox'), $('driftCard'));
  $('layerPanel').append($('modeBar'), $('btnSquall'), $('layerSelect'), $('presetSelect'), $('btnFlow'), $('btnHeat'));
  $('fabLayers').addEventListener('click', () => $('layerPanel').classList.toggle('show'));
  $('mapWrap').addEventListener('pointerdown', () => $('layerPanel').classList.remove('show'));
  $('presetSelect').addEventListener('change', () => $('layerPanel').classList.remove('show'));
  $('mPacks').addEventListener('click', () => $('btnPacks').click());
  $('mPins').addEventListener('click', () => $('btnPins').click());
  $('mWx').addEventListener('click', () => $('btnWx').click());
  $('wxPill').addEventListener('click', () => $('btnWx').click());
  $('mUpdate').addEventListener('click', async () => {
    const b = $('mUpdate');
    try {
      const reg = await navigator.serviceWorker.getRegistration();
      await reg.update();
      b.textContent = reg.installing || reg.waiting ? 'Updating, reopening…' : 'Up to date';
      if (reg.installing || reg.waiting) setTimeout(() => location.reload(), 3000);
    } catch (_) { b.textContent = 'Offline or unavailable'; }
  });

  // --- Region switching ---
  function fillPresets() {
    $('presetSelect').innerHTML = Object.entries(RG.cur().presets).map(([k, p]) => `<option value="${k}">${p.name}</option>`).join('');
    $('btnDemoWx').style.display = RG.cur().id === 'palau' ? '' : 'none';
  }
  function applyRegion(id) {
    const old = RG.cur().id;
    if (old === id) return false;
    stash[old] = routePoints;
    RG.set(id); WX.setRegion();
    routePoints = stash[id] || []; routeAnalysis = null; selectedHazardIdx = -1; routeStartUtcMs = null;
    tapPt = null; series = null; winStart = null; weekCache = null; weekStartUtcMs = null; gpsFollow = false;
    fillPresets();
    return true;
  }
  // ===== Data packs: only the region on screen is held in memory =====
  const APP_FILES = ['./index.html', './app.js', './gpx-kml.js', './weather-engine.js', './route-engine.js', './opfs-worker.js', './pois.json', './palau_dem.bin.gz', './palau_wind_atlas.bin.gz'];
  function regionOfPack(p) { return RG.ofName(`${p.filename} ${p.name}`); }
  function savedCores() { try { return JSON.parse(localStorage.getItem('paddle_core_v1')) || {}; } catch (_) { return {}; } }
  function rememberCore(filename) {
    try { localStorage.setItem('paddle_core_v1', JSON.stringify({ ...savedCores(), [RG.cur().id]: filename })); } catch (_) {}
  }
  // Best first: your last choice for the region, then paged packs (lighter on memory)
  function preferredCores(id) {
    const saved = savedCores()[id];
    let legacy = null;
    try { legacy = localStorage.getItem('palau_active_core_v1'); } catch (_) {}
    const rank = (p) => (p.filename === saved ? 0 : p.filename === legacy ? 1 : p.magic === 'PPACK002' ? 2 : 3);
    return [...loadedPacks.values()].filter((p) => p.kind === 'core' && p.file && regionOfPack(p) === id)
      .sort((a, b) => rank(a) - rank(b) || (a.magic === 'PPACK002' ? b.size - a.size : a.size - b.size));
  }
  // Approximate working memory of a core pack, in MB
  async function coreRam(file, magic, metaLen, meta) {
    try {
      if (magic === 'PPACK001') {
        const end = 12 + metaLen + meta.flowGzipLen; // gzip stores the unpacked size in its last 4 bytes
        return new DataView(await file.slice(end - 4, end).arrayBuffer()).getUint32(0, true) / 1048576;
      }
      return (meta.overviewLen + meta.indexLen + 28 * meta.tileSize * meta.tileSize * 27) / 1048576;
    } catch (_) { return null; }
  }
  function ramText(p) {
    if (!p.ramMB) return '';
    return ` · about ${p.ramMB < 10 ? Math.ceil(p.ramMB) : Math.round(p.ramMB / 5) * 5} MB of memory`;
  }

  function freeLayer(l) {
    for (const v of l.cache.values()) if (v && v.close) v.close();
    l.cache.clear();
  }
  function trimTileCaches() {
    for (const [id, l] of tileLayers) if (id !== activeLayerId) freeLayer(l);
  }
  // Open this region's map backgrounds and close the other region's
  async function syncMapPacks() {
    const id = RG.cur().id;
    for (const [lid, l] of tileLayers) {
      const rec = loadedPacks.get(l.filename);
      if (!rec || regionOfPack(rec) !== id) { freeLayer(l); tileLayers.delete(lid); }
    }
    for (const rec of [...loadedPacks.values()]) {
      if (rec.kind !== 'tiles' || RG.cur().id !== id || regionOfPack(rec) !== id || tileLayers.has(rec.layerId)) continue;
      try { await loadTilePack(rec.file, rec.pinned); } catch (err) { console.warn('Map pack failed:', rec.filename, err); }
    }
    refreshLayerDropdown();
  }

  // The land height grid and wind atlas cover Palau only
  let assetJob = null;
  function loadRegionAssets() {
    if (RG.cur().id !== 'palau') { WX.releasePalauData(); return Promise.resolve(); }
    if (assetJob) return assetJob;
    assetJob = (async () => {
      const parts = [['./palau_dem.bin.gz', () => WX.hasDem(), (b) => WX.loadElevationBuffer(b)],
        ['./palau_wind_atlas.bin.gz', () => WX.hasWindAtlas(), (b) => WX.loadWindAtlasBuffer(b)]];
      for (const [path, have, use] of parts) {
        if (have() || RG.cur().id !== 'palau') continue;
        try {
          const resp = await fetch(path);
          if (!resp.ok) continue;
          const buf = await new Response(resp.body.pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
          if (RG.cur().id === 'palau') { use(buf); weekCache = null; }
        } catch (err) { console.warn('Could not load', path, err); }
      }
    })().finally(() => { assetJob = null; });
    return assetJob;
  }

  function unloadCore() {
    if (reefImg && reefImg.close) reefImg.close();
    if (pagedCore) { pagedCore.cache.clear(); pagedCore.inflight.clear(); }
    H = null; depthU8 = null; uvQ = null; etaPlanes = null; pagedCore = null; reefImg = null; activeCoreFilename = null; heatBounds = null; squallBounds = null;
  }
  async function loadFirstGood(list, recentre) {
    for (const rec of list) {
      try { await loadCorePPack(rec.file, rec.pinned, recentre); return true; }
      catch (err) { console.warn('Pack failed:', rec.filename, err); unloadCore(); }
    }
    if (list.length) alert(`Could not open ${list[0].filename}. Load it again from Files under Offline packs.`);
    return false;
  }
  async function doSwitch(id, filename) {
    const changed = applyRegion(id);
    if (!changed && (!filename || filename === activeCoreFilename)) return;
    unloadCore();
    if (changed) { activeLayerId = 'reef'; $('layerSelect').value = 'reef'; jumpToNow(); }
    await loadRegionAssets();
    await syncMapPacks();
    const list = preferredCores(id);
    if (filename) list.sort((a, b) => (b.filename === filename) - (a.filename === filename));
    if (!(await loadFirstGood(list, changed))) jumpPreset('full');
    updateActiveHarmonicWeights();
    if (routePoints.length) recomputeRoute(false);
    renderStaticLayers(); renderPackPick(); uiRefresh();
  }
  // One switch at a time, so quick taps can't load two packs together
  let swapChain = Promise.resolve();
  function switchRegion(id, filename) {
    swapChain = swapChain.then(() => doSwitch(id, filename)).catch((err) => console.warn('Switch failed:', err));
    return swapChain;
  }

  function renderPackPick() {
    let html = '';
    for (const reg of Object.values(RG.LIST)) {
      const list = preferredCores(reg.id).sort((a, b) => a.filename.localeCompare(b.filename));
      if (!list.length) continue;
      html += `<div class="pickRegion">${reg.name}</div>` + list.map((p) => {
        const on = p.filename === activeCoreFilename;
        return `<button class="btn pick${on ? ' active' : ''}" data-pick="${esc(p.filename)}" data-reg="${reg.id}">${on ? '✓ ' : ''}${esc(p.filename)}<small>${(p.size / 1048576).toFixed(0)} MB file${ramText(p)}${p.pinned ? '' : ' · not saved on phone'}</small></button>`;
      }).join('');
    }
    $('packPick').innerHTML = html || '<p style="font-size:12px;color:var(--muted)">No tide and current packs loaded yet.</p>';
  }
  $('packPick').addEventListener('click', async (e) => {
    const b = e.target.closest('[data-pick]');
    if (b) await switchRegion(b.dataset.reg, b.dataset.pick);
  });

  // Reopen saved packs at launch. Works with no signal: everything is read from the phone.
  async function restorePacks() {
    const files = [];
    try {
      const root = await navigator.storage.getDirectory();
      for await (const [name, handle] of root.entries()) {
        if (handle.kind !== 'file' || !/\.(ppack|ptiles)$/i.test(name)) continue;
        try { files.push(await handle.getFile()); } catch (err) { console.warn('Unreadable pack:', name, err); }
      }
    } catch (_) { return; }
    for (const f of files.filter((x) => /\.ppack$/i.test(x.name))) {
      try {
        const info = await peekCoreMeta(f);
        loadedPacks.set(f.name, { filename: f.name, kind: 'core', name: info.name, size: f.size, pinned: true, file: f, magic: info.magic, ramMB: info.ramMB });
      } catch (err) { console.warn('Skipped corrupt pack:', f.name, err); }
    }
    const list = preferredCores(RG.cur().id);
    if (!list.length || !(await loadFirstGood(list, true))) jumpPreset('full');
    for (const f of files.filter((x) => /\.ptiles$/i.test(x.name))) {
      try { await loadTilePack(f, true); } catch (err) { console.warn('Skipped corrupt pack:', f.name, err); }
    }
    renderPackPick();
    if (files.length && navigator.storage.persist) navigator.storage.persist().catch(() => {});
  }

  document.querySelectorAll('#regionSeg button').forEach((b) => b.addEventListener('click', () => switchRegion(b.dataset.region)));
  fillPresets();

  // --- Paddle mode ---
  const readJson = (k, d) => { try { return JSON.parse(localStorage.getItem(k)) || d; } catch (_) { return d; } };
  let track = readJson('paddle_track_v1', { on: false, pts: [], distM: 0, t0: 0 });
  let wpIdx = 1, wpSig = '', wakeLock = null, wantAwake = false;
  const saveTrack = () => { try { localStorage.setItem('paddle_track_v1', JSON.stringify(track)); } catch (_) {} };

  function uiOnGps() {
    if (track.on && gpsPt && gpsPt.acc < 40) {
      const last = track.pts[track.pts.length - 1];
      const m = last ? window.PalauRouteEngine.haversineM(last[0], last[1], gpsPt.lat, gpsPt.lon) : 0;
      if (!last || m >= 8) { track.pts.push([+gpsPt.lat.toFixed(6), +gpsPt.lon.toFixed(6), Date.now()]); track.distM += m; saveTrack(); }
    }
    uiRefresh();
  }
  function renderPaddle() {
    renderBack();
    const E = window.PalauRouteEngine, now = Date.now();
    const sogMs = gpsPt ? gpsPt.sogKt / KT_PER_MS : 0;
    $('pSogL').textContent = `Speed ${U.lab('boat')}`; $('pDistL').textContent = `Distance ${U.lab('dist')}`;
    $('pSog').textContent = gpsPt ? U.f('boat', sogMs * 3.6) : '—';
    $('pCog').textContent = gpsPt && Number.isFinite(gpsPt.cogDeg) && gpsPt.sogKt > 0.3 ? `${Math.round(gpsPt.cogDeg)}°` : '—';
    $('pDist').textContent = U.f('dist', track.distM);
    $('pRec').textContent = track.on ? '■ Stop paddle' : '● Start paddle';
    $('pRec').className = `btn ${track.on ? 'bad' : 'good'}`;
    $('pAwake').classList.toggle('active', wantAwake);
    const cell = (k, v) => `<div><i>${k}</i>${v}</div>`;
    let html = '';
    const sig = `${RG.cur().id}:${routePoints.length}:${routePoints.length ? routePoints[0].lat : ''}`;
    if (sig !== wpSig) { wpSig = sig; wpIdx = routePoints.length > 1 ? 1 : 0; }
    if (gpsPt && routePoints.length) {
      let t = routePoints[wpIdx] || routePoints[routePoints.length - 1];
      let m = E.haversineM(gpsPt.lat, gpsPt.lon, t.lat, t.lon);
      if (m < 40 && wpIdx < routePoints.length - 1) { wpIdx++; t = routePoints[wpIdx]; m = E.haversineM(gpsPt.lat, gpsPt.lon, t.lat, t.lon); }
      let rest = m;
      for (let i = wpIdx; i < routePoints.length - 1; i++) rest += E.haversineM(routePoints[i].lat, routePoints[i].lon, routePoints[i + 1].lat, routePoints[i + 1].lon);
      const speed = sogMs > 0.5 ? sogMs : routeSpeedKmh / 3.6;
      html += cell(`Waypoint ${wpIdx + 1}/${routePoints.length}`, `<b>${Math.round(E.bearingDeg(gpsPt.lat, gpsPt.lon, t.lat, t.lon))}°</b> · ${U.dist(m)}`);
      html += cell('Route left / ETA', `${U.dist(rest)} · ${hm(now + rest / speed * 1000)}`);
    } else {
      html += cell('Waypoint', routePoints.length ? 'Waiting for GPS' : 'Add one in Route tab') + cell('ETA', '—');
    }
    if (gpsPt) {
      let u = 0, v = 0, eta = 0, cur = '—';
      if (H) {
        const wc = new Float64Array(6), ws = new Float64Array(6);
        computeWeightsAtUtcMs(now, wc, ws);
        const fl = sampleFlowMercAtWeights(gpsPt.mx, gpsPt.my, wc, ws);
        if (fl) { u = fl[0]; v = fl[1]; eta = sampleEtaMsl(gpsPt.mx, gpsPt.my, wc, ws); cur = `${U.s('cur', Math.hypot(u, v) * KT_PER_MS)} to ${compassDir(Math.atan2(u, v) * 180 / Math.PI)}`; }
      }
      const s = WX.isUtcCovered(now) ? WX.sampleAtMerc(gpsPt.mx, gpsPt.my, now, eta, u, v) : null;
      html += cell('Current here now', cur);
      html += cell('Wind / waves now', s && s.valid ? `${U.s('wind', s.windKt)} ${compassDir(s.windFromDeg)} · ${U.s('height', s.waveH)}` : 'No forecast');
    }
    const at = gpsPt || anchor(), sun = sunTimes(dayStart(now), at.lat, at.lon), left = (sun[1] - now) / 60000;
    html += cell('Sunset', `${hm(sun[1])}${left > 0 ? ` · ${Math.floor(left / 60)}h ${Math.floor(left % 60)}m` : ' · dark'}`);
    html += cell('Time out', track.on ? fmtDur((now - track.t0) / 1000) : '—');
    $('pList').innerHTML = html;
  }
  const startGps = () => { if (gpsWatchId == null) $('btnGps').click(); };
  async function setAwake(on) {
    wantAwake = on;
    try {
      if (on) wakeLock = await navigator.wakeLock.request('screen');
      else if (wakeLock) { await wakeLock.release(); wakeLock = null; }
    } catch (_) { wantAwake = false; alert('This phone would not keep the screen on. Set Auto-Lock to Never while paddling.'); }
    uiRefresh();
  }
  document.addEventListener('visibilitychange', () => { if (!document.hidden && wantAwake) setAwake(true); });
  $('pAwake').addEventListener('click', () => setAwake(!wantAwake));
  $('pRec').addEventListener('click', () => {
    if (track.on) { track.on = false; saveTrack(); setAwake(false); return; }
    if (track.pts.length && !confirm('Start a new paddle? The last track will be cleared (export it first to keep it).')) return;
    track = { on: true, pts: [], distM: 0, t0: Date.now() };
    saveTrack(); startGps(); setAwake(true); uiRefresh();
  });
  $('pMark').addEventListener('click', () => {
    if (!gpsPt) { startGps(); alert('Waiting for a GPS fix, then tap Mark spot again.'); return; }
    userPins.push({ id: `pin_${Date.now()}`, name: `Mark ${hm(Date.now())}`, lat: gpsPt.lat, lon: gpsPt.lon, cat: 'custom', color: CAT_META.custom.color, note: '', group: 'My Pins' });
    persistPins(); drawUIOverlay();
    $('pMark').textContent = 'Marked ✓'; setTimeout(() => { $('pMark').textContent = 'Mark spot'; }, 1500);
  });
  $('pExport').addEventListener('click', () => {
    if (track.pts.length < 2) { alert('No track recorded yet.'); return; }
    const body = track.pts.map((p) => `<trkpt lat="${p[0]}" lon="${p[1]}"><time>${new Date(p[2]).toISOString()}</time></trkpt>`).join('');
    downloadFile(`paddle_${new Date(track.t0).toISOString().slice(0, 10)}.gpx`, `<?xml version="1.0"?><gpx version="1.1" creator="PaddleNav" xmlns="http://www.topografix.com/GPX/1/1"><trk><name>Paddle</name><trkseg>${body}</trkseg></trk></gpx>`, 'application/gpx+xml');
  });
  $('fabGps').addEventListener('click', () => {
    if (gpsWatchId == null) { $('btnGps').click(); gpsFollow = true; }
    else if (gpsPt) { gpsFollow = true; view.cx = gpsPt.mx; view.cy = gpsPt.my; clampView(); renderStaticLayers(); }
    uiRefresh();
  });
  setInterval(() => { if (uiTab === 'paddle') uiRefresh(); }, 5000);

  // --- Zoom buttons and page-zoom guard (iOS can zoom the whole page and leave you stuck) ---
  function zoomBy(factor) {
    view.mpp *= factor; clampView();
    gpsFollow = false; renderStaticLayers();
  }
  $('fabIn').addEventListener('click', () => zoomBy(0.5));
  $('fabOut').addEventListener('click', () => zoomBy(2));
  for (const ev of ['gesturestart', 'gesturechange', 'gestureend']) document.addEventListener(ev, (e) => e.preventDefault(), { passive: false });
  document.addEventListener('touchmove', (e) => { if (e.touches.length > 1 && e.cancelable) e.preventDefault(); }, { passive: false, capture: true });
  document.addEventListener('dblclick', (e) => e.preventDefault(), { passive: false });
  const resetGestures = () => { pointers.clear(); pinch = null; g = null; };
  window.addEventListener('blur', resetGestures);
  document.addEventListener('visibilitychange', () => { if (document.hidden) resetGestures(); });

  // --- Units ---
  function syncSpeedInput() {
    const el = $('routeSpeedInput');
    el.min = U.f('boat', 2, 1); el.max = U.f('boat', 12, 1); el.step = 0.1; el.value = U.f('boat', routeSpeedKmh, 1);
    $('routeSpeedUnit').textContent = U.lab('boat');
  }
  $('unitList').innerHTML = Object.entries(U.KINDS).map(([k, [title, opts]]) =>
    `<label><span>${title}</span><select data-unit="${k}">${Object.entries(opts).map(([v, o]) => `<option value="${v}"${U.key(k) === v ? ' selected' : ''}>${o[0]}</option>`).join('')}</select></label>`).join('');
  $('unitList').addEventListener('change', (e) => {
    U.set(e.target.dataset.unit, e.target.value);
    syncSpeedInput(); renderLimits(); updateLegend(); drawUIOverlay();
    if (routePoints.length >= 2) recomputeRoute(false);
    uiRefresh();
  });
  function renderLimits() {
    $('limitList').innerHTML = '<span></span><b style="color:#fbbf24">● Orange from</b><b style="color:#f87171">● Red from</b>' +
      Object.entries(LIMIT_ROWS).map(([k, [title, kind]]) => `<span>${title} <small>${U.lab(kind)}</small></span>` +
        [0, 1].map((i) => `<input type="number" inputmode="decimal" step="any" min="0" data-limit="${k}" data-i="${i}" aria-label="${title} ${i ? 'red' : 'orange'} from" value="${+U.v(kind, LIMITS[k][i]).toFixed(2 - (kind === 'wind' ? 1 : 0))}">`).join('')).join('');
    $('ratingHelp').textContent = 'Green means everything is below your orange limits. Wind against tide is always at least orange, and thunderstorms are always red. Offshore wind only counts within 3 km of your launch point. Swell period is not considered.';
  }
  function limitsChanged() {
    renderLimits();
    scanId++; scanSig = ''; $('bestList').innerHTML = '';
    uiRefresh();
  }
  $('limitList').addEventListener('change', (e) => {
    const { limit: k, i } = e.target.dataset, shown = parseFloat(e.target.value);
    if (shown > 0) {
      const n = Number(i), value = U.back(LIMIT_ROWS[k][1], shown);
      LIMITS[k][n] = value;
      // red can never start below orange
      LIMITS[k][1 - n] = n ? Math.min(LIMITS[k][0], value) : Math.max(LIMITS[k][1], value);
      try { localStorage.setItem('paddle_limits_v1', JSON.stringify(LIMITS)); } catch (_) {}
    }
    limitsChanged();
  });
  $('limitReset').addEventListener('click', () => {
    if (!confirm('Reset all rating limits to the original values?')) return;
    for (const k in LIMITS) LIMITS[k] = [...DEFAULT_LIMITS[k]];
    try { localStorage.removeItem('paddle_limits_v1'); } catch (_) {}
    limitsChanged();
  });
  syncSpeedInput(); updateLegend();
  if (track.on) setTimeout(startGps, 500);

  // ===== Launch points and offshore wind =====
  uiLaunches = readJson('paddle_launch_v1', {});
  const COMPASS = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
  let launchDraft = null;

  function isLand(mx, my) {
    if (!H) return null;
    const [x0, y0, x1, y1] = H.mercBounds;
    const col = ((mx - x0) / (x1 - x0) * H.nx) | 0, row = ((y1 - my) / (y1 - y0) * H.ny) | 0;
    if (col < 0 || col >= H.nx || row < 0 || row >= H.ny) return null;
    return pagedCore ? !samplePagedCell(col, row) : depthU8[row * H.nx + col] === 0;
  }
  // Guess which way open water lies by looking at land and water within 800 m
  function guessSeaDeg(lat, lon) {
    const [mx, my] = lonLatToMerc(lon, lat), k = 1 / Math.cos(lat * Math.PI / 180);
    let x = 0, y = 0, land = 0, water = 0;
    for (let deg = 0; deg < 360; deg += 10) {
      const s = Math.sin(deg * Math.PI / 180), c = Math.cos(deg * Math.PI / 180);
      for (let r = 100; r <= 800; r += 100) {
        const l = isLand(mx + s * r * k, my + c * r * k);
        if (l === null) continue;
        if (l) land++; else water++;
        x += (l ? -s : s); y += (l ? -c : c);
      }
    }
    if (!land || !water || Math.hypot(x, y) < 0.1 * (land + water)) return null;
    return (Math.atan2(x, y) * 180 / Math.PI + 360) % 360;
  }
  const launchNear = (lat, lon) => {
    const L = uiLaunches[RG.cur().id];
    return L && window.PalauRouteEngine.haversineM(lat, lon, L.lat, L.lon) <= 3000 ? L : null;
  };
  const isOffshore = (p) => {
    const L = p.wx && launchNear(p.lat, p.lon);
    return !!L && Math.cos((p.wx.windToDeg - L.seaDeg) * Math.PI / 180) >= 0.5;
  };
  function openLaunch(at) {
    const guess = guessSeaDeg(at.lat, at.lon);
    const sug = guess === null ? -1 : Math.round(guess / 45) % 8;
    launchDraft = { lat: at.lat, lon: at.lon };
    const cells = [7, 0, 1, 6, null, 2, 5, 4, 3];
    $('compass').innerHTML = cells.map((i) => (i === null ? '<span>⛵</span>' : `<button class="btn${i === sug ? ' active' : ''}" data-deg="${i * 45}">${COMPASS[i]}</button>`)).join('');
    $('launchHint').textContent = sug < 0 ? 'Choose the direction that leads out to open water.' : `The map suggests ${COMPASS[sug]} (highlighted). Check it, then tap a direction.`;
    $('launchRemove').style.display = uiLaunches[RG.cur().id] ? '' : 'none';
    $('launchDlg').classList.add('show');
  }
  function saveLaunches() {
    try { localStorage.setItem('paddle_launch_v1', JSON.stringify(uiLaunches)); } catch (_) {}
    $('launchDlg').classList.remove('show');
    drawUIOverlay(); uiRefresh();
  }
  $('compass').addEventListener('click', (e) => {
    if (e.target.dataset.deg === undefined) return;
    uiLaunches[RG.cur().id] = { ...launchDraft, seaDeg: Number(e.target.dataset.deg) };
    saveLaunches();
  });
  $('launchRemove').addEventListener('click', () => { delete uiLaunches[RG.cur().id]; saveLaunches(); });
  $('launchCancel').addEventListener('click', () => $('launchDlg').classList.remove('show'));
  $('uiLaunch').addEventListener('click', () => openLaunch(anchor()));
  $('pLaunch').addEventListener('click', () => {
    if (!gpsPt && !tapPt) { startGps(); alert('Waiting for GPS. You can also tap your launch on the map first.'); return; }
    openLaunch(gpsPt || tapPt);
  });

  // ===== Take me back =====
  var backOn = false;
  function backTarget() {
    if (track.on && track.pts.length) return { lat: track.pts[0][0], lon: track.pts[0][1], label: 'start of this paddle' };
    const L = uiLaunches[RG.cur().id];
    return L ? { lat: L.lat, lon: L.lon, label: 'launch point' } : null;
  }
  function renderBack() {
    const box = $('backBox'), t = backOn && backTarget();
    $('pBack').classList.toggle('active', !!t);
    $('pBack').textContent = t ? 'Stop guiding back' : '⌂ Take me back';
    box.style.display = t ? 'flex' : 'none';
    uiHome = t || null;
    if (!t) return;
    if (!gpsPt) { box.innerHTML = '<div>Waiting for GPS…</div>'; return; }
    const E = window.PalauRouteEngine, m = E.haversineM(gpsPt.lat, gpsPt.lon, t.lat, t.lon);
    const brg = E.bearingDeg(gpsPt.lat, gpsPt.lon, t.lat, t.lon);
    const moving = gpsPt.sogKt > 1 && Number.isFinite(gpsPt.cogDeg);
    const closing = moving ? gpsPt.sogKt / KT_PER_MS * Math.cos((brg - gpsPt.cogDeg) * Math.PI / 180) : 0;
    const speed = closing > 0.5 ? closing : routeSpeedKmh / 3.6;
    const eta = Date.now() + m / speed * 1000;
    const late = eta > sunTimes(dayStart(Date.now()), t.lat, t.lon)[1];
    box.innerHTML = `<span class="backArrow" style="transform:rotate(${Math.round(brg - (moving ? gpsPt.cogDeg : 0))}deg)">⬆</span>
      <div><b>${Math.round(brg)}° · ${U.dist(m)}</b>ETA ${hm(eta)} at ${closing > 0.5 ? 'current' : 'planned'} speed
      ${late ? '<em>Arrives after sunset</em>' : ''}<small>Straight line to ${t.label}, may cross land. Arrow is ${moving ? 'relative to your heading' : 'north up'}.</small></div>`;
  }
  $('pBack').addEventListener('click', () => {
    if (!backOn && !backTarget()) { alert('No return point yet. Set a launch point, or start a paddle.'); return; }
    backOn = !backOn;
    if (backOn) startGps();
    uiRefresh(); drawUIOverlay();
  });
  function uiDrawExtras() {
    if (!uiLaunches) return;
    const L = uiLaunches[RG.cur().id];
    if (L) {
      const [sx, sy] = mercToScreen(...lonLatToMerc(L.lon, L.lat));
      const r = L.seaDeg * Math.PI / 180;
      drawArrow(uiCtx, sx, sy, sx + Math.sin(r) * 26, sy - Math.cos(r) * 26, '#22d3ee', 3, false);
      uiCtx.font = '18px sans-serif'; uiCtx.textAlign = 'center'; uiCtx.fillText('🚩', sx + 4, sy - 2);
    }
    if (uiHome && gpsPt) {
      const [ax, ay] = mercToScreen(gpsPt.mx, gpsPt.my), [bx, by] = mercToScreen(...lonLatToMerc(uiHome.lon, uiHome.lat));
      uiCtx.save(); uiCtx.setLineDash([8, 6]); uiCtx.strokeStyle = '#f472b6'; uiCtx.lineWidth = 3;
      uiCtx.beginPath(); uiCtx.moveTo(ax, ay); uiCtx.lineTo(bx, by); uiCtx.stroke(); uiCtx.restore();
    }
  }

  // ===== Automatic forecast download for both regions =====
  let autoBusy = false, autoTried = 0;
  const autoOn = () => localStorage.getItem('paddle_autowx') !== '0';
  function renderWxAges() {
    $('wxAges').textContent = Object.values(RG.LIST).map((r) => {
      const at = WX.fetchedAt(r.id), h = at ? (Date.now() - at) / 3600000 : 0;
      return `${r.name}: ${!at ? 'no forecast' : h < 1 ? 'under 1 h old' : Math.round(h) + ' h old'}`;
    }).join(' · ') + (autoBusy ? ' · updating…' : '');
  }
  async function autoWeather() {
    if (!autoOn() || autoBusy || document.hidden || !navigator.onLine || Date.now() - autoTried < 600000) return;
    const stale = Object.keys(RG.LIST).filter((id) => Date.now() - (WX.fetchedAt(id) || 0) > 3 * 3600000);
    if (!stale.length) return;
    autoBusy = true; autoTried = Date.now(); renderWxAges();
    let changed = false;
    for (const id of stale) {
      try { await WX.fetchOpenMeteo(7, () => {}, id); changed = true; } catch (err) { console.warn('Auto forecast failed', id, err); }
    }
    autoBusy = false; renderWxAges();
    if (changed) {
      series = null; updateWxBadges(); drawHeatmap(); drawUIOverlay();
      if (routePoints.length >= 2) recomputeRoute(false);
      uiRefresh();
    }
  }
  $('chkAutoWx').checked = autoOn();
  $('chkAutoWx').addEventListener('change', (e) => { localStorage.setItem('paddle_autowx', e.target.checked ? '1' : '0'); autoTried = 0; autoWeather(); });
  window.addEventListener('online', () => { autoTried = 0; autoWeather(); });
  document.addEventListener('visibilitychange', () => autoWeather());
  setInterval(autoWeather, 900000);
  setTimeout(autoWeather, 2500);
  renderWxAges();

  // ===== Best time to leave =====
  let scanId = 0, scanSig = '';
  const routeSig = () => `${RG.cur().id}|${routeSpeedKmh}|${routePoints.map((p) => `${p.lat.toFixed(4)},${p.lon.toFixed(4)}`).join(';')}`;
  function checkScan() {
    if (scanSig && routeSig() !== scanSig) { scanId++; scanSig = ''; $('bestList').innerHTML = ''; }
  }
  function rateTrip(sim, wc, ws) {
    const n = sim.samples.length, step = Math.max(1, Math.floor(n / 14));
    let worst = 0, flagged = 0, total = 0, why = [], offshore = false;
    for (let i = 0; i < n; i += step) {
      const s = sim.samples[Math.min(n - 1, i + step >= n ? n - 1 : i)];
      computeWeightsAtUtcMs(s.arrivalUtcMs, wc, ws);
      const p = wxAt(s, { utc: s.arrivalUtcMs, u: s.u, v: s.v, kt: s.curKt, eta: sampleEtaMsl(s.mx, s.my, wc, ws) });
      const a = assess(p);
      if (!a) return null;
      total++; if (a.level) flagged++;
      offshore = offshore || isOffshore(p);
      if (a.level > worst) { worst = a.level; why = a.why; }
    }
    if (sim.unholdableCount) { worst = 2; why = ['too strong to hold your course']; }
    return { worst, share: flagged / total, why, offshore };
  }
  async function findBestTimes() {
    const list = $('bestList'), id = ++scanId;
    scanSig = routeSig();
    if (!H || routePoints.length < 2) { list.innerHTML = `<p>${!H ? 'Load the offline pack for this region first.' : 'Add at least two points to your route.'}</p>`; return; }
    const api = { lonLatToMerc, hasModel: () => !!H, computeWeightsAtUtcMs, sampleFlowMercAtWeights, sampleEtaMsl, sampleWeather: (mx, my, t, eta, u, v) => WX.sampleAtMerc(mx, my, t, eta, u, v) };
    const start = routePoints[0], first = Math.ceil(Date.now() / 3600000) * 3600000;
    const wc = new Float64Array(6), ws = new Float64Array(6), found = [];
    for (let h = 0; h < 72; h++) {
      const t = first + h * 3600000, sun = sunTimes(dayStart(t), start.lat, start.lon);
      if (t < sun[0] || t > sun[1] || !WX.isUtcCovered(t)) continue;
      list.innerHTML = `<p>Checking departures… ${Math.round(h / 72 * 100)}%</p>`;
      await new Promise((r) => setTimeout(r, 0));
      if (id !== scanId) return;
      const sim = window.PalauRouteEngine.simulate(routePoints, routeSpeedKmh, t, api);
      if (!sim.samples.length || sim.endUtcMs > sun[1] || !WX.isUtcCovered(sim.endUtcMs)) continue;
      const r = rateTrip(sim, wc, ws);
      if (!r) continue;
      let mm = 0;
      for (let x = t + 3600000; x < sim.endUtcMs + 3600000; x += 3600000) { const q = WX.rainAt(...lonLatToMerc(start.lon, start.lat), x); if (q) mm += q.mm; }
      found.push({ t, end: sim.endUtcMs, mm, ...r });
    }
    if (!found.length) { list.innerHTML = '<p>No departure fits: the trip must start and finish in daylight with a forecast. Shorten the route or update the weather.</p>'; return; }
    found.sort((a, b) => a.worst - b.worst || a.share - b.share || a.mm - b.mm || (a.end - a.t) - (b.end - b.t));
    const head = found[0].worst === 2 ? '<p class="bad">No good time in the next 3 days. These are the least bad, and all are rated Poor.</p>' : '<p>Best departures in the next 3 days. Tap one to use it.</p>';
    const note = launchNear(start.lat, start.lon) ? 'Offshore wind is checked within 3 km of your launch point.' : 'Offshore wind is NOT checked: set a launch point at the start of this route.';
    list.innerHTML = head + found.slice(0, 5).map((f) => {
      const d = new Date(f.t + RG.off(f.t));
      return `<button data-t="${f.t}"><b style="color:${RATING_COL[f.worst]}">● ${RATING[f.worst]}</b> <b>${WK_DAYS[d.getUTCDay()]} ${hm(f.t)} → ${hm(f.end)}</b><small>${fmtDur((f.end - f.t) / 1000)} · ${f.mm < 0.2 ? 'dry' : U.s('rain', f.mm)}${f.why.length ? ' · ' + f.why.slice(0, 2).join(', ') : ''}</small></button>`;
    }).join('') + `<p>${note}</p>`;
  }
  $('btnBest').addEventListener('click', findBestTimes);
  $('bestList').addEventListener('click', (e) => {
    const b = e.target.closest('[data-t]');
    if (!b) return;
    routeStartUtcMs = Number(b.dataset.t);
    setMapClockFromUtcMs(routeStartUtcMs);
    onTimeChanged(true);
    $('sheetBody').scrollTop = 0;
  });
  renderLimits();

  // ===== Smart search: pins, routes, places, coordinates (offline), OpenStreetMap (online) =====
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
  const norm = (s) => String(s).toLowerCase().normalize('NFD').replace(/[\u0300-\u036f'’]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
  const KINDS_TEXT = { pin: ['📍', 'My pin'], route: ['➤', 'Saved route'], launch: ['🚩', 'Launch point'], area: ['🗺', 'Area'], poi: ['★', 'Place'], coord: ['⌖', 'Coordinates'], web: ['🌐', 'OpenStreetMap'],
    ramp: ['🛶', 'Boat ramp'], marina: ['⚓', 'Marina'], pier: ['⚓', 'Jetty'], lighthouse: ['🗼', 'Lighthouse'], beach: ['🏖', 'Beach'], bay: ['🌊', 'Bay'], strait: ['🌊', 'Strait'], cape: ['⛰', 'Cape'], peninsula: ['⛰', 'Peninsula'], reef: ['🪸', 'Reef'], island: ['🏝', 'Island'], town: ['🏘', 'Town'], locality: ['📌', 'Locality'], river: ['〰', 'River'] };
  const ALIAS = { ramp: 'boat ramp slipway launch', pier: 'jetty pier wharf', cape: 'cape point head', camp: 'camp campsite', dock: 'dock launch', pass: 'pass channel' };
  const regionAt = (lat) => (lat < 0 ? 'tas' : 'palau');
  let searchIndex = [], shown = [], webHits = [];

  function buildIndex() {
    const out = [];
    const add = (name, kind, lat, lon, extra, more) => {
      if (!name || !Number.isFinite(lat) || !Number.isFinite(lon)) return;
      const label = (KINDS_TEXT[kind] || KINDS_TEXT.poi)[1];
      out.push({ name, kind, lat, lon, region: regionAt(lat), n: norm(name), extra: norm(`${label} ${ALIAS[kind] || ''} ${extra || ''}`), ...more });
    };
    for (const p of userPins) add(p.name, 'pin', p.lat, p.lon, `${p.cat} ${ALIAS[p.cat] || ''} ${p.group || ''} ${p.note || ''}`);
    for (const r of savedRoutes) if (r.points && r.points[0]) add(r.name, 'route', r.points[0].lat, r.points[0].lon, '', { route: r });
    for (const [id, L] of Object.entries(uiLaunches || {})) add(`My launch (${RG.LIST[id].name})`, 'launch', L.lat, L.lon);
    for (const reg of Object.values(RG.LIST)) for (const [k, p] of Object.entries(reg.presets)) if (k !== 'full') add(p.name, 'area', p.lat, p.lon);
    for (const p of builtInPois) add(p.name, 'poi', p.lat, p.lon, `${p.cat} ${ALIAS[p.cat] || ''}`);
    for (const list of Object.values(window.PADDLE_PLACES || {})) for (const [name, kind, lat, lon] of list) add(name, kind, lat, lon);
    searchIndex = out;
  }

  // Allows one typing mistake in words of 4+ letters, two in words of 8+
  function close(a, b) {
    const max = a.length >= 8 ? 2 : a.length >= 4 ? 1 : 0;
    if (!max || Math.abs(a.length - b.length) > max + 3) return false;
    let prev = Array.from({ length: b.length + 1 }, (_, j) => j), best = a.length;
    for (let i = 1; i <= a.length; i++) {
      const row = [i];
      for (let j = 1; j <= b.length; j++) row[j] = Math.min(prev[j] + 1, row[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = row;
    }
    for (const v of prev.slice(Math.max(0, a.length - max))) best = Math.min(best, v);
    return best <= max;
  }
  function score(it, q, words) {
    if (it.n === q) return 0;
    if (it.n.startsWith(q)) return 1;
    const parts = it.n.split(' ');
    if (words.every((w) => parts.some((p) => p.startsWith(w)))) return 2;
    if (it.n.includes(q)) return 3;
    const extra = it.extra.split(' ');
    if (words.every((w) => parts.some((p) => p.startsWith(w)) || extra.some((p) => p.startsWith(w)))) return 4;
    if (words.every((w) => parts.some((p) => p[0] === w[0] && close(w, p)))) return 5;
    return -1;
  }
  function refPoint() {
    if (gpsPt && inRegion(gpsPt)) return gpsPt;
    const [lon, lat] = mercToLonLat(view.cx, view.cy);
    return { lat, lon };
  }
  const recent = () => readJson('paddle_recent_v1', []);
  function runSearch() {
    const raw = $('searchInput').value.trim(), q = norm(raw), words = q.split(' '), ref = refPoint();
    const dist = (it) => window.PalauRouteEngine.haversineM(ref.lat, ref.lon, it.lat, it.lon);
    const coord = raw.match(/^(-?\d{1,2}(?:\.\d+)?)[,\s]+(-?\d{1,3}(?:\.\d+)?)$/);
    let hits, title = '';
    if (coord && Math.abs(+coord[1]) <= 90 && Math.abs(+coord[2]) <= 180) {
      hits = [{ name: `${(+coord[1]).toFixed(5)}, ${(+coord[2]).toFixed(5)}`, kind: 'coord', lat: +coord[1], lon: +coord[2], region: regionAt(+coord[1]) }];
    } else if (!q) {
      const mine = searchIndex.filter((i) => i.kind === 'pin' || i.kind === 'launch' || i.kind === 'route').sort((a, b) => dist(a) - dist(b));
      hits = [...recent(), ...mine].filter((v, i, all) => all.findIndex((o) => o.name === v.name && o.lat === v.lat) === i).slice(0, 25);
      title = hits.length ? 'Recent and saved' : 'Type a place, pin, "boat ramp", or coordinates.';
    } else {
      const bonus = { pin: -0.5, route: -0.4, launch: -0.4 };
      hits = searchIndex.map((it) => ({ it, s: score(it, q, words) })).filter((x) => x.s >= 0)
        .map((x) => ({ ...x, key: x.s + (bonus[x.it.kind] || 0), d: dist(x.it) }))
        .sort((a, b) => a.key - b.key || a.d - b.d).slice(0, 40).map((x) => x.it);
      if (!hits.length) title = 'Nothing saved on this phone matches.';
    }
    shown = [...hits, ...webHits];
    $('searchResults').innerHTML = (title ? `<p>${esc(title)}</p>` : '') + shown.map((r, i) => {
      const [icon, label] = KINDS_TEXT[r.kind] || KINDS_TEXT.poi, m = dist(r);
      return `<div class="hit"><button data-go="${i}"><span>${icon}</span><div><b>${esc(r.name)}</b><small>${label} · ${RG.LIST[r.region].name}${r.region === RG.cur().id ? ` · ${U.dist(m)}` : ''}${r.detail ? ` · ${esc(r.detail)}` : ''}</small></div></button><button data-add="${i}" aria-label="Add to route">+ Route</button></div>`;
    }).join('') + (q && !coord ? '<button id="webSearch" class="btn">Search online (OpenStreetMap)</button>' : '') + (webHits.length ? '<p>Online results © OpenStreetMap contributors</p>' : '');
  }
  async function searchOnline() {
    const b = $('webSearch'), q = $('searchInput').value.trim();
    if (!navigator.onLine) { b.textContent = 'No signal. Online search needs internet.'; return; }
    b.textContent = 'Searching…';
    try {
      const [w, s, e, n] = RG.cur().bbox;
      const res = await fetch(`https://nominatim.openstreetmap.org/search?format=jsonv2&limit=8&bounded=1&viewbox=${w},${n},${e},${s}&q=${encodeURIComponent(q)}`);
      if (!res.ok) throw new Error(res.status);
      webHits = (await res.json()).map((h) => ({ name: h.name || h.display_name.split(',')[0], detail: h.display_name.split(',').slice(1, 3).join(',').trim(), kind: 'web', lat: +h.lat, lon: +h.lon, region: regionAt(+h.lat) }));
      runSearch();
      if (!webHits.length) $('webSearch').textContent = `No online results in ${RG.cur().name}`;
    } catch (_) { b.textContent = 'Online search failed. Try again.'; }
  }
  // Land places get their conditions from the closest water within 1.5 km
  function nearestWater(lat, lon) {
    const [mx, my] = lonLatToMerc(lon, lat), k = 1 / Math.cos(lat * Math.PI / 180);
    if (isLand(mx, my) !== true) return null;
    for (let r = 50; r <= 1500; r += 50) {
      for (let deg = 0; deg < 360; deg += 15) {
        const x = mx + Math.sin(deg * Math.PI / 180) * r * k, y = my + Math.cos(deg * Math.PI / 180) * r * k;
        if (isLand(x, y) === false) return { mx: x, my: y, away: r };
      }
    }
    return null;
  }
  async function goTo(r, addRoute) {
    $('searchDlg').classList.remove('show');
    $('searchInput').blur();
    const keep = { name: r.name, kind: r.kind, lat: r.lat, lon: r.lon, region: r.region, route: r.route };
    try { localStorage.setItem('paddle_recent_v1', JSON.stringify([keep, ...recent().filter((o) => o.name !== r.name || o.lat !== r.lat)].slice(0, 8))); } catch (_) {}
    if (r.region !== RG.cur().id) await switchRegion(r.region);
    let [mx, my] = lonLatToMerc(r.lon, r.lat);
    view.cx = mx; view.cy = my; view.mpp = 12; gpsFollow = false; clampView();
    if (r.kind === 'route' && r.route) {
      routePoints = r.route.points.map((p) => ({ lat: p.lat, lon: p.lon }));
      setTab('route'); recomputeRoute(false); renderStaticLayers();
      return;
    }
    if (addRoute) {
      setTab('route');
      routePoints.push({ lat: r.lat, lon: r.lon, name: r.name });
      recomputeRoute(false); renderStaticLayers();
      return;
    }
    const water = nearestWater(r.lat, r.lon);
    let lat = r.lat, lon = r.lon, label = r.name;
    if (water) { mx = water.mx; my = water.my; [lon, lat] = mercToLonLat(mx, my); label = `${r.name} · water ${water.away} m away`; }
    else if (isLand(mx, my)) label = `${r.name} · on land`;
    tapPt = { mx, my, lat, lon, poi: { name: label, lat, lon, cat: 'custom' } };
    setTab('now'); setSnap('half'); renderStaticLayers();
  }
  $('searchBtn').addEventListener('click', () => {
    webHits = []; buildIndex();
    $('searchDlg').classList.add('show');
    $('searchInput').value = '';
    runSearch();
    $('searchInput').focus();
  });
  let typing = 0;
  $('searchInput').addEventListener('input', () => { webHits = []; clearTimeout(typing); typing = setTimeout(runSearch, 120); });
  $('searchClose').addEventListener('click', () => $('searchDlg').classList.remove('show'));
  $('searchResults').addEventListener('click', (e) => {
    if (e.target.closest('#webSearch')) { searchOnline(); return; }
    const b = e.target.closest('button[data-go], button[data-add]');
    if (b) goTo(shown[Number(b.dataset.go ?? b.dataset.add)], b.dataset.add !== undefined);
  });

  // ===== Setup checklist =====
  const PACK_FILES = { palau: 'palau_full_50m.ppack (whole area) or palau_50m_core.ppack (smaller)', tas: 'tasmania_bass_150m.ppack' };
  async function renderSetup() {
    const packs = [...loadedPacks.values()];
    const row = (ok, title, text, action, label, optional) => `<div class="check"><span class="${ok ? 'ok' : optional ? 'opt' : 'no'}">${ok ? '✓' : optional ? '○' : '!'}</span><div><b>${title}</b><small>${text}</small></div>${action ? `<button class="btn sm" data-setup="${action}">${label}</button>` : ''}</div>`;
    let protectedStore = false;
    try { protectedStore = await navigator.storage.persisted(); } catch (_) {}
    const installed = navigator.standalone === true || matchMedia('(display-mode: standalone)').matches;
    let missing = 1;
    try { missing = (await Promise.all(APP_FILES.map((n) => caches.match(n, { ignoreSearch: true })))).filter((r) => !r).length; } catch (_) {}
    const offline = !!(navigator.serviceWorker && navigator.serviceWorker.controller) && !missing;
    let html = '<h3>This phone</h3>' +
      row(installed, 'On your Home Screen', installed ? 'Opened as an app.' : 'In Safari tap Share, then Add to Home Screen. Then load your files inside that app, as it keeps its own storage.') +
      row(offline, 'Opens without signal', offline ? 'All app files are saved on this phone.' : 'Open the app with signal, then close it and open it again.') +
      row(protectedStore, 'Storage protected', protectedStore ? 'The phone should keep your files.' : 'Ask the phone not to clear your files.', protectedStore ? '' : 'persist', 'Ask', true);
    for (const reg of Object.values(RG.LIST)) {
      const core = preferredCores(reg.id)[0];
      const tiles = packs.filter((p) => p.kind === 'tiles' && RG.ofName(`${p.filename} ${p.name}`) === reg.id).length;
      const at = WX.fetchedAt(reg.id), age = at ? (Date.now() - at) / 3600000 : null;
      const places = ((window.PADDLE_PLACES || {})[reg.id] || []).length;
      html += `<h3>${reg.name}</h3>` +
        row(core && core.pinned, 'Tides and currents', core ? `${esc(core.filename)}${core.pinned ? ' saved on this phone' : ' loaded for now only. Load it again with "Pin to App Storage" ticked.'}` : `Load ${PACK_FILES[reg.id]} from Files.`, core && core.pinned ? '' : 'packs', 'Load') +
        row(tiles > 0, 'Map backgrounds', tiles ? `${tiles} loaded.` : 'Optional .ptiles files (satellite, topo).', tiles ? '' : 'packs', 'Load', true) +
        row(age !== null && age < 12, 'Forecast', age === null ? 'Not downloaded.' : age < 1 ? 'Under 1 h old.' : `${Math.round(age)} h old.`, 'wx:' + reg.id, age === null ? 'Get' : 'Update') +
        row(places > 0, 'Place names for search', places ? `${places.toLocaleString()} places, work offline.` : 'Pins and built-in places only.', '', '', true) +
        row(!!(uiLaunches || {})[reg.id], 'Launch point', (uiLaunches || {})[reg.id] ? 'Set. Offshore wind is checked near it.' : 'Tap your launch on the map, swipe up, "Set as launch point".', '', '', true);
    }
    $('setupList').innerHTML = html;
  }
  function openSetup() { $('setupDlg').classList.add('show'); renderSetup(); }
  function uiFirstRun() {
    const have = (id) => [...loadedPacks.values()].some((p) => p.kind === 'core' && RG.ofName(`${p.filename} ${p.name}`) === id);
    let seen = false;
    try { seen = !!localStorage.getItem('paddle_setup_seen'); } catch (_) {}
    if (loadedPacks.size === 0 || (!seen && !Object.keys(RG.LIST).every(have))) openSetup();
  }
  $('mSetup').addEventListener('click', openSetup);
  $('setupClose').addEventListener('click', () => {
    $('setupDlg').classList.remove('show');
    try { localStorage.setItem('paddle_setup_seen', '1'); } catch (_) {}
  });
  $('setupList').addEventListener('click', async (e) => {
    const b = e.target.closest('[data-setup]');
    if (!b) return;
    const [act, id] = b.dataset.setup.split(':');
    if (act === 'packs') { $('setupDlg').classList.remove('show'); $('btnPacks').click(); }
    if (act === 'persist') { try { await navigator.storage.persist(); } catch (_) {} renderSetup(); }
    if (act === 'wx') {
      b.textContent = '…';
      try { await WX.fetchOpenMeteo(7, () => {}, id); series = null; updateWxBadges(); renderWxAges(); uiRefresh(); renderSetup(); }
      catch (_) { b.textContent = 'No signal'; }
    }
  });
  // ===== Tide check: compare the model with official tide tables =====
  const TIDE_STATIONS = {
    palau: [{ id: 'malakal', name: 'Malakal Harbor', lat: 7.3333, lon: 134.4667, noaa: '1841367' }],
    tas: [
      { id: 'hobart', name: 'Hobart', lat: -42.881, lon: 147.337 },
      { id: 'springbay', name: 'Spring Bay', lat: -42.546, lon: 147.933 },
      { id: 'lowhead', name: 'Low Head', lat: -41.058, lon: 146.788 },
      { id: 'devonport', name: 'Devonport', lat: -41.170, lon: 146.368 },
      { id: 'burnie', name: 'Burnie', lat: -41.048, lon: 145.915 },
      { id: 'stanley', name: 'Stanley', lat: -40.766, lon: 145.305 },
    ],
  };
  const BOM_TABLES = 'https://www.bom.gov.au/oceanography/projects/ntc/tas_tide_tables.shtml';
  const tcRead = (k, d) => { try { return JSON.parse(localStorage.getItem(k)) || d; } catch (_) { return d; } };
  const tcSave = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); return true; } catch (_) { return false; } };
  const tcStation = () => TIDE_STATIONS[RG.cur().id].find((s) => s.id === $('tcStation').value) || TIDE_STATIONS[RG.cur().id][0];
  const tcHm = (utc) => { const d = new Date(utc + RG.off(utc)); return `${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}`; };
  const tcDay = (dateStr, plus = 0) => { const [y, m, d] = dateStr.split('-').map(Number); return RG.toUtc(Date.UTC(y, m - 1, d + plus)); };
  const tcDateStr = (utc) => new Date(utc + RG.off(utc)).toISOString().slice(0, 10);

  // The model point for a station: the nearest water cell within about 2 km
  function tcSpot(st) {
    if (!H) return null;
    const [cx, cy] = lonLatToMerc(st.lon, st.lat);
    const [x0, y0, x1, y1] = H.mercBounds;
    const wc = new Float64Array(curWc.length), ws = new Float64Array(curWs.length);
    computeWeightsAtUtcMs(Date.now(), wc, ws);
    let first = null;
    for (let r = 0; r <= 2000; r += 200) {
      for (let a = 0; a < (r ? 12 : 1); a++) {
        const mx = cx + r * Math.cos(a * Math.PI / 6), my = cy + r * Math.sin(a * Math.PI / 6);
        if (mx < x0 || mx > x1 || my < y0 || my > y1) continue;
        first = first || { mx, my };
        const fl = sampleFlowMercAtWeights(mx, my, wc, ws);
        if (fl && fl[2] > 0) return { mx, my };
      }
    }
    return first;
  }

  // Highs and lows from the model between two instants
  function tcModel(spot, from, to) {
    const wc = new Float64Array(curWc.length), ws = new Float64Array(curWs.length);
    const step = 360000, pts = [];
    for (let t = from; t <= to; t += step) {
      computeWeightsAtUtcMs(t, wc, ws);
      pts.push(sampleEtaMsl(spot.mx, spot.my, wc, ws) + (H.mllwOffset || 0));
    }
    const out = [];
    for (let i = 1; i < pts.length - 1; i++) {
      const a = pts[i - 1], b = pts[i], c = pts[i + 1];
      const type = b > a && b >= c ? 'H' : b < a && b <= c ? 'L' : '';
      if (!type) continue;
      const k = a - 2 * b + c, shift = k ? 0.5 * (a - c) / k : 0;
      out.push({ t: from + (i + shift) * step, v: b - 0.25 * (a - c) * shift, type });
    }
    return out;
  }

  // Typed text such as "04:42 1.67, 1159 0.55" becomes official highs and lows for the date
  function tcParse(text, dateStr, addHour) {
    const re = /(\d{1,2})[:.h]?(\d{2})\s*(am|pm)?\s*[ ,\t]\s*(-?\d*\.?\d+)/gi;
    const out = [];
    let m;
    while ((m = re.exec(text))) {
      let h = Number(m[1]);
      const min = Number(m[2]), ap = (m[3] || '').toLowerCase();
      if (ap) h = (h % 12) + (ap === 'pm' ? 12 : 0);
      if (h > 23 || min > 59) continue;
      out.push({ t: tcDay(dateStr) + (h * 60 + min + (addHour ? 60 : 0)) * 60000, v: Number(m[4]) });
    }
    out.sort((a, b) => a.t - b.t);
    out.forEach((e, i) => { const n = out[i + 1] || out[i - 1]; e.type = n ? (e.v > n.v ? 'H' : 'L') : ''; });
    return out;
  }

  function tcCompare(official, model, sameDatum) {
    const rows = official.map((o) => {
      let best = null;
      for (const m of model) {
        if (o.type && m.type !== o.type) continue;
        if (Math.abs(m.t - o.t) <= 4 * 3600000 && (!best || Math.abs(m.t - o.t) < Math.abs(best.t - o.t))) best = m;
      }
      return { o, m: best };
    });
    // Tasmanian tables use a different zero, so compare heights after removing the average difference
    const pairs = rows.filter((r) => r.m);
    const offset = sameDatum || !pairs.length ? 0 : pairs.reduce((s, r) => s + r.m.v - r.o.v, 0) / pairs.length;
    const useHeight = sameDatum || pairs.length > 1;
    for (const r of rows) {
      if (!r.m) { r.level = 2; continue; }
      r.min = Math.round((r.m.t - r.o.t) / 60000);
      r.dv = useHeight ? r.m.v - offset - r.o.v : null;
      const tl = Math.abs(r.min) <= 20 ? 0 : Math.abs(r.min) <= 45 ? 1 : 2;
      const hl = r.dv === null || Math.abs(r.dv) <= 0.15 ? 0 : Math.abs(r.dv) <= 0.3 ? 1 : 2;
      r.level = Math.max(tl, hl);
    }
    return { rows, offset };
  }

  const TC_MARK = ['<b class="tcOk">✓</b>', '<b class="tcWarn">!</b>', '<b class="tcBad">✕</b>'];
  const tcSigned = (n, d = 0) => `${n > 0 ? '+' : n < 0 ? '−' : ''}${Math.abs(n).toFixed(d)}`;

  function renderTideCheck() {
    const st = tcStation(), date = $('tcDate').value, noaa = !!st.noaa;
    $('tcNoaa').style.display = noaa ? '' : 'none';
    $('tcManual').style.display = noaa ? 'none' : '';
    $('tcMonth').innerHTML = '';
    $('tcMonthRow').style.display = noaa ? '' : 'none';
    const spot = tcSpot(st);
    if (!spot) { $('tcResult').innerHTML = `<p>${st.name} is outside the pack in use (${esc(activeCoreFilename || 'none loaded')}). Switch packs under More.</p>`; return; }
    let official = [];
    if (noaa) {
      const saved = tcRead(`paddle_noaa_${st.noaa}`, null);
      if (saved) official = saved.pred.filter((p) => tcDateStr(p[0]) === date).map((p) => ({ t: p[0], v: p[1], type: p[2] }));
      $('tcGet').textContent = saved ? `Official tides saved to ${saved.until}. Update` : 'Get official tides (needs signal)';
    } else {
      official = tcParse($('tcText').value, date, $('tcHour').checked);
    }
    const model = tcModel(spot, tcDay(date) - 4 * 3600000, tcDay(date, 1) + 4 * 3600000);
    const unit = U.s('height', 1).replace(/[\d.]+\s*/, '');
    const inDay = model.filter((m) => tcDateStr(m.t) === date);
    if (!official.length) {
      $('tcResult').innerHTML = `<p>${noaa ? 'No official tides saved for this date.' : 'Type the official tides above to compare.'} The app predicts:</p>` +
        inDay.map((m) => `<div class="tcRow"><span>${m.type === 'H' ? 'High' : 'Low'}</span><span>${tcHm(m.t)}</span><span>${U.s('height', m.v)}</span></div>`).join('');
      return;
    }
    const { rows, offset } = tcCompare(official, model, noaa);
    const bad = rows.filter((r) => r.level === 2).length, warn = rows.filter((r) => r.level === 1).length;
    const late = rows.every((r) => r.m && r.min > -90 && r.min < -35) || rows.every((r) => r.m && r.min > 35 && r.min < 90);
    $('tcResult').innerHTML =
      `<p class="tcVerdict">${bad ? `✕ ${bad} of ${rows.length} tides do not match` : warn ? `! ${warn} of ${rows.length} tides are a little off` : `✓ All ${rows.length} tides match`}</p>` +
      `<div class="tcRow tcHead"><span></span><span>Official</span><span>App</span><span>Difference</span></div>` +
      rows.map((r) => `<div class="tcRow"><span>${TC_MARK[r.level]} ${r.o.type === 'H' ? 'High' : r.o.type === 'L' ? 'Low' : ''}</span>` +
        `<span>${tcHm(r.o.t)}<small>${U.s('height', r.o.v)}</small></span>` +
        (r.m ? `<span>${tcHm(r.m.t)}<small>${U.s('height', r.m.v)}</small></span><span>${tcSigned(r.min)} min<small>${r.dv === null ? '' : `${tcSigned(parseFloat(U.s('height', r.dv)), 2)} ${unit}`}</small></span>`
          : '<span>none</span><span></span>') + '</div>').join('') +
      (!noaa && offset ? `<p>Heights are compared after removing a ${U.s('height', Math.abs(offset))} difference in zero level.</p>` : '') +
      (late && !noaa ? '<p><b>Every time is about an hour out.</b> Try the "add 1 hour" box, or untick it: the table may be in standard time.</p>' : '');
  }

  function tcCheckMonth() {
    const st = tcStation(), saved = tcRead(`paddle_noaa_${st.noaa}`, null), spot = tcSpot(st);
    if (!saved || !spot) { $('tcMonth').innerHTML = '<p>Get the official tides first.</p>'; return; }
    const from = tcDay($('tcDate').value), to = tcDay($('tcDate').value, 30);
    const official = saved.pred.filter((p) => p[0] >= from && p[0] < to).map((p) => ({ t: p[0], v: p[1], type: p[2] }));
    if (!official.length) { $('tcMonth').innerHTML = '<p>No saved official tides for those dates.</p>'; return; }
    const { rows } = tcCompare(official, tcModel(spot, from - 4 * 3600000, to + 4 * 3600000), true);
    const paired = rows.filter((r) => r.m);
    const avg = (f) => paired.reduce((s, r) => s + f(r), 0) / Math.max(1, paired.length);
    const flagged = [...new Set(rows.filter((r) => r.level === 2).map((r) => tcDateStr(r.o.t)))];
    $('tcMonth').innerHTML = `<p class="tcVerdict">${rows.filter((r) => r.level === 0).length} of ${rows.length} tides match, ${rows.filter((r) => r.level === 1).length} a little off, ${rows.filter((r) => r.level === 2).length} do not match</p>` +
      `<p>Typical difference: ${Math.round(avg((r) => Math.abs(r.min)))} min and ${U.s('height', avg((r) => Math.abs(r.dv)))}.</p>` +
      (flagged.length ? '<p>Days to look at (tap one):</p>' + flagged.map((d) => `<button class="btn sm" data-tcday="${d}">${d.slice(5)}</button>`).join(' ') : '');
  }

  async function tcDownload() {
    const st = tcStation(), b = $('tcGet');
    b.textContent = 'Getting…';
    try {
      const ymd = (ms) => new Date(ms).toISOString().slice(0, 10).replace(/-/g, '');
      const end = Date.now() + 400 * 86400000;
      const url = 'https://api.tidesandcurrents.noaa.gov/api/prod/datagetter?product=predictions&datum=MLLW&units=metric&time_zone=gmt&interval=hilo&format=json' +
        `&station=${st.noaa}&begin_date=${ymd(Date.now() - 30 * 86400000)}&end_date=${ymd(end)}`;
      const json = await (await fetch(url)).json();
      const pred = json.predictions.map((p) => [Date.parse(p.t.replace(' ', 'T') + 'Z'), Number(p.v), p.type]);
      if (!pred.length || !tcSave(`paddle_noaa_${st.noaa}`, { until: new Date(end).toISOString().slice(0, 10), pred })) throw new Error('not saved');
      renderTideCheck();
    } catch (err) {
      console.warn('NOAA tides failed:', err);
      b.textContent = 'Could not get them. Tap to retry with signal';
    }
  }

  const tcKey = () => `paddle_tide_typed_${tcStation().id}_${$('tcDate').value}`;
  function tcLoadTyped() {
    const saved = tcRead(tcKey(), null);
    $('tcText').value = saved ? saved.text : '';
    if (saved) $('tcHour').checked = saved.addHour;
    renderTideCheck();
  }
  $('mTide').addEventListener('click', () => {
    const list = TIDE_STATIONS[RG.cur().id];
    $('tcStation').innerHTML = list.map((s) => `<option value="${s.id}">${s.name}</option>`).join('');
    $('tcDate').value = selDateStr;
    $('tcDlg').classList.add('show');
    tcLoadTyped();
  });
  $('tcClose').addEventListener('click', () => $('tcDlg').classList.remove('show'));
  $('tcStation').addEventListener('change', tcLoadTyped);
  $('tcDate').addEventListener('change', () => { if ($('tcDate').value) tcLoadTyped(); });
  for (const id of ['tcText', 'tcHour']) $(id).addEventListener('input', () => { tcSave(tcKey(), { text: $('tcText').value, addHour: $('tcHour').checked }); renderTideCheck(); });
  $('tcGet').addEventListener('click', tcDownload);
  $('tcMonthBtn').addEventListener('click', tcCheckMonth);
  $('tcMonth').addEventListener('click', (e) => {
    const b = e.target.closest('[data-tcday]');
    if (b) { $('tcDate').value = b.dataset.tcday; tcLoadTyped(); $('tcDate').scrollIntoView(); }
  });


  // ===== In-app Debug Logger & One-Tap Tide Report Copier =====
  function appLog(tag, msg) {
    const arr = (window.__palauAppLogs = window.__palauAppLogs || []);
    const now = new Date();
    const ts = now.toISOString().slice(11, 19);
    const line = `${ts} [${tag}] ${String(msg)}`;
    arr.push(line);
    if (arr.length > 200) arr.splice(0, arr.length - 200);
    const ta = document.getElementById('logText');
    if (ta && document.getElementById('logDlg')?.classList.contains('show')) {
      ta.value = buildFullLogText(false);
    }
  }

  (function hookConsoleAndErrors() {
    if (window.__palauLogHooked) return;
    window.__palauLogHooked = true;
    const fmtArg = (a) => {
      if (a instanceof Error) return a.stack || a.message || String(a);
      if (typeof a === 'object' && a !== null) { try { return JSON.stringify(a).slice(0, 240); } catch (_) { return String(a); } }
      return String(a);
    };
    for (const lvl of ['warn', 'error']) {
      const orig = console[lvl].bind(console);
      console[lvl] = (...args) => {
        appLog(lvl.toUpperCase(), args.map(fmtArg).join(' '));
        return orig(...args);
      };
    }
    window.addEventListener('error', (e) => {
      appLog('ERR', `${e.message} (${e.filename || ''}:${e.lineno || 0})`);
    });
    window.addEventListener('unhandledrejection', (e) => {
      appLog('REJ', fmtArg(e.reason));
    });
    appLog('BOOT', `PWA v25 | ${navigator.platform || ''} | ${window.innerWidth}x${window.innerHeight}`);
  })();

  function copyTextRobust(text, btn, fallbackBox) {
    const orig = btn ? btn.textContent : '';
    const flash = (m) => {
      if (!btn) return;
      btn.textContent = m;
      setTimeout(() => { btn.textContent = orig; }, 1800);
    };
    const showFallback = () => {
      if (!fallbackBox) return;
      fallbackBox.style.display = 'block';
      fallbackBox.value = text;
      fallbackBox.focus();
      fallbackBox.select();
      try { fallbackBox.setSelectionRange(0, text.length); } catch (_) {}
    };
    const execCopy = () => {
      try {
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.setAttribute('readonly', '');
        ta.style.cssText = 'position:fixed;top:0;left:0;opacity:0;font-size:16px;';
        document.body.appendChild(ta);
        ta.focus();
        ta.select();
        ta.setSelectionRange(0, text.length);
        const ok = document.execCommand('copy');
        document.body.removeChild(ta);
        return ok;
      } catch (_) { return false; }
    };
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      try {
        navigator.clipboard.writeText(text).then(
          () => flash('✓ Copied'),
          () => { if (execCopy()) flash('✓ Copied'); else { showFallback(); flash('Select & copy below'); } }
        );
        return;
      } catch (_) {}
    }
    if (execCopy()) flash('✓ Copied');
    else { showFallback(); flash('Select & copy below'); }
  }

  function mercToLonLatSafe(mx, my) {
    const lon = mx * 180.0 / 20037508.342789244;
    const lat = (2.0 * Math.atan(Math.exp(my / 6378137.0)) - Math.PI / 2.0) * 180.0 / Math.PI;
    return [lon, lat];
  }

  function packSummaryLines() {
    const reg = RG.cur ? RG.cur() : { id: '?', name: '?' };
    const lines = [
      `region=${reg.id} | pack=${activeCoreFilename || 'none'} | paged=${pagedCore ? 'PPACK002' : (H ? 'PPACK001' : 'none')}`,
    ];
    if (H) {
      const mb = H.mercBounds ? H.mercBounds : null;
      let bb = '';
      if (mb) {
        const [w, s] = mercToLonLatSafe(mb[0], mb[1]);
        const [e, n] = mercToLonLatSafe(mb[2], mb[3]);
        bb = ` bounds=[${s.toFixed(3)}..${n.toFixed(3)}N, ${w.toFixed(3)}..${e.toFixed(3)}E]`;
      }
      lines.push(`grid=${H.nx}x${H.ny} eta=${H.nx_e}x${H.ny_e} mllwOffset=${H.mllwOffset ?? '?'} consts=${(H.constituents || []).join(',')}${bb}`);
    }
    return lines;
  }

  function tcBuildReport() {
    const st = tcStation();
    const date = ($('tcDate') && $('tcDate').value) || selDateStr;
    const noaa = !!st.noaa;
    const lines = [
      '=== TIDE CHECK REPORT ===',
      `time_utc=${new Date().toISOString()} | date=${date}`,
      ...packSummaryLines(),
      `station=${st.name} (${st.lat.toFixed(4)}, ${st.lon.toFixed(4)})${noaa ? ` NOAA:${st.noaa}` : ''}`,
    ];
    const spot = tcSpot(st);
    if (!spot) {
      lines.push('status=OUTSIDE_PACK_BOUNDS');
      return lines.join('\n');
    }
    const [slon, slat] = mercToLonLatSafe(spot.mx, spot.my);
    const dLat = (slat - st.lat) * 111320;
    const dLon = (slon - st.lon) * 111320 * Math.cos(st.lat * Math.PI / 180);
    const dM = Math.round(Math.hypot(dLat, dLon));
    lines.push(`sampled_cell=(${slat.toFixed(5)}, ${slon.toFixed(5)}) dist_from_station=${dM}m`);

    let official = [];
    const saved = noaa ? tcRead(`paddle_noaa_${st.noaa}`, null) : null;
    if (noaa && saved) {
      official = saved.pred.filter((p) => tcDateStr(p[0]) === date).map((p) => ({ t: p[0], v: p[1], type: p[2] }));
    } else if (!noaa) {
      official = tcParse($('tcText').value, date, $('tcHour').checked);
    }
    const model = tcModel(spot, tcDay(date) - 4 * 3600000, tcDay(date, 1) + 4 * 3600000);
    if (!official.length) {
      lines.push('day_official=NONE');
      for (const m of model.filter((x) => tcDateStr(x.t) === date)) {
        lines.push(`  app ${m.type} ${tcHm(m.t)} ${m.v.toFixed(2)}m`);
      }
    } else {
      const { rows, offset } = tcCompare(official, model, noaa);
      lines.push(`--- Day ${date} (m, MLLW${!noaa && offset ? `, datum_adj=${offset.toFixed(2)}m` : ''}) ---`);
      for (const r of rows) {
        const mark = r.level === 0 ? 'OK' : r.level === 1 ? 'WARN' : 'BAD';
        const oStr = `${tcHm(r.o.t)} ${r.o.v.toFixed(2)}m`;
        const mStr = r.m ? `${tcHm(r.m.t)} ${r.m.v.toFixed(2)}m` : 'none';
        const dStr = r.m ? `dt=${tcSigned(r.min)}m dh=${r.dv === null ? 'n/a' : tcSigned(r.dv, 2) + 'm'}` : 'unmatched';
        lines.push(`  [${mark.padEnd(4)}] ${r.o.type || '?'} | off=${oStr} | app=${mStr} | ${dStr}`);
      }
    }

    if (noaa && saved) {
      const from = tcDay(date), to = tcDay(date, 30);
      const off30 = saved.pred.filter((p) => p[0] >= from && p[0] < to).map((p) => ({ t: p[0], v: p[1], type: p[2] }));
      if (off30.length) {
        const { rows: r30 } = tcCompare(off30, tcModel(spot, from - 4 * 3600000, to + 4 * 3600000), true);
        const p30 = r30.filter((r) => r.m);
        const nOk = r30.filter((r) => r.level === 0).length;
        const nWarn = r30.filter((r) => r.level === 1).length;
        const nBad = r30.filter((r) => r.level === 2).length;
        const mean = (fn) => p30.reduce((s, r) => s + fn(r), 0) / Math.max(1, p30.length);
        const maxAbs = (fn) => p30.reduce((m, r) => Math.max(m, Math.abs(fn(r))), 0);
        lines.push(`--- 30-day summary (${date} +30d, n=${r30.length}, paired=${p30.length}) ---`);
        lines.push(`  match=${nOk} warn=${nWarn} bad=${nBad}`);
        lines.push(`  time: bias=${tcSigned(mean((r) => r.min), 1)} min | MAE=${mean((r) => Math.abs(r.min)).toFixed(1)} min | max=${Math.round(maxAbs((r) => r.min))} min`);
        lines.push(`  hgt : bias=${tcSigned(mean((r) => r.dv), 3)} m   | MAE=${mean((r) => Math.abs(r.dv)).toFixed(3)} m   | max=${maxAbs((r) => r.dv).toFixed(3)} m`);
      }
    }
    return lines.join('\n');
  }

  function buildFullLogText(includeTide) {
    const arr = window.__palauAppLogs || [];
    const parts = [
      '=== PALAU FLOW DEBUG LOG ===',
      `time_utc=${new Date().toISOString()}`,
      ...packSummaryLines(),
      `events=${arr.length}`,
      '--- events ---',
      ...(arr.length ? arr : ['(no events yet)']),
    ];
    if (includeTide) {
      parts.push('', tcBuildReport());
    }
    return parts.join('\n');
  }

  function openLogDialog() {
    const txt = buildFullLogText(false);
    $('logText').value = txt;
    $('logStatus').textContent = `${(window.__palauAppLogs || []).length} events · ${activeCoreFilename || 'no pack loaded'}`;
    $('logDlg').classList.add('show');
  }

  $('tcCopyBtn').addEventListener('click', () => {
    const rep = tcBuildReport();
    appLog('TIDE_CHECK', rep.split('\n').filter((l) => l.includes('time:') || l.includes('match=') || l.includes('station=')).join(' | '));
    copyTextRobust(rep, $('tcCopyBtn'), $('tcCopyBox'));
  });
  $('tcOpenLogBtn').addEventListener('click', () => {
    $('tcDlg').classList.remove('show');
    openLogDialog();
  });
  $('mLog').addEventListener('click', openLogDialog);
  $('logClose').addEventListener('click', () => $('logDlg').classList.remove('show'));
  $('logCopyBtn').addEventListener('click', () => {
    const txt = buildFullLogText(false);
    $('logText').value = txt;
    copyTextRobust(txt, $('logCopyBtn'), $('logText'));
  });
  $('logCopyAllBtn').addEventListener('click', () => {
    const txt = buildFullLogText(true);
    $('logText').value = txt;
    copyTextRobust(txt, $('logCopyAllBtn'), $('logText'));
  });
  $('logClearBtn').addEventListener('click', () => {
    window.__palauAppLogs = [];
    appLog('LOG', 'cleared');
    $('logText').value = buildFullLogText(false);
    $('logStatus').textContent = 'Cleared';
  });

  // --- Boot Sequence ---
  async function boot() {
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.register('./sw.js').catch(() => {});
    }
    document.getElementById('datePicker').value = selDateStr;
    document.getElementById('timeSlider').value = selMin;
    updateLegend();
    updateWxBadges();
    window.addEventListener('resize', resize);
    window.addEventListener('palau:hud-resize', () => { drawTideChart(); drawUIOverlay(); });
    resize();
    jumpPreset('full');

    // Load built-in Palau POIs
    try {
      const resp = await fetch('./pois.json');
      if (resp.ok) builtInPois = await resp.json();
    } catch (_) {}

    await loadRegionAssets();
    await restorePacks();

    if (loadedPacks.size === 0) {
      document.getElementById('appStatus').textContent = 'Ready · Load .ppack core & .ptiles basemaps';
      }
    uiFirstRun();


    setShowSqualls(showSqualls);
    setTimelineMode(timelineMode);
    updateActiveHarmonicWeights();
    renderStaticLayers();
    drawTideChart();
    requestAnimationFrame(animate);
  }

  boot();
})();

