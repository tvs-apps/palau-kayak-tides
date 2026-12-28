// Region registry (Palau / Tasmania): time zone, weather grid, map presets
window.PaddleRegion = (() => {
  'use strict';
  const grid = (a, b, n) => Array.from({ length: n }, (_, i) => +(a + (b - a) * i / (n - 1)).toFixed(2));
  const pts = (s) => s.split(' ').map((p) => { const [lat, lon] = p.split(',').map(Number); return { lat, lon }; });
  const LIST = {
    palau: {
      id: 'palau', name: 'Palau', tz: 'Pacific/Palau', abbr: 'PWT', datum: 'MLLW',
      wxKey: 'palau_weather_pack_v1',
      lats: [6.95, 7.11, 7.27, 7.43], lons: [134.10, 134.28, 134.46, 134.64],
      marine: pts('6.90,134.05 6.90,134.36 6.90,134.68 7.18,134.05 7.18,134.68 7.46,134.05 7.46,134.36 7.46,134.68'),
      bbox: [133.8, 6.7, 134.9, 8.45], anchor: { lon: 134.35, lat: 7.18, label: 'Rock Islands' },
      presets: {
        full: { name: 'Whole model', lon: 134.345, lat: 7.185, spanKm: 52 },
        koror: { name: 'Koror / Malakal', lon: 134.465, lat: 7.325, spanKm: 13 },
        kb: { name: 'KB Bridge', lon: 134.504, lat: 7.362, spanKm: 6 },
        lighthouse: { name: 'Lighthouse Pass', lon: 134.462, lat: 7.285, spanKm: 9 },
        ulong: { name: 'Ulong Channel', lon: 134.250, lat: 7.282, spanKm: 8 },
        ngerumekaol: { name: 'Ngerumekaol Pass', lon: 134.258, lat: 7.270, spanKm: 7 },
        german: { name: 'German Channel', lon: 134.282, lat: 7.128, spanKm: 8 },
        denges: { name: 'Denges Pass', lon: 134.416, lat: 7.175, spanKm: 9 },
        peleliu: { name: 'Peleliu North', lon: 134.255, lat: 7.030, spanKm: 13 },
      },
    },
    tas: {
      id: 'tas', name: 'Tasmania', tz: 'Australia/Hobart', abbr: 'Hobart', datum: 'model datum',
      wxKey: 'tas_weather_pack_v1',
      lats: grid(-43.7, -39.5, 6), lons: grid(143.8, 148.5, 6),
      marine: pts('-39.9,144.0 -40.3,146.0 -40.3,147.2 -40.2,148.6 -41.0,148.7 -42.2,148.6 -43.2,148.2 -43.8,147.2 -43.8,146.0 -42.8,145.0 -41.6,144.4 -40.8,144.2'),
      bbox: [143.5, -44.0, 149.0, -39.2], anchor: { lon: 147.36, lat: -42.93, label: 'Derwent estuary' },
      presets: {
        full: { name: 'Whole model', lon: 146.6, lat: -41.6, spanKm: 480 },
        derwent: { name: 'Hobart / Derwent', lon: 147.37, lat: -42.93, spanKm: 30 },
        dentre: { name: "D'Entrecasteaux Channel", lon: 147.25, lat: -43.25, spanKm: 40 },
        tasman: { name: 'Tasman Peninsula', lon: 147.85, lat: -43.07, spanKm: 40 },
        dunalley: { name: 'Dunalley / Denison Canal', lon: 147.81, lat: -42.89, spanKm: 8 },
        maria: { name: 'Maria Island', lon: 148.05, lat: -42.63, spanKm: 40 },
        freycinet: { name: 'Freycinet', lon: 148.28, lat: -42.18, spanKm: 30 },
        tamar: { name: 'Tamar mouth', lon: 146.80, lat: -41.08, spanKm: 14 },
        sorell: { name: 'Port Sorell', lon: 146.56, lat: -41.15, spanKm: 10 },
        banks: { name: 'Banks Strait', lon: 148.10, lat: -40.70, spanKm: 40 },
        macquarie: { name: 'Hells Gates', lon: 145.22, lat: -42.22, spanKm: 10 },
      },
    },
  };
  let id = localStorage.getItem('paddle_region') === 'tas' ? 'tas' : 'palau';
  const fmts = {}, memo = new Map();
  const cur = () => LIST[id];
  // UTC offset of the active region at a given instant (handles Tasmanian daylight saving)
  function off(utcMs) {
    const k = id + Math.floor(utcMs / 900000);
    let v = memo.get(k);
    if (v !== undefined) return v;
    const f = fmts[id] || (fmts[id] = new Intl.DateTimeFormat('en-US', { timeZone: cur().tz, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric' }));
    const p = {};
    for (const x of f.formatToParts(new Date(utcMs))) p[x.type] = +x.value;
    v = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute) - Math.floor(utcMs / 60000) * 60000;
    if (memo.size > 20000) memo.clear();
    memo.set(k, v);
    return v;
  }
  const toUtc = (localMs) => localMs - off(localMs - off(localMs));
  return {
    LIST, cur, off, toUtc,
    abbr: () => cur().abbr,
    set(next) { if (LIST[next]) { id = next; localStorage.setItem('paddle_region', next); } },
    ofName: (s) => (/tas|bass|hobart|tamar|derwent/i.test(s) ? 'tas' : 'palau'),
  };
})();

// Open-Meteo 7-Day Offline Weather Pack + 150m Terrain Wind-Shadow & Barrier Reef Wave Physics
window.PalauWeather = (() => {
  'use strict';

  const KT_PER_MS = 1.94384449;
  const RG = window.PaddleRegion;
  let STORAGE_KEY = RG.cur().wxKey;

  let WX_LATS = RG.cur().lats, WX_LONS = RG.cur().lons, MARINE_PTS = RG.cur().marine;

  const WMO_TEXT = {
    0: 'Clear sky', 1: 'Mainly clear', 2: 'Partly cloudy', 3: 'Overcast',
    45: 'Fog', 48: 'Rime fog',
    51: 'Light drizzle', 53: 'Drizzle', 55: 'Heavy drizzle',
    61: 'Light rain', 63: 'Moderate rain', 65: 'Heavy rain',
    80: 'Light showers', 81: 'Rain showers', 82: 'Heavy showers',
    95: 'Thunderstorm', 96: 'T-storm + hail', 99: 'Severe T-storm',
  };

  let pack = null;
  let microEnabled = localStorage.getItem('palau_wx_micro') !== '0';
  let routeWxEnabled = localStorage.getItem('palau_wx_route') !== '0';

  // Downsampled terrain & bathymetry grid (~140-170m) derived from .ppack depthU8 + USGS 10m DEM
  let T = null; // { wx, wy, mercBounds, cellM, depthMsl: Float32Array, landMask: Uint8Array, elevM: Float32Array }
  let dem = null; // High-res ~50m Mercator elevation grid from palau_dem.bin.gz
  let atlas = null; // Precomputed 16-dir Mac 2D Navier-Stokes Wind CFD Atlas
  let activeAtlasU = null, activeAtlasV = null;
  let activeAtlasKey = '', activeAtlasMeanToRad = 0;
  let microCacheKey = '';
  let windExpGrid = null;   // Float32Array(wx * wy) [0.24..1.24]
  let shadowHGrid = null;   // Float32Array(wx * wy) meters effective upwind lee ceiling
  let fetchGrid = null;     // Float32Array(wx * wy) meters [0..35000]
  let swellTransGrid = null;// Float32Array(wx * wy) [0..1]

  // Cached active time-step coarse spatial snapshot for fast canvas heatmap rendering
  let snapUtcMs = NaN;
  let snapWx = null; // array of 16 interpolated point states
  let snapMr = null; // array of 8 interpolated marine states

  // Load persisted weather pack for the active region
  function loadStored() {
  pack = null;
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && parsed.version === 1 && Array.isArray(parsed.timesUtcMs) && parsed.timesUtcMs.length > 0) {
        pack = parsed;
      }
    }
  } catch (err) {
    console.warn('Weather cache load failed:', err);
  }
  }
  loadStored();

  function setRegion() {
    const r = RG.cur();
    STORAGE_KEY = r.wxKey; WX_LATS = r.lats; WX_LONS = r.lons; MARINE_PTS = r.marine;
    snapUtcMs = NaN; snapWx = null; snapMr = null; microCacheKey = '';
    loadStored();
  }

  function savePack(p) {
    pack = p;
    snapUtcMs = NaN;
    microCacheKey = '';
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(p));
    } catch (err) {
      console.warn('localStorage quota warning for weather pack:', err);
    }
  }

  function clearPack() {
    pack = null;
    snapUtcMs = NaN;
    microCacheKey = '';
    localStorage.removeItem(STORAGE_KEY);
  }

  function wmoDescription(code) {
    return WMO_TEXT[code] || (code >= 80 ? 'Squalls' : code >= 50 ? 'Rain' : 'Fair');
  }

  function wmoIcon(code) {
    if (code >= 95) return '⛈';
    if (code >= 80) return '🌦';
    if (code >= 61) return '🌧';
    if (code >= 51) return '💧';
    if (code === 3) return '☁️';
    if (code === 2) return '⛅';
    return '☀️';
  }

  // --- High-Res DEM Loader (USGS 10m -> ~50m Mercator Grid) ---
  function sampleElevAtMerc(mx, my) {
    if (!dem) return 0;
    const [x0, y0, x1, y1] = dem.mercBounds;
    const fx = (mx - x0) / (x1 - x0) * dem.nx - 0.5;
    const fy = (y1 - my) / (y1 - y0) * dem.ny - 0.5;
    if (fx < 0 || fx >= dem.nx - 1 || fy < 0 || fy >= dem.ny - 1) return 0;
    const ix = fx | 0, iy = fy | 0;
    const tx = fx - ix, ty = fy - iy;
    const d = dem.data, w = dem.nx;
    const r0 = iy * w + ix, r1 = r0 + w;
    const v = (1 - ty) * ((1 - tx) * d[r0] + tx * d[r0 + 1]) + ty * ((1 - tx) * d[r1] + tx * d[r1 + 1]);
    return v * dem.scaleM;
  }

  function projectDemToTerrain() {
    if (!T) return;
    const { wx, wy, mercBounds, landMask, elevM } = T;
    if (!dem) {
      // Fallback before DEM loads: moderate default island height
      for (let i = 0; i < wx * wy; i++) elevM[i] = landMask[i] ? (mercBounds[1] < 0 ? 5.0 : 35.0) : 0.0;
      return;
    }
    const [tx0, ty0, tx1, ty1] = mercBounds;
    const [dx0, dy0, dx1, dy1] = dem.mercBounds;
    const dnx = dem.nx, dny = dem.ny, dData = dem.data, sc = dem.scaleM;
    const cellW = (tx1 - tx0) / wx, cellH = (ty1 - ty0) / wy;

    for (let cy = 0; cy < wy; cy++) {
      const myTop = ty1 - cy * cellH;
      const myBot = myTop - cellH;
      const dr0 = Math.max(0, Math.floor((dy1 - myTop) / (dy1 - dy0) * dny));
      const dr1 = Math.min(dny - 1, Math.ceil((dy1 - myBot) / (dy1 - dy0) * dny));
      for (let cx = 0; cx < wx; cx++) {
        const mxL = tx0 + cx * cellW;
        const mxR = mxL + cellW;
        const dc0 = Math.max(0, Math.floor((mxL - dx0) / (dx1 - dx0) * dnx));
        const dc1 = Math.min(dnx - 1, Math.ceil((mxR - dx0) / (dx1 - dx0) * dnx));
        let peak = 0;
        if (dr0 <= dr1 && dc0 <= dc1) {
          for (let r = dr0; r <= dr1; r++) {
            const off = r * dnx;
            for (let c = dc0; c <= dc1; c++) {
              const v = dData[off + c];
              if (v > peak) peak = v;
            }
          }
        }
        const idx = cy * wx + cx;
        const hM = peak * sc;
        if (hM >= 1.2) {
          landMask[idx] = 1;
          elevM[idx] = hM;
        } else if (landMask[idx]) {
          elevM[idx] = Math.max(hM, 5.0); // low mangrove/sand cay fallback
        } else {
          elevM[idx] = 0.0;
        }
      }
    }
    microCacheKey = '';
  }


  // --- Precomputed Mac 2D Navier-Stokes Wind CFD Atlas ---
  function releasePalauData() {
    dem = null; atlas = null; activeAtlasU = null; activeAtlasV = null; activeAtlasKey = ''; microCacheKey = '';
  }

  function loadWindAtlasBuffer(rawBuf) {
    const dv = new DataView(rawBuf);
    const hdrLen = dv.getUint32(0, true);
    const hdr = JSON.parse(new TextDecoder().decode(new Uint8Array(rawBuf, 4, hdrLen)));
    const planeLen = hdr.nx * hdr.ny;
    const totalBytes = hdr.nDir * 2 * planeLen;
    const data = new Int8Array(rawBuf, 4 + hdrLen, totalBytes);
    atlas = {
      nx: hdr.nx, ny: hdr.ny, nDir: hdr.nDir,
      invScale: 1.0 / (hdr.scale || 80.0),
      mercBounds: hdr.mercBounds,
      planeLen,
      data,
    };
    activeAtlasU = new Float32Array(planeLen);
    activeAtlasV = new Float32Array(planeLen);
    activeAtlasKey = '';
  }

  function prepareAtlasForDir(windFromDeg) {
    if (!atlas) return;
    const normDeg = ((windFromDeg % 360) + 360) % 360;
    const qDeg = Math.round(normDeg / 2) * 2;
    const key = String(qDeg);
    if (key === activeAtlasKey) return;

    const { nDir, planeLen, data, invScale } = atlas;
    const stepDeg = 360.0 / nDir;
    const fDir = (normDeg / stepDeg) % nDir;
    const d0 = Math.floor(fDir) % nDir;
    const d1 = (d0 + 1) % nDir;
    const t = fDir - Math.floor(fDir);
    const w0 = 1.0 - t, w1 = t;

    // Preserve exact 1.000 free-stream speed halfway between bracketing compass directions
    const r0 = ((d0 * stepDeg + 180) % 360) * Math.PI / 180;
    const r1 = ((d1 * stepDeg + 180) % 360) * Math.PI / 180;
    const refU = w0 * Math.sin(r0) + w1 * Math.sin(r1);
    const refV = w0 * Math.cos(r0) + w1 * Math.cos(r1);
    const normFix = 1.0 / Math.max(0.95, Math.hypot(refU, refV));
    const s0 = w0 * invScale * normFix;
    const s1 = w1 * invScale * normFix;

    const offU0 = (d0 * 2) * planeLen;
    const offV0 = (d0 * 2 + 1) * planeLen;
    const offU1 = (d1 * 2) * planeLen;
    const offV1 = (d1 * 2 + 1) * planeLen;

    for (let i = 0; i < planeLen; i++) {
      activeAtlasU[i] = data[offU0 + i] * s0 + data[offU1 + i] * s1;
      activeAtlasV[i] = data[offV0 + i] * s0 + data[offV1 + i] * s1;
    }
    activeAtlasMeanToRad = ((normDeg + 180) % 360) * Math.PI / 180;
    activeAtlasKey = key;
  }

  function sampleAtlasBilinear(mx, my) {
    if (!atlas || !activeAtlasKey) return null;
    const [x0, y0, x1, y1] = atlas.mercBounds;
    const fx = (mx - x0) / (x1 - x0) * atlas.nx - 0.5;
    const fy = (y1 - my) / (y1 - y0) * atlas.ny - 0.5;
    if (fx < 0 || fx >= atlas.nx - 1 || fy < 0 || fy >= atlas.ny - 1) return null;
    const ix = fx | 0, iy = fy | 0;
    const tx = fx - ix, ty = fy - iy;
    const w = atlas.nx;
    const i00 = iy * w + ix, i10 = i00 + 1, i01 = i00 + w, i11 = i01 + 1;
    const w00 = (1 - tx) * (1 - ty), w10 = tx * (1 - ty), w01 = (1 - tx) * ty, w11 = tx * ty;
    return [
      activeAtlasU[i00] * w00 + activeAtlasU[i10] * w10 + activeAtlasU[i01] * w01 + activeAtlasU[i11] * w11,
      activeAtlasV[i00] * w00 + activeAtlasV[i10] * w10 + activeAtlasV[i01] * w01 + activeAtlasV[i11] * w11,
    ];
  }

  function smoothGridInPlace(grid, wx, wy, passes = 2) {
    const tmp = new Float32Array(wx * wy);
    for (let p = 0; p < passes; p++) {
      for (let r = 0; r < wy; r++) {
        const ro = r * wx;
        const rU = r > 0 ? (r - 1) * wx : ro;
        const rD = r < wy - 1 ? (r + 1) * wx : ro;
        for (let c = 0; c < wx; c++) {
          const cL = c > 0 ? c - 1 : c;
          const cR = c < wx - 1 ? c + 1 : c;
          tmp[ro + c] = (
            grid[ro + c] * 4 +
            grid[ro + cL] * 2 + grid[ro + cR] * 2 +
            grid[rU + c] * 2 + grid[rD + c] * 2 +
            grid[rU + cL] + grid[rU + cR] + grid[rD + cL] + grid[rD + cR]
          ) * 0.0625;
        }
      }
      grid.set(tmp);
    }
  }

  function loadElevationBuffer(rawBuf) {
    const dv = new DataView(rawBuf);
    const hdrLen = dv.getUint32(0, true);
    const hdr = JSON.parse(new TextDecoder().decode(new Uint8Array(rawBuf, 4, hdrLen)));
    const data = new Uint8Array(rawBuf, 4 + hdrLen, hdr.nx * hdr.ny);
    dem = { nx: hdr.nx, ny: hdr.ny, mercBounds: hdr.mercBounds, scaleM: hdr.scaleM || 1.0, data };

    if (!T) {
      // Allow DEM wind shadows even before .ppack is loaded
      const step = Math.max(1, Math.ceil(Math.max(hdr.nx, hdr.ny) / 340));
      const wx = Math.ceil(hdr.nx / step), wy = Math.ceil(hdr.ny / step);
      const [x0, y0, x1, y1] = hdr.mercBounds;
      const cellM = ((x1 - x0) / wx + (y1 - y0) / wy) * 0.5;
      T = {
        wx, wy, mercBounds: hdr.mercBounds, cellM,
        depthMsl: new Float32Array(wx * wy).fill(25.0),
        landMask: new Uint8Array(wx * wy),
        elevM: new Float32Array(wx * wy),
      };
      windExpGrid = new Float32Array(wx * wy);
      shadowHGrid = new Float32Array(wx * wy);
      fetchGrid = new Float32Array(wx * wy);
      swellTransGrid = new Float32Array(wx * wy).fill(1.0);
    }
    projectDemToTerrain();
  }

  // --- Terrain Initialization from .ppack 50m Bathymetry ---
  function initTerrainFromCore(H, depthU8) {
    if (!H || !depthU8) return;
    const step = Math.max(1, Math.ceil(Math.max(H.nx, H.ny) / 340));
    const wx = Math.ceil(H.nx / step);
    const wy = Math.ceil(H.ny / step);
    const [x0, y0, x1, y1] = H.mercBounds;
    const cellM = ((x1 - x0) / wx + (y1 - y0) / wy) * 0.5;

    const depthMsl = new Float32Array(wx * wy);
    const landMask = new Uint8Array(wx * wy);
    const elevM = new Float32Array(wx * wy);

    for (let cy = 0; cy < wy; cy++) {
      const r0 = cy * step, r1 = Math.min(H.ny, r0 + step);
      for (let cx = 0; cx < wx; cx++) {
        const c0 = cx * step, c1 = Math.min(H.nx, c0 + step);
        let landCnt = 0, waterCnt = 0, minD = 999, sumD = 0;
        for (let r = r0; r < r1; r++) {
          const rowOff = r * H.nx;
          for (let c = c0; c < c1; c++) {
            const d8 = depthU8[rowOff + c];
            if (d8 === 0) {
              landCnt++;
            } else {
              const s = (d8 - 1) / 254.0;
              const dm = s * s * 50.0;
              waterCnt++;
              sumD += dm;
              if (dm < minD) minD = dm;
            }
          }
        }
        const total = landCnt + waterCnt;
        const idx = cy * wx + cx;
        if (waterCnt === 0 || landCnt >= total * 0.52) {
          landMask[idx] = 1;
          depthMsl[idx] = 0;
        } else {
          landMask[idx] = 0;
          const meanD = sumD / waterCnt;
          depthMsl[idx] = Math.min(meanD, minD * 1.35 + 0.15);
        }
      }
    }

    T = { wx, wy, mercBounds: H.mercBounds, cellM, depthMsl, landMask, elevM };
    windExpGrid = new Float32Array(wx * wy);
    shadowHGrid = new Float32Array(wx * wy);
    fetchGrid = new Float32Array(wx * wy);
    swellTransGrid = new Float32Array(wx * wy);
    projectDemToTerrain();
    microCacheKey = '';
  }

  // --- Height-Scaled Causal Upwind Sweep for Topographic Wind Shadow & Fetch ---
  function runWindAndFetchSweep(windFromDeg, tideEtaM) {
    const { wx, wy, cellM, depthMsl, landMask, elevM } = T;
    const toRad = ((windFromDeg + 180) % 360) * Math.PI / 180;
    const gc = Math.sin(toRad);   // +East (+col)
    const gr = -Math.cos(toRad);  // +South (+row)

    const absC = Math.abs(gc), absR = Math.abs(gr);
    const colMajor = absC >= absR;
    const norm = Math.max(1e-6, colMajor ? absC : absR);
    const ux = gc / norm, uy = gr / norm;
    const ds = cellM * Math.hypot(ux, uy);
    // Physical lee wake slope (~13x obstacle height downwind recovery distance)
    const wakeDropM = ds / 13.0;

    const sx = ux >= 0 ? 1 : -1;
    const sy = uy >= 0 ? 1 : -1;
    const fracR = Math.abs(uy), fracC = Math.abs(ux);

    const stepCell = (idx, upH, upF) => {
      const decH = Math.max(0, upH - wakeDropM);
      if (landMask[idx]) {
        // Ground height + rainforest canopy (~12m on hills, ~4m on low cays)
        const hG = elevM[idx];
        const hObs = hG + (hG > 3.0 ? 12.0 : 4.0);
        const effH = Math.max(decH, hObs);
        shadowHGrid[idx] = effH;
        fetchGrid[idx] = 0;
        // Exposed hilltop/windward crest vs sheltered leeward valley
        const shelterAbove = Math.max(0, decH - hObs);
        if (shelterAbove < 4.0) {
          windExpGrid[idx] = Math.min(1.12, 0.72 + Math.min(0.40, hG / 260.0));
        } else {
          const sh = shelterAbove / (shelterAbove + 28.0);
          windExpGrid[idx] = Math.max(0.24, 0.74 - 0.50 * sh);
        }
        return;
      }

      shadowHGrid[idx] = decH;
      // Height-scaled shelter: 5m spit ~0.82 (short), 120m karst wall ~0.36 (~1.6km lee)
      const shelter = decH > 0.1 ? (decH / (decH + 26.0)) : 0.0;
      const exp = 1.0 - 0.76 * shelter;
      windExpGrid[idx] = exp;

      const h = depthMsl[idx] + tideEtaM;
      let f = Math.min(35000.0, upF + ds * Math.max(0.25, exp));
      if (h < 0.9) f *= 0.28;
      else if (h < 1.8) f *= 0.72;
      fetchGrid[idx] = f;
    };

    if (colMajor) {
      const cStart = sx > 0 ? 0 : wx - 1;
      const cEnd = sx > 0 ? wx : -1;
      for (let c = cStart; c !== cEnd; c += sx) {
        const pc = c - sx;
        for (let r = 0; r < wy; r++) {
          const idx = r * wx + c;
          let upH = 0.0, upF = 24000.0;
          if (pc >= 0 && pc < wx) {
            const r1 = r - sy;
            const i0 = r * wx + pc;
            if (r1 >= 0 && r1 < wy) {
              const i1 = r1 * wx + pc;
              upH = shadowHGrid[i0] * (1 - fracR) + shadowHGrid[i1] * fracR;
              upF = fetchGrid[i0] * (1 - fracR) + fetchGrid[i1] * fracR;
            } else {
              upH = shadowHGrid[i0]; upF = fetchGrid[i0];
            }
          }
          stepCell(idx, upH, upF);
        }
      }
    } else {
      const rStart = sy > 0 ? 0 : wy - 1;
      const rEnd = sy > 0 ? wy : -1;
      for (let r = rStart; r !== rEnd; r += sy) {
        const pr = r - sy;
        for (let c = 0; c < wx; c++) {
          const idx = r * wx + c;
          let upH = 0.0, upF = 24000.0;
          if (pr >= 0 && pr < wy) {
            const c1 = c - sx;
            const i0 = pr * wx + c;
            if (c1 >= 0 && c1 < wx) {
              const i1 = pr * wx + c1;
              upH = shadowHGrid[i0] * (1 - fracC) + shadowHGrid[i1] * fracC;
              upF = fetchGrid[i0] * (1 - fracC) + fetchGrid[i1] * fracC;
            } else {
              upH = shadowHGrid[i0]; upF = fetchGrid[i0];
            }
          }
          stepCell(idx, upH, upF);
        }
      }
    }

    // Cliff-height-weighted Venturi acceleration in narrow wind-aligned channels
    const perpC = Math.round(-gr * 2.2);
    const perpR = Math.round(gc * 2.2);
    if (perpC !== 0 || perpR !== 0) {
      for (let r = 2; r < wy - 2; r++) {
        for (let c = 2; c < wx - 2; c++) {
          const idx = r * wx + c;
          if (landMask[idx] || windExpGrid[idx] < 0.68) continue;
          const cA = c + perpC, rA = r + perpR;
          const cB = c - perpC, rB = r - perpR;
          if (cA >= 0 && cA < wx && rA >= 0 && rA < wy && cB >= 0 && cB < wx && rB >= 0 && rB < wy) {
            const iA = rA * wx + cA, iB = rB * wx + cB;
            if (landMask[iA] && landMask[iB]) {
              const flankH = Math.min(elevM[iA], elevM[iB]);
              const boost = 1.0 + Math.min(0.22, 0.04 + (flankH / 120.0) * 0.18);
              windExpGrid[idx] = Math.min(1.24, windExpGrid[idx] * boost);
            }
          }
        }
      }
    }
  }
  function runSwellReefSweep(swellFromDeg, tideEtaM) {
    const { wx, wy, cellM, depthMsl, landMask } = T;
    const toRad = ((swellFromDeg + 180) % 360) * Math.PI / 180;
    const gc = Math.sin(toRad);
    const gr = -Math.cos(toRad);

    const absC = Math.abs(gc), absR = Math.abs(gr);
    const colMajor = absC >= absR;
    const norm = Math.max(1e-6, colMajor ? absC : absR);
    const ux = gc / norm, uy = gr / norm;
    const ds = cellM * Math.hypot(ux, uy);
    const stepNorm = ds / 150.0; // normalize reef attenuation to 150m reference width

    const sx = ux >= 0 ? 1 : -1;
    const sy = uy >= 0 ? 1 : -1;
    const fracR = Math.abs(uy), fracC = Math.abs(ux);

    const attenForDepth = (h) => {
      if (h <= 0.35) return Math.pow(0.06, stepNorm);   // awash reef crest: ~94% energy lost
      if (h < 1.35)  return Math.pow(0.24, stepNorm);   // shallow reef flat heavy breaking
      if (h < 2.8)   return Math.pow(0.56, stepNorm);   // outer reef rim dissipation
      if (h < 5.5)   return Math.pow(0.84, stepNorm);   // reef slope shoaling friction
      return Math.pow(0.992, stepNorm);                 // deep channel / pass propagation
    };

    if (colMajor) {
      const cStart = sx > 0 ? 0 : wx - 1;
      const cEnd = sx > 0 ? wx : -1;
      for (let c = cStart; c !== cEnd; c += sx) {
        const pc = c - sx;
        for (let r = 0; r < wy; r++) {
          const idx = r * wx + c;
          if (landMask[idx]) { swellTransGrid[idx] = 0; continue; }
          let upS = 1.0;
          if (pc >= 0 && pc < wx) {
            const r1 = r - sy;
            const s0 = swellTransGrid[r * wx + pc];
            const sDirect = (r1 >= 0 && r1 < wy) ? (s0 * (1 - fracR) + swellTransGrid[r1 * wx + pc] * fracR) : s0;
            // Lateral diffraction around reef heads & pass entrances (all in finished col pc)
            const sP = r > 0 ? swellTransGrid[(r - 1) * wx + pc] : s0;
            const sN = r < wy - 1 ? swellTransGrid[(r + 1) * wx + pc] : s0;
            upS = 0.80 * sDirect + 0.10 * sP + 0.10 * sN;
          }
          const h = depthMsl[idx] + tideEtaM;
          swellTransGrid[idx] = upS * attenForDepth(h);
        }
      }
    } else {
      const rStart = sy > 0 ? 0 : wy - 1;
      const rEnd = sy > 0 ? wy : -1;
      for (let r = rStart; r !== rEnd; r += sy) {
        const pr = r - sy;
        for (let c = 0; c < wx; c++) {
          const idx = r * wx + c;
          if (landMask[idx]) { swellTransGrid[idx] = 0; continue; }
          let upS = 1.0;
          if (pr >= 0 && pr < wy) {
            const c1 = c - sx;
            const s0 = swellTransGrid[pr * wx + c];
            const sDirect = (c1 >= 0 && c1 < wx) ? (s0 * (1 - fracC) + swellTransGrid[pr * wx + c1] * fracC) : s0;
            const sP = c > 0 ? swellTransGrid[pr * wx + (c - 1)] : s0;
            const sN = c < wx - 1 ? swellTransGrid[pr * wx + (c + 1)] : s0;
            upS = 0.80 * sDirect + 0.10 * sP + 0.10 * sN;
          }
          const h = depthMsl[idx] + tideEtaM;
          swellTransGrid[idx] = upS * attenForDepth(h);
        }
      }
    }
  }

  // --- Temporal & Spatial Interpolation of Open-Meteo Pack ---
  function isUtcCovered(utcMs) {
    if (!pack || !pack.timesUtcMs || pack.timesUtcMs.length < 2) return false;
    const t0 = pack.timesUtcMs[0], t1 = pack.timesUtcMs[pack.timesUtcMs.length - 1];
    return utcMs >= t0 - 1800000 && utcMs <= t1 + 1800000;
  }

  function findHourBracket(utcMs) {
    const ts = pack.timesUtcMs;
    const n = ts.length;
    if (utcMs <= ts[0]) return [0, 0, 0];
    if (utcMs >= ts[n - 1]) return [n - 1, n - 1, 0];
    let lo = 0, hi = n - 2;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (ts[mid] <= utcMs) lo = mid + 1; else hi = mid - 1;
    }
    const i0 = Math.max(0, lo - 1);
    const i1 = Math.min(n - 1, i0 + 1);
    const f = ts[i1] > ts[i0] ? (utcMs - ts[i0]) / (ts[i1] - ts[i0]) : 0;
    return [i0, i1, Math.max(0, Math.min(1, f))];
  }

  function lerpNum(arr, i0, i1, f, fallback = 0) {
    if (!arr) return fallback;
    const a = arr[i0], b = arr[i1];
    if (a == null && b == null) return fallback;
    if (a == null) return b;
    if (b == null) return a;
    return a + (b - a) * f;
  }

  function lerpVecFromDir(magArr, dirFromArr, i0, i1, f) {
    if (!magArr || !dirFromArr) return [0, 0, 0];
    const m0 = magArr[i0], m1 = magArr[i1];
    const d0 = dirFromArr[i0], d1 = dirFromArr[i1];
    if ((m0 == null || d0 == null) && (m1 == null || d1 == null)) return null;
    const aM = (m0 != null && d0 != null) ? m0 : m1;
    const bM = (m1 != null && d1 != null) ? m1 : m0;
    const aD = (m0 != null && d0 != null) ? d0 : d1;
    const bD = (m1 != null && d1 != null) ? d1 : d0;
    const r0 = ((aD + 180) % 360) * Math.PI / 180;
    const r1 = ((bD + 180) % 360) * Math.PI / 180;
    const u = aM * Math.sin(r0) * (1 - f) + bM * Math.sin(r1) * f;
    const v = aM * Math.cos(r0) * (1 - f) + bM * Math.cos(r1) * f;
    const mag = aM * (1 - f) + bM * f;
    return [u, v, mag];
  }

  function ensureSnapshotAt(utcMs) {
    if (!pack || !isUtcCovered(utcMs)) return false;
    if (Math.abs(utcMs - snapUtcMs) < 1000 && snapWx && snapMr) return true;
    const [i0, i1, f] = findHourBracket(utcMs);

    snapWx = pack.wxPts.map((pt) => {
      const vec = lerpVecFromDir(pt.wSpd, pt.wDir, i0, i1, f) || [0, 0, 0];
      return {
        lat: pt.lat, lon: pt.lon,
        u: vec[0], v: vec[1], spd: vec[2],
        gust: lerpNum(pt.wGust, i0, i1, f, vec[2]),
        precip: lerpNum(pt.precip, i0, i1, f, 0),
        pProb: lerpNum(pt.pProb, i0, i1, f, 0),
        cloud: lerpNum(pt.cloud, i0, i1, f, 0),
        temp: lerpNum(pt.temp, i0, i1, f, 28),
        pres: lerpNum(pt.pres, i0, i1, f, 1010),
        code: pt.code ? (pt.code[f < 0.5 ? i0 : i1] ?? 0) : 0,
      };
    });

    snapMr = pack.marinePts.map((pt) => {
      const sVec = lerpVecFromDir(pt.sH, pt.sDir, i0, i1, f);
      const wVec = lerpVecFromDir(pt.wvH, pt.wvDir, i0, i1, f);
      return {
        lat: pt.lat, lon: pt.lon,
        valid: !!(sVec || wVec),
        su: sVec ? sVec[0] : (wVec ? wVec[0] : 0),
        sv: sVec ? sVec[1] : (wVec ? wVec[1] : 0),
        sH: sVec ? sVec[2] : (wVec ? wVec[2] : 0),
        sT: lerpNum(pt.sT, i0, i1, f, lerpNum(pt.wvT, i0, i1, f, 9)),
        wvH: wVec ? wVec[2] : (sVec ? sVec[2] : 0),
        wvT: lerpNum(pt.wvT, i0, i1, f, 6),
      };
    });

    snapUtcMs = utcMs;
    return true;
  }

  function prepareFieldAt(utcMs, tideEtaM = 0) {
    if (!ensureSnapshotAt(utcMs)) return false;
    if (!microEnabled) return true;
    if (!T) {
      if (atlas) {
        let wu = 0, wv = 0;
        for (const p of snapWx) { wu += p.u; wv += p.v; }
        const wTo = Math.hypot(wu, wv) > 1e-4 ? ((Math.atan2(wu, wv) * 180 / Math.PI) + 360) % 360 : 250;
        prepareAtlasForDir((wTo + 180) % 360);
      }
      return true;
    }

    // Mean domain wind & offshore swell direction for the causal sweep
    let wu = 0, wv = 0, su = 0, sv = 0, mc = 0;
    for (const p of snapWx) { wu += p.u; wv += p.v; }
    for (const m of snapMr) { if (m.valid) { su += m.su; sv += m.sv; mc++; } }

    const windToDeg = Math.hypot(wu, wv) > 1e-4 ? ((Math.atan2(wu, wv) * 180 / Math.PI) + 360) % 360 : 250;
    const windFromDeg = (windToDeg + 180) % 360;
    const swellToDeg = (mc > 0 && Math.hypot(su, sv) > 1e-4) ? ((Math.atan2(su, sv) * 180 / Math.PI) + 360) % 360 : windToDeg;
    const swellFromDeg = (swellToDeg + 180) % 360;

    const qW = Math.round(windFromDeg / 3) * 3;
    const qS = Math.round(swellFromDeg / 3) * 3;
    const qE = Math.round(tideEtaM * 4) / 4; // 0.25m tide buckets for reef-crest depth!
    const key = `${qW}|${qS}|${qE}`;
    if (atlas && microEnabled) {
      prepareAtlasForDir(windFromDeg);
    }
    if (key !== microCacheKey) {
      runWindAndFetchSweep(windFromDeg, tideEtaM);
      runSwellReefSweep(swellFromDeg, tideEtaM);
      smoothGridInPlace(windExpGrid, T.wx, T.wy, 2);
      smoothGridInPlace(fetchGrid, T.wx, T.wy, 2);
      smoothGridInPlace(swellTransGrid, T.wx, T.wy, 2);
      microCacheKey = key;
    }
    return true;
  }

  function mercToLonLat(mx, my) {
    const R = 6378137.0, MAX = Math.PI * R;
    return [mx * 180.0 / MAX, (Math.atan(Math.exp(my / R)) * 360.0 / Math.PI) - 90.0];
  }

  function sampleBilinearWx(lon, lat) {
    const nLat = WX_LATS.length, nLon = WX_LONS.length;
    const fy = Math.max(0, Math.min(nLat - 1.0001, (lat - WX_LATS[0]) / (WX_LATS[nLat - 1] - WX_LATS[0]) * (nLat - 1)));
    const fx = Math.max(0, Math.min(nLon - 1.0001, (lon - WX_LONS[0]) / (WX_LONS[nLon - 1] - WX_LONS[0]) * (nLon - 1)));
    const iy = fy | 0, ix = fx | 0;
    const ty = fy - iy, tx = fx - ix;
    const p00 = snapWx[iy * nLon + ix];
    const p10 = snapWx[iy * nLon + ix + 1];
    const p01 = snapWx[(iy + 1) * nLon + ix];
    const p11 = snapWx[(iy + 1) * nLon + ix + 1];
    const w00 = (1 - tx) * (1 - ty), w10 = tx * (1 - ty), w01 = (1 - tx) * ty, w11 = tx * ty;

    const u = p00.u * w00 + p10.u * w10 + p01.u * w01 + p11.u * w11;
    const v = p00.v * w00 + p10.v * w10 + p01.v * w01 + p11.v * w11;
    const spd = Math.hypot(u, v);
    const gust = p00.gust * w00 + p10.gust * w10 + p01.gust * w01 + p11.gust * w11;
    const precip = p00.precip * w00 + p10.precip * w10 + p01.precip * w01 + p11.precip * w11;
    const pProb = p00.pProb * w00 + p10.pProb * w10 + p01.pProb * w01 + p11.pProb * w11;
    const cloud = p00.cloud * w00 + p10.cloud * w10 + p01.cloud * w01 + p11.cloud * w11;
    const temp = p00.temp * w00 + p10.temp * w10 + p01.temp * w01 + p11.temp * w11;
    const pres = p00.pres * w00 + p10.pres * w10 + p01.pres * w01 + p11.pres * w11;
    const near = tx < 0.5 ? (ty < 0.5 ? p00 : p01) : (ty < 0.5 ? p10 : p11);
    return { u, v, spd, gust, precip, pProb, cloud, temp, pres, code: near.code };
  }

  function sampleMarineIDW(lon, lat) {
    let wSum = 0, su = 0, sv = 0, sH = 0, sT = 0, wvH = 0;
    for (const m of snapMr) {
      if (!m.valid) continue;
      const d2 = (lon - m.lon) ** 2 + (lat - m.lat) ** 2 + 0.002;
      const w = 1.0 / d2;
      wSum += w;
      su += m.su * w; sv += m.sv * w; sH += m.sH * w; sT += m.sT * w; wvH += m.wvH * w;
    }
    if (wSum <= 0) return { su: 0, sv: 0, sH: 0, sT: 8, wvH: 0 };
    return { su: su / wSum, sv: sv / wSum, sH: sH / wSum, sT: sT / wSum, wvH: wvH / wSum };
  }

  function sampleMicroCell(mx, my) {
    if (!T || !microEnabled || !microCacheKey) return null;
    const [x0, y0, x1, y1] = T.mercBounds;
    const fx = (mx - x0) / (x1 - x0) * T.wx - 0.5;
    const fy = (y1 - my) / (y1 - y0) * T.wy - 0.5;
    if (fx < -0.5 || fx > T.wx - 0.5 || fy < -0.5 || fy > T.wy - 0.5) return null;
    const cfx = Math.max(0, Math.min(T.wx - 1.0001, fx));
    const cfy = Math.max(0, Math.min(T.wy - 1.0001, fy));
    const ix = cfx | 0, iy = cfy | 0;
    const tx = cfx - ix, ty = cfy - iy;
    const w = T.wx;
    const i00 = iy * w + ix, i10 = i00 + 1, i01 = i00 + w, i11 = i01 + 1;
    const w00 = (1 - tx) * (1 - ty), w10 = tx * (1 - ty), w01 = (1 - tx) * ty, w11 = tx * ty;
    const nearCol = Math.max(0, Math.min(T.wx - 1, Math.round(fx)));
    const nearRow = Math.max(0, Math.min(T.wy - 1, Math.round(fy)));
    const nearIdx = nearRow * w + nearCol;
    const b = dem && dem.mercBounds;
    const onDem = !!b && mx >= b[0] && mx <= b[2] && my >= b[1] && my <= b[3];
    const elevHere = onDem ? sampleElevAtMerc(mx, my) : 0;
    return {
      land: onDem ? (elevHere >= 1.0) : (T.landMask[nearIdx] === 1),
      depthMsl: T.depthMsl[i00] * w00 + T.depthMsl[i10] * w10 + T.depthMsl[i01] * w01 + T.depthMsl[i11] * w11,
      windExp: windExpGrid[i00] * w00 + windExpGrid[i10] * w10 + windExpGrid[i01] * w01 + windExpGrid[i11] * w11,
      fetchM: fetchGrid[i00] * w00 + fetchGrid[i10] * w10 + fetchGrid[i01] * w01 + fetchGrid[i11] * w11,
      swellTrans: swellTransGrid[i00] * w00 + swellTransGrid[i10] * w10 + swellTransGrid[i01] * w01 + swellTransGrid[i11] * w11,
    };
  }

  // Primary localized weather & reef-wave sampler at any Mercator coordinate
  function sampleAtMerc(mx, my, utcMs, tideEtaM = 0, curU = 0, curV = 0) {
    if (!prepareFieldAt(utcMs, tideEtaM)) return null;
    const [lon, lat] = mercToLonLat(mx, my);
    const wx = sampleBilinearWx(lon, lat);
    const mr = sampleMarineIDW(lon, lat);
    const mc = sampleMicroCell(mx, my);

    let windExp = mc ? mc.windExp : 1.0;
    let windU = wx.u * windExp;
    let windV = wx.v * windExp;
    let windMs = wx.spd * windExp;

    if (microEnabled && atlas && activeAtlasKey) {
      const av = sampleAtlasBilinear(mx, my);
      if (av) {
        const localToRad = wx.spd > 1e-4 ? Math.atan2(wx.u, wx.v) : activeAtlasMeanToRad;
        const dAng = localToRad - activeAtlasMeanToRad;
        const ca = Math.cos(dAng), sa = Math.sin(dAng);
        const uRot = av[0] * ca + av[1] * sa;
        const vRot = -av[0] * sa + av[1] * ca;
        windU = uRot * wx.spd;
        windV = vRot * wx.spd;
        windExp = Math.hypot(uRot, vRot);
        windMs = wx.spd * windExp;
      }
    }
    const gustMs = Math.max(windMs, wx.gust * (0.45 + 0.55 * Math.min(1.25, windExp)));

    const windToDeg = windMs > 0.05 ? (((Math.atan2(windU, windV) * 180 / Math.PI) + 360) % 360) : 0;
    const windFromDeg = (windToDeg + 180) % 360;

    // Ocean swell attenuated by barrier reefs & islands
    const swellTrans = mc ? mc.swellTrans : 1.0;
    const swellH = mr.sH * swellTrans;
    const swellToDeg = Math.hypot(mr.su, mr.sv) > 1e-4 ? (((Math.atan2(mr.su, mr.sv) * 180 / Math.PI) + 360) % 360) : windToDeg;
    const swellFromDeg = (swellToDeg + 180) % 360;

    // Fetch-limited local lagoon wind-chop (SMB / JONSWAP shallow-water approximation)
    const fetchM = mc ? mc.fetchM : 22000;
    const depthLocal = mc ? Math.max(0.25, mc.depthMsl + tideEtaM) : 25.0;
    let chopH = 0, chopT = 2.5;
    if (!mc || !mc.land) {
      if (mc && microEnabled) {
        const g = 9.81;
        const uEff = Math.max(0, windMs);
        const hFetch = 0.0016 * Math.sqrt(Math.max(0, fetchM) / g) * uEff;
        const hFullyDev = 0.243 * (uEff * uEff) / g;
        const hShallowCap = 0.52 * depthLocal;
        chopH = Math.min(hFetch, hFullyDev, hShallowCap);
        chopT = Math.max(1.6, Math.min(6.2, 0.286 * Math.cbrt((Math.max(100, fetchM) * Math.max(1, uEff)) / g)));
      } else {
        chopH = Math.max(0, mr.wvH - mr.sH * 0.6);
        chopT = mr.wvT || 4.5;
      }
    }

    let waveH = (!mc || !mc.land) ? Math.hypot(swellH, chopH) : 0;
    if (mc && !mc.land) waveH = Math.min(waveH, 0.60 * depthLocal);

    // Dominant wave propagation vector (energy-weighted swell + local wind chop)
    const eS = swellH * swellH, eC = chopH * chopH;
    const sRad = swellToDeg * Math.PI / 180, wRad = windToDeg * Math.PI / 180;
    const wvU = eS * Math.sin(sRad) + eC * Math.sin(wRad);
    const wvV = eS * Math.cos(sRad) + eC * Math.cos(wRad);
    const waveDirToDeg = Math.hypot(wvU, wvV) > 1e-5 ? (((Math.atan2(wvU, wvV) * 180 / Math.PI) + 360) % 360) : windToDeg;

    // Wind-vs-Tide / Wave-vs-Tide steepening (pass rip / standing chop)
    let ripRisk = 'none', ripFactor = 1.0;
    const curSpd = Math.hypot(curU, curV);
    if (curSpd > 0.22 && waveH > 0.22 && (!mc || !mc.land)) {
      const wr = waveDirToDeg * Math.PI / 180;
      const oppMs = -(curU * Math.sin(wr) + curV * Math.cos(wr)); // >0 when current opposes waves
      if (oppMs > 0.25) {
        ripFactor = 1.0 + Math.min(0.60, oppMs * 0.36);
        waveH = Math.min(waveH * ripFactor, 0.65 * depthLocal);
        if (oppMs >= 0.70 && waveH >= 0.65) ripRisk = 'standing';
        else if (oppMs >= 0.45 && waveH >= 0.42) ripRisk = 'steep';
        else ripRisk = 'choppy';
      }
    }

    return {
      valid: true,
      microActive: !!(mc && microEnabled),
      land: !!(mc && mc.land),
      elevM: sampleElevAtMerc(mx, my),
      demActive: !!dem,
      windU, windV,
      windMs, windKt: windMs * KT_PER_MS,
      gustKt: gustMs * KT_PER_MS,
      rawWindKt: wx.spd * KT_PER_MS,
      windFromDeg, windToDeg, windExp,
      swellH, rawSwellH: mr.sH, swellFromDeg, swellToDeg, swellT: mr.sT, swellTrans,
      chopH, chopT, fetchM,
      waveH, waveDirToDeg,
      waveU: Math.sin(waveDirToDeg * Math.PI / 180) * Math.max(0.3, waveH),
      waveV: Math.cos(waveDirToDeg * Math.PI / 180) * Math.max(0.3, waveH),
      ripRisk, ripFactor,
      precipMm: wx.precip,
      precipProb: wx.pProb,
      cloudPct: wx.cloud,
      tempC: wx.temp,
      pressureHpa: wx.pres,
      wxCode: wx.code,
      wxDesc: wmoDescription(wx.code),
      wxIcon: wmoIcon(wx.code),
    };
  }

  // --- Open-Meteo Live 7-Day Fetcher (No API Key Required) ---
  async function fetchOpenMeteo(days = 7, onStatus = () => {}, regionId) {
    const region = RG.LIST[regionId] || RG.cur();
    const wxCoords = [];
    for (const lat of region.lats) for (const lon of region.lons) wxCoords.push({ lat, lon });

    const wxLatStr = wxCoords.map((p) => p.lat.toFixed(2)).join(',');
    const wxLonStr = wxCoords.map((p) => p.lon.toFixed(2)).join(',');
    const mrLatStr = region.marine.map((p) => p.lat.toFixed(2)).join(',');
    const mrLonStr = region.marine.map((p) => p.lon.toFixed(2)).join(',');

    const wxUrl =
      `https://api.open-meteo.com/v1/forecast?latitude=${wxLatStr}&longitude=${wxLonStr}` +
      `&hourly=wind_speed_10m,wind_direction_10m,wind_gusts_10m,precipitation,precipitation_probability,weather_code,cloud_cover,temperature_2m,surface_pressure` +
      `&wind_speed_unit=ms&timeformat=unixtime&timezone=UTC&forecast_days=${days}`;

    const mrUrl =
      `https://marine-api.open-meteo.com/v1/marine?latitude=${mrLatStr}&longitude=${mrLonStr}` +
      `&hourly=wave_height,wave_direction,wave_period,swell_wave_height,swell_wave_direction,swell_wave_period,wind_wave_height,wind_wave_direction` +
      `&timeformat=unixtime&timezone=UTC&forecast_days=${days}`;

    onStatus('Downloading 7-day wind, rain & ocean swell from Open-Meteo…');
    const [wxResp, mrResp] = await Promise.all([fetch(wxUrl), fetch(mrUrl)]);
    if (!wxResp.ok) throw new Error(`Weather API HTTP ${wxResp.status}`);
    if (!mrResp.ok) throw new Error(`Marine API HTTP ${mrResp.status}`);

    const [wxJson, mrJson] = await Promise.all([wxResp.json(), mrResp.json()]);
    if (wxJson.error) throw new Error(wxJson.reason || 'Weather API error');
    if (mrJson.error) throw new Error(mrJson.reason || 'Marine API error');

    const wxArr = Array.isArray(wxJson) ? wxJson : [wxJson];
    const mrArr = Array.isArray(mrJson) ? mrJson : [mrJson];
    if (wxArr.length !== wxCoords.length) throw new Error('Unexpected weather grid response size');

    const timesUtcMs = wxArr[0].hourly.time.map((t) => t * 1000);
    const round1 = (a) => (a || []).map((v) => (v == null ? null : Math.round(v * 10) / 10));
    const round2 = (a) => (a || []).map((v) => (v == null ? null : Math.round(v * 100) / 100));
    const round0 = (a) => (a || []).map((v) => (v == null ? null : Math.round(v)));

    const wxPts = wxArr.map((loc, idx) => ({
      lat: wxCoords[idx].lat,
      lon: wxCoords[idx].lon,
      wSpd: round2(loc.hourly.wind_speed_10m),
      wDir: round0(loc.hourly.wind_direction_10m),
      wGust: round2(loc.hourly.wind_gusts_10m),
      precip: round2(loc.hourly.precipitation),
      pProb: round0(loc.hourly.precipitation_probability),
      code: round0(loc.hourly.weather_code),
      cloud: round0(loc.hourly.cloud_cover),
      temp: round1(loc.hourly.temperature_2m),
      pres: round1(loc.hourly.surface_pressure),
    }));

    const marinePts = mrArr.map((loc, idx) => ({
      lat: region.marine[idx].lat,
      lon: region.marine[idx].lon,
      wvH: round2(loc.hourly.wave_height),
      wvDir: round0(loc.hourly.wave_direction),
      wvT: round1(loc.hourly.wave_period),
      sH: round2(loc.hourly.swell_wave_height),
      sDir: round0(loc.hourly.swell_wave_direction),
      sT: round1(loc.hourly.swell_wave_period),
    }));

    const built = {
      version: 1,
      source: 'Open-Meteo (Live Forecast + Marine)',
      fetchedAtUtcMs: Date.now(),
      timesUtcMs,
      wxPts,
      marinePts,
    };
    if (region.id === RG.cur().id) savePack(built);
    else localStorage.setItem(region.wxKey, JSON.stringify(built));
    return built;
  }

  // --- Synthetic Trade-Wind + Squall Test Pack (works offline on any selected date!) ---
  function loadDemoTradeWind(anchorUtcMs) {
    const startUtc = Math.floor(anchorUtcMs / 3600000) * 3600000 - 12 * 3600000;
    const hours = 72;
    const timesUtcMs = [];
    for (let h = 0; h < hours; h++) timesUtcMs.push(startUtc + h * 3600000);

    const wxPts = [];
    for (const lat of WX_LATS) {
      for (const lon of WX_LONS) {
        const wSpd = [], wDir = [], wGust = [], precip = [], pProb = [], code = [], cloud = [], temp = [], pres = [];
        for (let h = 0; h < hours; h++) {
          const tHr = h;
          // Realistic Palau NE trade wind (14-20 kt) rotating ENE->E with diurnal peak & a passing afternoon squall
          const baseMs = 7.8 + 1.8 * Math.sin((tHr - 6) * Math.PI / 12) + (lat - 7.18) * 1.4;
          const dir = Math.round(62 + 18 * Math.sin(tHr * Math.PI / 36) + (lon - 134.35) * 15);
          const squall = Math.exp(-(((tHr - 18) - (134.64 - lon) * 4) ** 2) / 6.0);
          const pr = squall > 0.25 ? Math.round(squall * 9.5 * 10) / 10 : 0;
          wSpd.push(Math.round((baseMs + squall * 3.2) * 100) / 100);
          wDir.push((dir + 360) % 360);
          wGust.push(Math.round((baseMs * 1.32 + squall * 5.2) * 100) / 100);
          precip.push(pr);
          pProb.push(Math.min(95, Math.round(15 + squall * 80)));
          code.push(pr > 4 ? 81 : pr > 0.4 ? 61 : (squall > 0.15 ? 3 : 2));
          cloud.push(Math.min(100, Math.round(35 + squall * 65)));
          temp.push(Math.round((28.5 + 1.8 * Math.sin((tHr - 8) * Math.PI / 12) - squall * 1.5) * 10) / 10);
          pres.push(Math.round((1011.2 - squall * 1.4) * 10) / 10);
        }
        wxPts.push({ lat, lon, wSpd, wDir, wGust, precip, pProb, code, cloud, temp, pres });
      }
    }

    const marinePts = MARINE_PTS.map((p) => {
      const wvH = [], wvDir = [], wvT = [], sH = [], sDir = [], sT = [];
      for (let h = 0; h < hours; h++) {
        const sh = Math.round((1.75 + 0.35 * Math.sin(h * Math.PI / 28) + (p.lon > 134.4 ? 0.25 : -0.15)) * 100) / 100;
        sH.push(sh);
        sDir.push(78); // ENE/E Pacific trade swell
        sT.push(10.5);
        wvH.push(Math.round((sh + 0.35) * 100) / 100);
        wvDir.push(72);
        wvT.push(8.5);
      }
      return { lat: p.lat, lon: p.lon, wvH, wvDir, wvT, sH, sDir, sT };
    });

    const built = {
      version: 1,
      source: 'Sample Palau Trade-Wind Scenario (Offline Test)',
      fetchedAtUtcMs: Date.now(),
      timesUtcMs,
      wxPts,
      marinePts,
    };
    savePack(built);
    return built;
  }

  function importPackText(text) {
    const parsed = JSON.parse(text);
    if (!parsed || parsed.version !== 1 || !Array.isArray(parsed.timesUtcMs) || !Array.isArray(parsed.wxPts)) {
      throw new Error('Invalid .pwx offline weather pack');
    }
    savePack(parsed);
    return parsed;
  }

  function exportPackText() {
    if (!pack) return null;
    return JSON.stringify(pack);
  }

  function getPackMeta() {
    if (!pack) return null;
    return {
      source: pack.source || 'Open-Meteo',
      fetchedAtUtcMs: pack.fetchedAtUtcMs || Date.now(),
      startUtcMs: pack.timesUtcMs[0],
      endUtcMs: pack.timesUtcMs[pack.timesUtcMs.length - 1],
      hours: pack.timesUtcMs.length,
    };
  }

  function getDailySummaries() {
    if (!pack) return [];
    const byDay = new Map();
    const midWx = pack.wxPts[Math.floor(pack.wxPts.length * 0.4)] || pack.wxPts[0];
    const eastMr = pack.marinePts[4] || pack.marinePts[0]; // Eastern offshore swell

    for (let i = 0; i < pack.timesUtcMs.length; i++) {
      const d = new Date(pack.timesUtcMs[i] + RG.off(pack.timesUtcMs[i]));
      const key = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
      if (!byDay.has(key)) {
        byDay.set(key, { dateStr: key, maxWindKt: 0, maxGustKt: 0, windDirSumU: 0, windDirSumV: 0, maxSwellM: 0, rainMm: 0, worstCode: 0 });
      }
      const rec = byDay.get(key);
      const ws = (midWx.wSpd[i] || 0) * KT_PER_MS;
      const wg = (midWx.wGust[i] || 0) * KT_PER_MS;
      const wd = midWx.wDir[i] || 0;
      if (ws > rec.maxWindKt) rec.maxWindKt = ws;
      if (wg > rec.maxGustKt) rec.maxGustKt = wg;
      rec.windDirSumU += Math.sin(wd * Math.PI / 180) * ws;
      rec.windDirSumV += Math.cos(wd * Math.PI / 180) * ws;
      const sh = (eastMr.sH && eastMr.sH[i]) || (eastMr.wvH && eastMr.wvH[i]) || 0;
      if (sh > rec.maxSwellM) rec.maxSwellM = sh;
      rec.rainMm += (midWx.precip[i] || 0);
      const c = midWx.code[i] || 0;
      if (c > rec.worstCode) rec.worstCode = c;
    }

    return [...byDay.values()].map((r) => ({
      ...r,
      domFromDeg: (((Math.atan2(r.windDirSumU, r.windDirSumV) * 180 / Math.PI) + 360) % 360),
      icon: wmoIcon(r.worstCode),
    }));
  }

  // --- Windy-Style Color Scales ---
  function evalRamp(val, stops) {
    if (val <= stops[0][0]) return stops[0][1];
    const last = stops[stops.length - 1];
    if (val >= last[0]) return last[1];
    for (let i = 0; i < stops.length - 1; i++) {
      const [v0, c0] = stops[i];
      const [v1, c1] = stops[i + 1];
      if (val <= v1) {
        const f = (val - v0) / (v1 - v0);
        return [
          (c0[0] + (c1[0] - c0[0]) * f) | 0,
          (c0[1] + (c1[1] - c0[1]) * f) | 0,
          (c0[2] + (c1[2] - c0[2]) * f) | 0,
        ];
      }
    }
    return last[1];
  }

  // Windy.com-style atmospheric wind scale (knots)
  const WINDY_WIND_STOPS = [
    [0,  [98, 113, 183]],
    [4,  [57,  97, 159]],
    [8,  [68, 140, 166]],
    [12, [74, 166, 134]],
    [16, [92, 179,  86]],
    [20, [180, 188, 60]],
    [25, [216, 128, 42]],
    [30, [196,  54, 48]],
    [38, [156,  38, 106]],
    [48, [118,  46, 156]],
  ];

  // Windy-style wave height scale calibrated for kayaking (meters)
  const WINDY_WAVE_STOPS = [
    [0.0, [84, 108, 156]],
    [0.4, [54, 138, 178]],
    [0.8, [62, 168, 148]],
    [1.3, [112, 184, 92]],
    [1.8, [212, 178, 56]],
    [2.4, [214,  94, 46]],
    [3.2, [168,  42, 108]],
  ];

  // Windy-style rain intensity scale (mm/h)
  const WINDY_RAIN_STOPS = [
    [0.1,  [96, 165, 220]],
    [1.0,  [64, 132, 214]],
    [3.0,  [56, 178, 130]],
    [7.0,  [224, 192, 48]],
    [12.0, [220,  96, 40]],
    [20.0, [184,  44, 136]],
  ];

  function windColorRGBA(kt) {
    return evalRamp(Math.max(0, kt), WINDY_WIND_STOPS);
  }

  function waveColorRGBA(m) {
    return evalRamp(Math.max(0, m), WINDY_WAVE_STOPS);
  }

  function rainColorRGBA(mm) {
    return evalRamp(Math.max(0, mm), WINDY_RAIN_STOPS);
  }

  return {
    setRegion,
    fetchedAt: (id) => {
      if (id === RG.cur().id) return pack ? pack.fetchedAtUtcMs : 0;
      try { return JSON.parse(localStorage.getItem(RG.LIST[id].wxKey)).fetchedAtUtcMs || 0; } catch (_) { return 0; }
    },
    rainAt: (mx, my, utcMs) => {
      if (!ensureSnapshotAt(utcMs)) return null;
      const [lon, lat] = mercToLonLat(mx, my);
      const w = sampleBilinearWx(lon, lat);
      return { mm: w.precip, prob: w.pProb };
    },
    initTerrainFromCore,
    loadElevationBuffer,
    loadWindAtlasBuffer,
    hasWindAtlas: () => !!atlas,
    sampleElevAtMerc,
    hasDem: () => !!dem,
    releasePalauData,
    fetchOpenMeteo,
    loadDemoTradeWind,
    importPackText,
    exportPackText,
    clearPack,
    hasPack: () => !!pack,
    hasTerrain: () => !!T,
    getPackMeta,
    getDailySummaries,
    isUtcCovered,
    prepareFieldAt,
    sampleAtMerc,
    wmoDescription,
    isMicroEnabled: () => microEnabled,
    setMicroEnabled: (v) => { microEnabled = !!v; localStorage.setItem('palau_wx_micro', v ? '1' : '0'); microCacheKey = ''; },
    isRouteWxEnabled: () => routeWxEnabled,
    setRouteWxEnabled: (v) => { routeWxEnabled = !!v; localStorage.setItem('palau_wx_route', v ? '1' : '0'); },
    windColorRGBA,
    waveColorRGBA,
    rainColorRGBA,
  };
})();
