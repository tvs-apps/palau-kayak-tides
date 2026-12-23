(() => {
  'use strict';

  const KT_PER_MS = 1.94384449;
  const PWT_OFFSET_MS = 9 * 3600 * 1000;
  const R_MERC = 6378137.0;
  const MAX_MERC = Math.PI * R_MERC;
  const STRIDE_X = 2097152.0;
  const STRIDE_Z = 4398046511104.0;
  const WX = window.PalauWeather;

  const PRESETS = {
    full:        { lon: 134.345, lat: 7.185, spanKm: 52 },
    koror:       { lon: 134.465, lat: 7.325, spanKm: 13 },
    kb:          { lon: 134.504, lat: 7.362, spanKm: 6 },
    lighthouse:  { lon: 134.462, lat: 7.285, spanKm: 9 },
    ulong:       { lon: 134.250, lat: 7.282, spanKm: 8 },
    ngerumekaol: { lon: 134.258, lat: 7.270, spanKm: 7 },
    german:      { lon: 134.282, lat: 7.128, spanKm: 8 },
    denges:      { lon: 134.416, lat: 7.175, spanKm: 9 },
    peleliu:     { lon: 134.255, lat: 7.030, spanKm: 13 },
  };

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
    rain:  { top: '<b>20+</b> mm',  bot: '<b>0</b> mm',   grad: 'linear-gradient(to top, rgba(96,165,220,0.25) 0%, #4084d6 10%, #38b282 25%, #e0c030 45%, #dc6028 70%, #b82c88 100%)' },
  };

  // Core tidal model state
  let H = null, depthU8 = null, uvQ = null, etaPlanes = null, reefImg = null;
  const sqrtLUT = new Float32Array(255);
  for (let i = 0; i < 255; i++) { const s = (i - 127) / 127.0; sqrtLUT[i] = Math.sign(s) * s * s; }

  const tileLayers = new Map();
  const loadedPacks = new Map();
  let activeLayerId = 'reef';
  let activeMode = 'tides'; // 'tides' | 'wind' | 'waves' | 'rain'
  let showFlow = true, showHeat = true;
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
    const d = new Date(Date.now() + PWT_OFFSET_MS);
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
  const sparkCanvas = document.getElementById('sparkCanvas');
  const driftCanvas = document.getElementById('driftCanvas');
  const baseCtx  = baseCanvas.getContext('2d');
  const heatCtx  = heatCanvas.getContext('2d');
  const flowCtx  = flowCanvas.getContext('2d');
  const uiCtx    = uiCanvas.getContext('2d');
  const tideCtx  = tideCanvas.getContext('2d');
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
    const d = new Date(utcMs + PWT_OFFSET_MS);
    return `${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')} PWT`;
  }
  function fmtPwtDateTime(utcMs) {
    const d = new Date(utcMs + PWT_OFFSET_MS);
    return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')} ${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}`;
  }
  function fmtDur(sec) {
    const m = Math.max(1, Math.round(sec / 60));
    const h = Math.floor(m / 60), rm = m % 60;
    return h > 0 ? `${h}h ${String(rm).padStart(2, '0')}m` : `${rm}m`;
  }
  function setMapClockFromUtcMs(utcMs) {
    const d = new Date(utcMs + PWT_OFFSET_MS);
    const y = Math.max(2026, Math.min(2030, d.getUTCFullYear()));
    selDateStr = `${y}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
    selMin = (Math.round((d.getUTCHours() * 60 + d.getUTCMinutes()) / 15) * 15) % 1440;
    document.getElementById('datePicker').value = selDateStr;
    document.getElementById('timeSlider').value = selMin;
  }

  // --- Pack Loaders ---
  async function loadCorePPack(file, pinned) {
    const headBuf = await file.slice(0, 12).arrayBuffer();
    const magic = new TextDecoder().decode(new Uint8Array(headBuf, 0, 8));
    if (magic !== 'PPACK001') throw new Error('Not a valid .ppack core file');
    const metaLen = new DataView(headBuf).getUint32(8, true);
    const meta = JSON.parse(new TextDecoder().decode(await file.slice(12, 12 + metaLen).arrayBuffer()));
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
    let off = 4 + hdrLen;
    const nCells = H.nx * H.ny;
    depthU8 = new Uint8Array(rawBuf, off, nCells); off += nCells;
    uvQ = new Int8Array(rawBuf, off, 26 * nCells); off += 26 * nCells;
    etaPlanes = new Float32Array(rawBuf, off, 13 * H.nx_e * H.ny_e);

    // Build 150m terrain & barrier-reef grid for localized wind/wave micro-physics!
    WX.initTerrainFromCore(H, depthU8);

    loadedPacks.set(file.name, { filename: file.name, kind: 'core', name: meta.name || '50m Currents + Reef', size: file.size, pinned });
    updateActiveHarmonicWeights();
    if (routePoints.length >= 2) recomputeRoute(false);
    if (view.cx === 0) jumpPreset('full'); else renderStaticLayers();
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

    const prev = tileLayers.get(layerId);
    if (prev) { for (const v of prev.cache.values()) if (v && v.close) v.close(); }

    tileLayers.set(layerId, {
      id: layerId, name: meta.name || layerId, filename: file.name,
      minZoom: meta.minZoom, maxZoom: meta.maxZoom, mime: meta.mime || '',
      count, file, idxView: new DataView(idxBuf), cache: new Map(),
    });
    loadedPacks.set(file.name, {
      filename: file.name, kind: 'tiles', name: `${meta.name} (z${meta.minZoom}-${meta.maxZoom})`,
      size: file.size, pinned, layerId,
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
      if (layer.cache.size > 220) {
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
    return Date.UTC(Y, M - 1, D, 0, 0, 0) - PWT_OFFSET_MS + selMin * 60000;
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
    document.getElementById('legTop').innerHTML = cfg.top;
    document.getElementById('legBot').innerHTML = cfg.bot;
    document.getElementById('legBar').style.background = cfg.grad;
  }

  function sampleFlow(mx, my) {
    if (!H) return null;
    const [x0, y0, x1, y1] = H.mercBounds;
    const col = ((mx - x0) / (x1 - x0) * H.nx) | 0;
    const row = ((y1 - my) / (y1 - y0) * H.ny) | 0;
    if (col < 0 || col >= H.nx || row < 0 || row >= H.ny) return null;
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
    const idx = row * H.nx + col;
    const d8 = depthU8[idx];
    if (d8 === 0) return null;
    const stride = H.nx * H.ny, sc = H.uvScales;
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
    const idx = row * H.nx + col;
    if (depthU8[idx] === 0) return [0, 0];
    const stride = H.nx * H.ny, sc = H.uvScales;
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

  function drawHeatmapFast() {
    heatCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
    heatCtx.clearRect(0, 0, cssW, cssH);
    if (!showHeat || !heatBounds || heatOff.width <= 0) return;
    const [sx0, sy0] = mercToScreen(heatBounds[0], heatBounds[3]);
    const [sx1, sy1] = mercToScreen(heatBounds[2], heatBounds[1]);
    heatCtx.imageSmoothingEnabled = true;
    heatCtx.drawImage(heatOff, sx0, sy0, sx1 - sx0, sy1 - sy0);
  }

  function drawHeatmap() {
    heatCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
    heatCtx.clearRect(0, 0, cssW, cssH);
    if (!showHeat) { heatBounds = null; return; }
    const curBounds = [
      view.cx - cssW * 0.5 * view.mpp,
      view.cy - cssH * 0.5 * view.mpp,
      view.cx + cssW * 0.5 * view.mpp,
      view.cy + cssH * 0.5 * view.mpp,
    ];

    const utcMs = getSelectedUtcMs();

    // --- TIDES MODE (50m harmonic current speed heatmap) ---
    if (activeMode === 'tides') {
      if (!H) return;
      const scale = 3;
      const hw = Math.max(1, Math.ceil(cssW / scale)), hh = Math.max(1, Math.ceil(cssH / scale));
      if (heatOff.width !== hw || heatOff.height !== hh) { heatOff.width = hw; heatOff.height = hh; }
      const img = heatOffCtx.createImageData(hw, hh), data = img.data;
      const [x0, y0, x1, y1] = H.mercBounds;
      const invW = H.nx / (x1 - x0), invH = H.ny / (y1 - y0), stride = H.nx * H.ny;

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
      heatOffCtx.putImageData(img, 0, 0);
      heatBounds = curBounds;
      heatCtx.imageSmoothingEnabled = true;
      heatCtx.drawImage(heatOff, 0, 0, cssW, cssH);
      return;
    }

    // --- WIND / WAVES / RAIN MODES (Localized Windy-Style Heatmap) ---
    if (!WX.prepareFieldAt(utcMs, currentMalakalEtaMsl)) return;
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
          data[o + 3] = s.land ? 58 : 126; // subtle on land, Windy-style shading on water
        } else if (activeMode === 'waves') {
          if (s.land) continue;
          const [r, g, b] = WX.waveColorRGBA(s.waveH);
          data[o] = r; data[o + 1] = g; data[o + 2] = b;
          data[o + 3] = Math.min(148, Math.round(52 + s.waveH * 55));
        } else if (activeMode === 'rain') {
          if (s.precipMm >= 0.1) {
            const [r, g, b] = WX.rainColorRGBA(s.precipMm);
            data[o] = r; data[o + 1] = g; data[o + 2] = b;
            data[o + 3] = Math.min(165, Math.round(55 + s.precipMm * 16));
          } else if (s.cloudPct > 35) {
            data[o] = 148; data[o + 1] = 180; data[o + 2] = 208;
            data[o + 3] = Math.round(((s.cloudPct - 35) / 65) * 48);
          }
        }
      }
    }
    heatOffCtx.putImageData(img, 0, 0);
    heatBounds = curBounds;
    heatCtx.imageSmoothingEnabled = true;
    heatCtx.drawImage(heatOff, 0, 0, cssW, cssH);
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
    const niceM = [50, 100, 200, 500, 1000, 2000, 5000, 10000, 20000].find((v) => v >= targetM * 0.6) || 1000;
    const barPx = niceM / view.mpp;
    const _hb = document.getElementById('hudBottom'); const _hbTop = _hb ? _hb.getBoundingClientRect().top : (cssH - 154); const bx = cssW - barPx - 14, by = Math.min(cssH - 58, _hbTop - 16);
    uiCtx.fillStyle = 'rgba(6, 19, 29, 0.72)';
    uiCtx.fillRect(bx - 6, by - 14, barPx + 12, 22);
    uiCtx.strokeStyle = '#e2f1fa'; uiCtx.lineWidth = 2;
    uiCtx.beginPath(); uiCtx.moveTo(bx, by + 4); uiCtx.lineTo(bx + barPx, by + 4); uiCtx.stroke();
    uiCtx.fillStyle = '#e2f1fa'; uiCtx.font = '700 10.5px sans-serif'; uiCtx.textAlign = 'right';
    uiCtx.fillText(niceM >= 1000 ? `${niceM / 1000} km` : `${niceM} m`, bx + barPx, by - 2);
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

  // --- Tide Chart & Cards ---
  function drawTideChart() {
    const hh = String(Math.floor(selMin / 60)).padStart(2, '0'), mm = String(selMin % 60).padStart(2, '0');
    document.getElementById('clockLabel').textContent = `${selDateStr}  ${hh}:${mm} PWT`;
    if (!H) return;

    const rect = tideCanvas.getBoundingClientRect();
    const w = Math.max(100, Math.round(rect.width)), h = Math.max(36, Math.round(rect.height));
    tideCanvas.width = w * dpr; tideCanvas.height = h * dpr;
    tideCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
    tideCtx.clearRect(0, 0, w, h);

    const [Y, M, D] = selDateStr.split('-').map(Number);
    const day0Utc = Date.UTC(Y, M - 1, D, 0, 0, 0) - PWT_OFFSET_MS;
    const N = 96, vals = new Float32Array(N + 1);
    const wc = new Float64Array(6), ws = new Float64Array(6);
    for (let i = 0; i <= N; i++) { computeWeightsAtUtcMs(day0Utc + i * 900000, wc, ws); vals[i] = evalMalakalMllw(wc, ws); }

    const yOf = (v) => h - 6 - ((v + 0.1) / 2.2) * (h - 14);
    tideCtx.strokeStyle = 'rgba(255,255,255,0.10)'; tideCtx.lineWidth = 1;
    tideCtx.fillStyle = 'rgba(147,180,200,0.65)'; tideCtx.font = '10px sans-serif'; tideCtx.textAlign = 'left';
    for (const hr of [0, 6, 12, 18]) {
      const gx = (hr / 24) * w;
      tideCtx.beginPath(); tideCtx.moveTo(gx, 0); tideCtx.lineTo(gx, h); tideCtx.stroke();
      tideCtx.fillText(`${String(hr).padStart(2, '0')}:00`, gx + 3, h - 3);
    }

    // Subtle rain bars behind tide curve when weather covers this day
    if (WX.isUtcCovered(day0Utc + 12 * 3600000)) {
      const [cmX, cmY] = lonLatToMerc(134.35, 7.18);
      for (let hr = 0; hr < 24; hr++) {
        const s = WX.sampleAtMerc(cmX, cmY, day0Utc + hr * 3600000, 0, 0, 0);
        if (s && s.precipMm > 0.15) {
          const bh = Math.min(h - 4, s.precipMm * 4.2);
          tideCtx.fillStyle = 'rgba(56, 189, 248, 0.25)';
          tideCtx.fillRect((hr / 24) * w, h - bh, w / 24 - 0.5, bh);
        }
      }
    }

    tideCtx.beginPath(); tideCtx.moveTo(0, h);
    for (let i = 0; i <= N; i++) tideCtx.lineTo((i / N) * w, yOf(vals[i]));
    tideCtx.lineTo(w, h); tideCtx.closePath();
    const grad = tideCtx.createLinearGradient(0, 0, 0, h);
    grad.addColorStop(0, 'rgba(56, 189, 248, 0.42)'); grad.addColorStop(1, 'rgba(56, 189, 248, 0.04)');
    tideCtx.fillStyle = grad; tideCtx.fill();

    tideCtx.beginPath();
    for (let i = 0; i <= N; i++) { const x = (i / N) * w, y = yOf(vals[i]); if (i === 0) tideCtx.moveTo(x, y); else tideCtx.lineTo(x, y); }
    tideCtx.strokeStyle = '#38bdf8'; tideCtx.lineWidth = 2; tideCtx.stroke();

    tideCtx.font = '700 9.5px sans-serif'; tideCtx.textAlign = 'center';
    for (let i = 1; i < N; i++) {
      const isHi = vals[i] > vals[i - 1] && vals[i] >= vals[i + 1];
      const isLo = vals[i] < vals[i - 1] && vals[i] <= vals[i + 1];
      if (!isHi && !isLo) continue;
      const x = Math.max(24, Math.min(w - 24, (i / N) * w)), y = yOf(vals[i]), mins = i * 15;
      const hhmm = `${String(Math.floor(mins / 60)).padStart(2, '0')}:${String(mins % 60).padStart(2, '0')}`;
      tideCtx.fillStyle = isHi ? '#fde047' : '#67e8f9';
      tideCtx.fillText(`${vals[i].toFixed(1)}m ${hhmm}`, x, isHi ? Math.max(10, y - 4) : Math.min(h - 12, y + 10));
    }

    const cx = (selMin / 1440) * w;
    tideCtx.strokeStyle = '#ffffff'; tideCtx.lineWidth = 2;
    tideCtx.beginPath(); tideCtx.moveTo(cx, 0); tideCtx.lineTo(cx, h); tideCtx.stroke();

    const curIdx = Math.min(N, Math.round(selMin / 15));
    const trend = curIdx < N && vals[curIdx + 1] > vals[curIdx] ? '▲ Rising' : '▼ Falling';
    document.getElementById('tideLabel').textContent = `Malakal: ${vals[curIdx].toFixed(2)}m MLLW  ${trend}`;
  }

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

  function updateTapCard() {
    const card = document.getElementById('tapCard');
    if (!tapPt) { card.classList.remove('show'); return; }
    document.getElementById('driftCard').classList.remove('show');

    const titleEl = document.getElementById('tapTitle');
    const noteEl = document.getElementById('tapNote');
    const editBtn = document.getElementById('btnTapEditPin');
    const saveBtn = document.getElementById('btnTapSavePin');

    if (tapPt.poi) {
      const meta = CAT_META[tapPt.poi.cat] || CAT_META.custom;
      titleEl.innerHTML = `<span style="color:${tapPt.poi.color || meta.color}">${meta.sym}</span> ${tapPt.poi.name} <span style="font-size:10.5px;color:#93b4c8;font-weight:600;">(${meta.label})</span>`;
      titleEl.style.display = 'block';
      if (tapPt.poi.note) { noteEl.textContent = tapPt.poi.note; noteEl.style.display = 'block'; }
      else noteEl.style.display = 'none';
      editBtn.style.display = tapPt.poi.isUser ? 'inline-block' : 'none';
      saveBtn.textContent = tapPt.poi.isUser ? '+ Duplicate Pin' : '+ Save Custom Pin';
    } else {
      titleEl.style.display = 'none';
      noteEl.style.display = 'none';
      editBtn.style.display = 'none';
      saveBtn.textContent = '+ Save Pin';
    }

    const navEl = document.getElementById('tapNav');
    if (gpsPt) {
      const dkm = window.PalauRouteEngine.haversineM(gpsPt.lat, gpsPt.lon, tapPt.lat, tapPt.lon) / 1000;
      const brg = window.PalauRouteEngine.bearingDeg(gpsPt.lat, gpsPt.lon, tapPt.lat, tapPt.lon);
      navEl.textContent = `From GPS: ${dkm.toFixed(2)} km · Bearing ${Math.round(brg)}° (${compassDir(brg)})`;
      navEl.style.display = 'block';
    } else {
      navEl.style.display = 'none';
    }

    const s = sampleFlow(tapPt.mx, tapPt.my);
    let eta = currentMalakalEtaMsl;
    if (H) eta = sampleEtaMsl(tapPt.mx, tapPt.my, curWc, curWs);

    if (s) {
      const spdMs = Math.hypot(s[0], s[1]);
      const kt = spdMs * KT_PER_MS;
      const deg = ((Math.atan2(s[0], s[1]) * 180 / Math.PI) + 360) % 360;
      document.getElementById('tapSpeed').textContent = kt < 0.04 ? 'Slack Tide' : `${kt.toFixed(2)} kt`;
      document.getElementById('tapDir').textContent = kt < 0.04 ? '(< 0.04 kt)' : `→ ${Math.round(deg)}° ${compassDir(deg)}`;
      document.getElementById('tapDepth').textContent = `Depth: ${Math.max(0, s[2] + eta).toFixed(1)} m`;
      document.getElementById('tapTide').textContent = `Tide: ${(eta + H.mllwOffset).toFixed(2)}m MLLW`;
    } else {
      const elevM = WX.sampleElevAtMerc ? WX.sampleElevAtMerc(tapPt.mx, tapPt.my) : 0;
      document.getElementById('tapSpeed').textContent = elevM >= 0.8 ? `Land · ${Math.round(elevM)} m` : (H ? 'Land / Dry Reef' : 'No Tide Pack');
      document.getElementById('tapDir').textContent = elevM >= 0.8 ? 'USGS 10m DEM' : '';
      document.getElementById('tapDepth').textContent = elevM >= 0.8 ? `Elev: ${elevM.toFixed(0)} m` : 'Depth: —';
      document.getElementById('tapTide').textContent = H ? `Tide: ${(eta + H.mllwOffset).toFixed(2)}m MLLW` : 'Tide: —';
    }
    document.getElementById('tapCoord').textContent = `${tapPt.lat.toFixed(4)}°N, ${tapPt.lon.toFixed(4)}°E`;

    // Localized Weather & Barrier-Reef Wave Readout
    const wxBox = document.getElementById('tapWxBox');
    const wx = WX.sampleAtMerc(tapPt.mx, tapPt.my, getSelectedUtcMs(), eta, s ? s[0] : 0, s ? s[1] : 0);
    if (wx && wx.valid) {
      const shelterTag = wx.microActive
        ? (wx.windExp < 0.78
            ? `<span style="color:#34d399;">(${Math.round(wx.windExp * 100)}% island lee · raw ${Math.round(wx.rawWindKt)}kt)</span>`
            : wx.windExp > 1.04
              ? `<span style="color:#fbbf24;">(${Math.round(wx.windExp * 100)}% funneled · raw ${Math.round(wx.rawWindKt)}kt)</span>`
              : `<span style="color:#93b4c8;">(exposed)</span>`)
        : '<span style="color:#93b4c8;">(offshore grid)</span>';

      const reefTag = wx.microActive
        ? `Swell ${wx.swellH.toFixed(2)}m (${Math.round(wx.swellTrans * 100)}% past reef) + Chop ${wx.chopH.toFixed(2)}m (${(wx.fetchM / 1000).toFixed(1)}km fetch)`
        : `Swell ${wx.rawSwellH.toFixed(2)}m @ ${wx.swellT.toFixed(0)}s`;

      const ripHtml = wx.ripRisk !== 'none'
        ? ` <span class="ripBadge">⚠ ${wx.ripRisk.toUpperCase()} PASS RIP</span>` : '';

      wxBox.innerHTML =
        `<div><b>💨 Wind:</b> ${wx.windKt.toFixed(1)} kt (gusts ${Math.round(wx.gustKt)} kt) from ${Math.round(wx.windFromDeg)}° ${compassDir(wx.windFromDeg)} ${shelterTag}</div>` +
        `<div><b>🌊 Waves:</b> ${wx.land ? 'Land' : `${wx.waveH.toFixed(2)} m · ${reefTag}`}${ripHtml}</div>` +
        `<div><b>${wx.wxIcon} ${wx.wxDesc}:</b> Rain ${wx.precipMm.toFixed(1)} mm/h (${Math.round(wx.precipProb)}%) · ${wx.tempC.toFixed(1)}°C · ${Math.round(wx.pressureHpa)} hPa</div>`;
      wxBox.style.display = 'block';
    } else {
      wxBox.style.display = 'none';
    }

    // 24h Sparkline (Current speed in tides mode, or local wind/wave in weather modes)
    const rect = sparkCanvas.getBoundingClientRect();
    const w = Math.max(120, Math.round(rect.width)), h = 44;
    sparkCanvas.width = w * dpr; sparkCanvas.height = h * dpr;
    sparkCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
    sparkCtx.clearRect(0, 0, w, h);

    const [Y, M, D] = selDateStr.split('-').map(Number);
    const day0Utc = Date.UTC(Y, M - 1, D, 0, 0, 0) - PWT_OFFSET_MS;

    if (activeMode !== 'tides' && wx && wx.valid) {
      const vals = new Float32Array(25);
      let maxV = activeMode === 'waves' ? 1.5 : (activeMode === 'rain' ? 6 : 20);
      for (let i = 0; i <= 24; i++) {
        const ws = WX.sampleAtMerc(tapPt.mx, tapPt.my, day0Utc + i * 3600000, eta, 0, 0);
        const v = !ws ? 0 : (activeMode === 'waves' ? ws.waveH : (activeMode === 'rain' ? ws.precipMm : ws.windKt));
        vals[i] = v;
        if (v > maxV) maxV = v;
      }
      sparkCtx.beginPath();
      for (let i = 0; i <= 24; i++) {
        const x = (i / 24) * w, y = h - 4 - (vals[i] / maxV) * (h - 10);
        if (i === 0) sparkCtx.moveTo(x, y); else sparkCtx.lineTo(x, y);
      }
      sparkCtx.strokeStyle = activeMode === 'waves' ? '#38bdf8' : (activeMode === 'rain' ? '#a855f7' : '#facc15');
      sparkCtx.lineWidth = 2; sparkCtx.stroke();
      const cx = (selMin / 1440) * w;
      sparkCtx.strokeStyle = '#ffffff'; sparkCtx.lineWidth = 1.5;
      sparkCtx.beginPath(); sparkCtx.moveTo(cx, 0); sparkCtx.lineTo(cx, h); sparkCtx.stroke();
      sparkCtx.fillStyle = '#93b4c8'; sparkCtx.font = '9.5px sans-serif'; sparkCtx.textAlign = 'left';
      const lbl = activeMode === 'waves' ? `24h Wave (max ${maxV.toFixed(1)}m)` : (activeMode === 'rain' ? `24h Rain (max ${maxV.toFixed(1)}mm/h)` : `24h Local Wind (max ${Math.round(maxV)}kt)`);
      sparkCtx.fillText(lbl, 4, 10);
    } else if (H && s) {
      const [x0, y0, x1, y1] = H.mercBounds;
      const col = Math.max(0, Math.min(H.nx - 1, ((tapPt.mx - x0) / (x1 - x0) * H.nx) | 0));
      const row = Math.max(0, Math.min(H.ny - 1, ((y1 - tapPt.my) / (y1 - y0) * H.ny) | 0));
      const vals = new Float32Array(49);
      const wc = new Float64Array(6), ws = new Float64Array(6);
      let maxKt = 0.8;
      for (let i = 0; i <= 48; i++) {
        computeWeightsAtUtcMs(day0Utc + i * 1800000, wc, ws);
        const [u, v] = sampleFlowAtUtc(col, row, wc, ws);
        vals[i] = Math.hypot(u, v) * KT_PER_MS;
        if (vals[i] > maxKt) maxKt = vals[i];
      }
      sparkCtx.beginPath();
      for (let i = 0; i <= 48; i++) {
        const x = (i / 48) * w, y = h - 4 - (vals[i] / maxKt) * (h - 10);
        if (i === 0) sparkCtx.moveTo(x, y); else sparkCtx.lineTo(x, y);
      }
      sparkCtx.strokeStyle = '#34d399'; sparkCtx.lineWidth = 2; sparkCtx.stroke();
      const cx = (selMin / 1440) * w;
      sparkCtx.strokeStyle = '#ffffff'; sparkCtx.lineWidth = 1.5;
      sparkCtx.beginPath(); sparkCtx.moveTo(cx, 0); sparkCtx.lineTo(cx, h); sparkCtx.stroke();
      sparkCtx.fillStyle = '#93b4c8'; sparkCtx.font = '9.5px sans-serif'; sparkCtx.textAlign = 'left';
      sparkCtx.fillText(`24h Current (peak ${maxKt.toFixed(2)} kt)`, 4, 10);
    }

    card.classList.add('show');
  }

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
    const deltaTxt = deltaMin === 0 ? 'neutral' : (deltaMin > 0 ? `+${deltaMin}m slower` : `${deltaMin}m faster`);
    const wxSummary = a.wxUsed
      ? `<br><span style="color:#fbbf24;">💨 Max Wind ${Math.round(a.maxWindKt)} kt · 🌊 Max Wave ${a.maxWaveM.toFixed(1)} m · 🌧 Rain ${Math.round(a.maxPrecipProb)}%</span>`
      : '';

    statsEl.innerHTML =
      `<b>${a.totalDistKm.toFixed(2)} km</b> (${a.totalDistNm.toFixed(2)} NM) · ` +
      `Est: <b>${fmtDur(a.estSec)}</b> <span style="color:#93b4c8;">(${fmtDur(a.fastSec)}–${fmtDur(a.slowSec)}, ${deltaTxt})</span><br>` +
      `ETA: <b>${fmtPwtTime(a.endUtcMs)}</b> · Max Tide: <b>${a.maxCurKt.toFixed(2)} kt</b>` +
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
      `⚠ Spot #${hz.num}/${routeAnalysis.hazards.length} (${(hz.distFromStartM / 1000).toFixed(1)} km · ${fmtPwtTime(hz.arrivalUtcMs)})`;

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
    const alongWord = hz.alongKmh >= 0 ? `Push +${hz.alongKmh.toFixed(1)} km/h` : `Head ${hz.alongKmh.toFixed(1)} km/h`;
    const wxCells = routeAnalysis.wxUsed
      ? `<div class="driftCell"><div class="driftLbl">Local Wind & Drag</div><div class="driftVal">${Math.round(hz.windKt)} kt ${compassDir(hz.windFromDeg)} (${hz.windDragKmh >= 0 ? '+' : ''}${hz.windDragKmh.toFixed(1)} km/h)</div></div>` +
        `<div class="driftCell"><div class="driftLbl">Local Waves / Rip</div><div class="driftVal">${hz.waveH.toFixed(2)} m ${hz.ripRisk !== 'none' ? '· ' + hz.ripRisk.toUpperCase() : ''}</div></div>`
      : '';

    gridEl.innerHTML =
      `<div class="driftCell"><div class="driftLbl">Steer Heading (Ferry)</div><div class="driftVal" style="color:#38bdf8;">${hz.holdable ? `${Math.round(hz.steerDeg)}° (${Math.round(hz.ferryDegAbs)}° ${hz.crabSide})` : 'UNHOLDABLE'}</div></div>` +
      `<div class="driftCell"><div class="driftLbl">Net Speed Over Ground</div><div class="driftVal">${hz.sogKmh.toFixed(1)} km/h (${alongWord})</div></div>` +
      `<div class="driftCell"><div class="driftLbl">Tidal Current</div><div class="driftVal">${hz.curKt.toFixed(2)} kt → ${compassDir(hz.curToDeg)}</div></div>` +
      `<div class="driftCell"><div class="driftLbl">Uncompensated Drift</div><div class="driftVal" style="color:#fb923c;">${Math.round(hz.driftPer10MinM)} m / 10m (${hz.driftSide})</div></div>` +
      wxCells;

    const tipEl = document.getElementById('driftTip');
    const jumpBtn = document.getElementById('btnJumpBestWindow');
    if (hz.bestWindow && Math.abs(hz.bestWindow.offMin) >= 15) {
      const sign = hz.bestWindow.offMin > 0 ? '+' : '';
      tipEl.textContent = `Better window: shift launch by ${sign}${hz.bestWindow.offMin} min (arrive ${fmtPwtTime(hz.bestWindow.utcMs)} → ${hz.bestWindow.curKt.toFixed(2)} kt, SOG ${hz.bestWindow.sogKmh.toFixed(1)} km/h).`;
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
      if (ts - lastPlayTs > 140) {
        lastPlayTs = ts;
        selMin = (selMin + 15) % 1440;
        document.getElementById('timeSlider').value = selMin;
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
    view.mpp = Math.max(0.35, Math.min(260, view.mpp));
    const [x0, y0] = lonLatToMerc(133.8, 6.7), [x1, y1] = lonLatToMerc(134.9, 7.75);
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
        view.mpp = Math.max(0.35, Math.min(260, pinch.startMpp * (pinch.startDist / dist)));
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
    drawUIOverlay();
    updateTapCard();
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
    view.mpp = Math.max(0.35, Math.min(260, view.mpp * scale));
    view.cx = mxBefore - (pos.x - cssW * 0.5) * view.mpp;
    view.cy = myBefore + (pos.y - cssH * 0.5) * view.mpp;
    clampView();
    gpsFollow = false; document.getElementById('btnFollow').classList.remove('good');
    scheduleFastRender(true);
  }, { passive: false });

  function jumpPreset(key) {
    const p = PRESETS[key] || PRESETS.full;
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
  function setActiveMode(mode) {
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
      `Covers: <b>${fmtPwtDateTime(meta.startUtcMs)}</b> → <b>${fmtPwtDateTime(meta.endUtcMs)} PWT</b> (${meta.hours}h)<br>` +
      `<span style="color:#34d399;">Cached ${ageHr < 1 ? 'just now' : `${ageHr.toFixed(1)}h ago`} · ${terrainTxt}</span>`;

    const days = WX.getDailySummaries();
    dailyEl.innerHTML = days.map((d) =>
      `<div class="listRow dayRow" data-wx-day="${d.dateStr}">` +
      `<div><b>${d.icon} ${d.dateStr}</b><div style="font-size:11px;color:#93b4c8;">Wind ${Math.round(d.maxWindKt)}kt (G${Math.round(d.maxGustKt)}) ${compassDir(d.domFromDeg)} · Swell ${d.maxSwellM.toFixed(1)}m</div></div>` +
      `<div style="text-align:right;"><span class="tag">${d.rainMm > 0.2 ? `${d.rainMm.toFixed(1)}mm` : 'Dry'}</span></div>` +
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
    document.getElementById('wxStatus').textContent = 'Weather cache cleared.';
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
  document.getElementById('layerSelect').addEventListener('change', (e) => { activeLayerId = e.target.value; drawBasemap(); });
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
      if (tapPt) updateTapCard();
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
    tapPt = null; document.getElementById('tapCard').classList.remove('show'); drawUIOverlay();
  });

  document.getElementById('timeSlider').addEventListener('input', (e) => { selMin = Number(e.target.value); onTimeChanged(true); });
  document.getElementById('datePicker').addEventListener('change', (e) => { if (e.target.value) { selDateStr = e.target.value; onTimeChanged(true); } });
  document.getElementById('btnPlay').addEventListener('click', (e) => {
    playing = !playing; e.target.textContent = playing ? '⏸' : '▶'; e.target.classList.toggle('active', playing);
  });
  document.getElementById('btnStepBack').addEventListener('click', () => { selMin = (selMin - 60 + 1440) % 1440; document.getElementById('timeSlider').value = selMin; onTimeChanged(true); });
  document.getElementById('btnStepFwd').addEventListener('click', () => { selMin = (selMin + 60) % 1440; document.getElementById('timeSlider').value = selMin; onTimeChanged(true); });
  document.getElementById('btnNow').addEventListener('click', () => {
    const now = getTodayPwt();
    selDateStr = now.dateStr; selMin = now.min;
    document.getElementById('datePicker').value = selDateStr;
    document.getElementById('timeSlider').value = selMin;
    onTimeChanged(true);
  });

  // --- Route Panel Controls ---
  function toggleRoutePanel(open) {
    routeMode = open;
    document.getElementById('routePanel').classList.toggle('show', open);
    document.getElementById('btnRoute').classList.toggle('active', open);
    if (open) {
      routeStartUtcMs = getSelectedUtcMs();
      document.getElementById('routeSpeedInput').value = routeSpeedKmh;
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
    routeSpeedKmh = Math.max(2, Math.min(12, parseFloat(e.target.value) || 5.5));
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
    if (loadedPacks.size === 0) {
      el.innerHTML = '<div style="font-size:12px;color:#93b4c8;text-align:center;padding:8px;">No offline packs loaded yet.</div>';
      return;
    }
    el.innerHTML = [...loadedPacks.values()].map((p) =>
      `<div class="listRow"><div><b>${p.name}</b><div style="font-size:10.5px;color:#93b4c8;">${p.filename} · ${(p.size / 1048576).toFixed(1)} MB</div></div>` +
      `<div style="display:flex;gap:6px;align-items:center;"><span class="tag ${p.pinned ? '' : 'mem'}">${p.pinned ? 'Pinned' : 'Session'}</span>` +
      `<button class="btn bad" data-rm="${p.filename}">✕</button></div></div>`
    ).join('');
    el.querySelectorAll('button[data-rm]').forEach((b) => b.addEventListener('click', async () => {
      const fn = b.dataset.rm;
      const rec = loadedPacks.get(fn);
      if (rec && rec.pinned) { try { await opfsCall({ cmd: 'delete', filename: fn, name: fn }); } catch (_) {} }
      if (rec && rec.layerId) tileLayers.delete(rec.layerId);
      loadedPacks.delete(fn);
      refreshLayerDropdown(); renderPackList(); renderStaticLayers();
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
        if (loadFile.name.toLowerCase().endsWith('.ppack')) await loadCorePPack(loadFile, pinned);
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

  // --- Boot Sequence ---
  async function boot() {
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

    // Load bundled USGS 10m-derived elevation grid for height-scaled wind & bushwalk elevation
    try {
      const demResp = await fetch('./palau_dem.bin.gz');
      if (demResp.ok) {
        const demBlob = await demResp.blob();
        const ds = new DecompressionStream('gzip');
        const demBuf = await new Response(demBlob.stream().pipeThrough(ds)).arrayBuffer();
        WX.loadElevationBuffer(demBuf);
      }
    } catch (_) {}

    // Restore OPFS pinned packs
    try {
      const root = await navigator.storage.getDirectory();
      const files = [];
      for await (const [name, handle] of root.entries()) {
        const lo = name.toLowerCase();
        if (handle.kind === 'file' && (lo.endsWith('.ppack') || lo.endsWith('.ptiles'))) {
          files.push(await handle.getFile());
        }
      }
      files.sort((a, b) => (a.name.toLowerCase().endsWith('.ppack') ? 0 : 1) - (b.name.toLowerCase().endsWith('.ppack') ? 0 : 1));
      for (const f of files) {
        try {
          if (f.name.toLowerCase().endsWith('.ppack')) await loadCorePPack(f, true);
          else await loadTilePack(f, true);
        } catch (err) {
          console.warn('Skipped corrupt OPFS pack:', f.name, err);
        }
      }
    } catch (_) {}

    if (loadedPacks.size === 0) {
      document.getElementById('appStatus').textContent = 'Ready · Load .ppack core & .ptiles basemaps';
      packModal.classList.add('show');
    }

    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.register('./sw.js').catch(() => {});
    }

    updateActiveHarmonicWeights();
    renderStaticLayers();
    drawTideChart();
    requestAnimationFrame(animate);
  }

  boot();
})();

  // Load precomputed Mac 2D Navier-Stokes Wind CFD Atlas (~1.5 MB gzipped, offline-cached)
  (async () => {
    try {
      const resp = await fetch('./palau_wind_atlas.bin.gz');
      if (!resp.ok) return;
      let buf;
      if (typeof DecompressionStream === 'function' && resp.body) {
        buf = await new Response(resp.body.pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
      } else {
        buf = await resp.arrayBuffer();
      }
      if (window.PalauWeather && window.PalauWeather.loadWindAtlasBuffer) {
        window.PalauWeather.loadWindAtlasBuffer(buf);
        if (typeof renderStaticLayers === 'function') renderStaticLayers();
      }
    } catch (err) {
      console.warn('Wind CFD atlas load skipped:', err);
    }
  })();

