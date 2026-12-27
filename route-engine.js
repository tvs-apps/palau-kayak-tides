// Dynamic time-stepping kayak route analyzer (50m Tides + Localized Wind Drag, Waves & Pass Rip)
window.PalauRouteEngine = (() => {
  'use strict';

  const KT_PER_MS = 1.94384449;
  const KMH_PER_MS = 3.6;

  function haversineM(lat1, lon1, lat2, lon2) {
    const r = Math.PI / 180;
    const p1 = lat1 * r, p2 = lat2 * r, dp = (lat2 - lat1) * r, dl = (lon2 - lon1) * r;
    const a = Math.sin(dp / 2) ** 2 + Math.cos(p1) * Math.cos(p2) * Math.sin(dl / 2) ** 2;
    return 6371000.0 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  }

  function bearingDeg(lat1, lon1, lat2, lon2) {
    const r = Math.PI / 180;
    const p1 = lat1 * r, p2 = lat2 * r, dl = (lon2 - lon1) * r;
    const y = Math.sin(dl) * Math.cos(p2);
    const x = Math.cos(p1) * Math.sin(p2) - Math.sin(p1) * Math.cos(p2) * Math.cos(dl);
    return ((Math.atan2(y, x) * 180 / Math.PI) + 360) % 360;
  }

  function evalPointPhysics(u, v, depthM, cogDeg, paddleMs, wx) {
    const rad = cogDeg * Math.PI / 180;
    const dx = Math.sin(rad), dy = Math.cos(rad);
    const rx = Math.cos(rad), ry = -Math.sin(rad);

    // Pure tidal current components
    const tideAlongMs = u * dx + v * dy;
    const tideCrossMs = u * rx + v * ry;
    const curMs = Math.hypot(u, v);
    const curKt = curMs * KT_PER_MS;
    const curToDeg = curMs > 1e-4 ? (((Math.atan2(u, v) * 180 / Math.PI) + 360) % 360) : 0;

    // Localized aerodynamic wind drag & wave resistance on sea kayak (if weather pack active)
    let windDragAlongMs = 0, windLeewayCrossMs = 0;
    let windKt = 0, windFromDeg = 0, windAlongKt = 0, windCrossKt = 0;
    let waveH = 0, ripRisk = 'none', precipProb = 0;

    if (wx && wx.valid) {
      windKt = wx.windKt;
      windFromDeg = wx.windFromDeg;
      waveH = wx.waveH;
      ripRisk = wx.ripRisk || 'none';
      precipProb = wx.precipProb || 0;

      const wAlongMs = wx.windU * dx + wx.windV * dy; // + tailwind, - headwind
      const wCrossMs = wx.windU * rx + wx.windV * ry; // + pushes starboard
      windAlongKt = wAlongMs * KT_PER_MS;
      windCrossKt = wCrossMs * KT_PER_MS;

      // Headwind slows a sea kayak notably more than tailwind assists; beam wind adds ~4.5% leeway
      windDragAlongMs = wAlongMs < 0
        ? Math.max(-0.62 * paddleMs, wAlongMs * 0.085)
        : Math.min(0.22 * paddleMs, wAlongMs * 0.042);
      if (waveH > 0.55) {
        // Short steep chop adds hull slamming resistance
        windDragAlongMs -= Math.min(0.28, (waveH - 0.55) * 0.16);
      }
      windLeewayCrossMs = wCrossMs * 0.045;
    }

    // Combined effective push (tide + wind leeway/drag)
    const effAlongMs = tideAlongMs + windDragAlongMs;
    const effCrossMs = tideCrossMs + windLeewayCrossMs;

    const ratio = effCrossMs / Math.max(0.2, paddleMs);
    const crossExceeds = Math.abs(ratio) >= 0.98;
    const ferryRad = Math.asin(Math.max(-0.98, Math.min(0.98, ratio)));
    const ferryDegAbs = Math.abs(ferryRad * 180 / Math.PI);
    const steerDeg = ((cogDeg - ferryRad * 180 / Math.PI) % 360 + 360) % 360;
    const crabSide = effCrossMs > 0.02 ? 'Left (Port)' : (effCrossMs < -0.02 ? 'Right (Stbd)' : 'None');
    const driftSide = effCrossMs > 0.02 ? 'Right (Stbd)' : (effCrossMs < -0.02 ? 'Left (Port)' : 'None');

    const fwdWaterMs = crossExceeds ? 0 : Math.sqrt(Math.max(0, paddleMs * paddleMs - effCrossMs * effCrossMs));
    const sogMs = fwdWaterMs + effAlongMs;
    const holdable = !crossExceeds && sogMs > 0.25;

    const uncompFwdMs = Math.max(0.25, paddleMs + effAlongMs);
    const driftPer10MinM = Math.abs(effCrossMs) * 600.0;
    const driftPerKmM = (Math.abs(effCrossMs) / uncompFwdMs) * 1000.0;

    const oppKt = Math.max(0, -tideAlongMs) * KT_PER_MS;
    const crossKt = Math.abs(tideCrossMs) * KT_PER_MS;
    const headWindKt = Math.max(0, -windAlongKt);
    const shallow = Number.isFinite(depthM) && depthM < 0.65;

    let severity = 0;
    const score = curKt * 0.7 + oppKt * 1.4 + crossKt * 1.3 +
      (shallow ? 1.0 : 0) +
      (headWindKt > 12 ? (headWindKt - 10) * 0.14 : 0) +
      (waveH > 0.65 ? (waveH - 0.5) * 1.6 : 0) +
      (ripRisk === 'standing' ? 2.5 : ripRisk === 'steep' ? 1.4 : 0);

    if (!holdable || oppKt >= 1.1 || crossKt >= 0.9 || curKt >= 1.4 || ripRisk === 'standing' || waveH >= 1.25 || headWindKt >= 20) {
      severity = 3;
    } else if (oppKt >= 0.55 || crossKt >= 0.45 || ferryDegAbs >= 16 || curKt >= 0.85 || shallow || ripRisk === 'steep' || waveH >= 0.80 || headWindKt >= 15) {
      severity = 2;
    } else if (oppKt >= 0.28 || crossKt >= 0.25 || curKt >= 0.50 || waveH >= 0.55 || headWindKt >= 12) {
      severity = 1;
    }

    const reasons = [];
    if (!holdable) reasons.push('Conditions rival paddle speed');
    if (ripRisk === 'standing') reasons.push(`Standing pass rip (${window.PaddleUnits.s('height', waveH)})`);
    else if (ripRisk === 'steep') reasons.push(`Wind-vs-tide chop (${window.PaddleUnits.s('height', waveH)})`);
    if (oppKt >= 0.45) reasons.push(`Head tide ${window.PaddleUnits.s('cur', oppKt)}`);
    if (crossKt >= 0.35) reasons.push(`Cross-tide ${window.PaddleUnits.s('cur', crossKt)}`);
    if (headWindKt >= 14) reasons.push(`Headwind ${window.PaddleUnits.s('wind', headWindKt)}`);
    if (waveH >= 0.80 && ripRisk === 'none') reasons.push(`Exposed waves ${window.PaddleUnits.s('height', waveH)}`);
    if (curKt >= 0.80 && oppKt < 0.45 && crossKt < 0.35) reasons.push(`Fast push ${window.PaddleUnits.s('cur', curKt)}`);
    if (shallow) reasons.push(`Shallow (${window.PaddleUnits.s('height', depthM)})`);

    return {
      u, v, curMs, curKt, curKmh: curMs * KMH_PER_MS, curToDeg,
      alongMs: effAlongMs, alongKt: effAlongMs * KT_PER_MS, alongKmh: effAlongMs * KMH_PER_MS,
      crossMs: effCrossMs, crossKt: effCrossMs * KT_PER_MS, crossKmh: effCrossMs * KMH_PER_MS,
      tideAlongKmh: tideAlongMs * KMH_PER_MS,
      windDragKmh: windDragAlongMs * KMH_PER_MS,
      windKt, windFromDeg, windAlongKt, waveH, ripRisk, precipProb,
      ferryDegAbs, steerDeg, crabSide, driftSide,
      sogMs, sogKmh: Math.max(0, sogMs) * KMH_PER_MS,
      holdable, shallow, depthM,
      driftPer10MinM, driftPerKmM,
      severity, score,
      reason: reasons.join(' · ') || 'Moderate conditions',
    };
  }

  function simulatePass(points, paddleMs, startUtcMs, api) {
    const samples = [];
    let cumDistM = 0;
    let curUtcMs = startUtcMs;
    const wc = new Float64Array(6), ws = new Float64Array(6);
    let maxCurKt = 0, maxWindKt = 0, maxWaveM = 0, maxPrecipProb = 0;
    let minSogKmh = 99, unholdableCount = 0, wxUsed = false;

    for (let li = 0; li < points.length - 1; li++) {
      const a = points[li], b = points[li + 1];
      const legDistM = haversineM(a.lat, a.lon, b.lat, b.lon);
      if (legDistM < 5) continue;
      const cogDeg = bearingDeg(a.lat, a.lon, b.lat, b.lon);
      const nSteps = Math.max(1, Math.min(220, Math.ceil(legDistM / 130)));
      const ds = legDistM / nSteps;

      for (let si = 0; si < nSteps; si++) {
        const f0 = si / nSteps, f1 = (si + 1) / nSteps, fm = (si + 0.5) / nSteps;
        const lat0 = a.lat + (b.lat - a.lat) * f0, lon0 = a.lon + (b.lon - a.lon) * f0;
        const lat1 = a.lat + (b.lat - a.lat) * f1, lon1 = a.lon + (b.lon - a.lon) * f1;
        const latM = a.lat + (b.lat - a.lat) * fm, lonM = a.lon + (b.lon - a.lon) * fm;
        const [mx0, my0] = api.lonLatToMerc(lon0, lat0);
        const [mx1, my1] = api.lonLatToMerc(lon1, lat1);
        const [mxM, myM] = api.lonLatToMerc(lonM, latM);

        let u = 0, v = 0, depthM = NaN, eta = 0;
        if (api.hasModel()) {
          api.computeWeightsAtUtcMs(curUtcMs, wc, ws);
          const fl = api.sampleFlowMercAtWeights(mxM, myM, wc, ws);
          if (fl) {
            eta = api.sampleEtaMsl(mxM, myM, wc, ws);
            u = fl[0]; v = fl[1]; depthM = Math.max(0, fl[2] + eta);
          }
        }
        let wx = null;
        if (api.sampleWeather) {
          wx = api.sampleWeather(mxM, myM, curUtcMs, eta, u, v);
          if (wx && wx.valid) wxUsed = true;
        }
        const phys = evalPointPhysics(u, v, depthM, cogDeg, paddleMs, wx);

        const effSogMs = Math.max(0.35, phys.sogMs);
        const dtSec = ds / effSogMs;
        if (phys.curKt > maxCurKt) maxCurKt = phys.curKt;
        if (phys.windKt > maxWindKt) maxWindKt = phys.windKt;
        if (phys.waveH > maxWaveM) maxWaveM = phys.waveH;
        if (phys.precipProb > maxPrecipProb) maxPrecipProb = phys.precipProb;
        if (phys.sogKmh < minSogKmh) minSogKmh = phys.sogKmh;
        if (!phys.holdable) unholdableCount++;

        samples.push({
          idx: samples.length,
          mx0, my0, mx1, my1, mx: mxM, my: myM, lat: latM, lon: lonM,
          cogDeg, distFromStartM: cumDistM + ds * 0.5,
          arrivalUtcMs: curUtcMs + dtSec * 500,
          ...phys,
        });

        cumDistM += ds;
        curUtcMs += dtSec * 1000;
      }
    }

    return {
      samples,
      totalDistM: cumDistM,
      totalSec: (curUtcMs - startUtcMs) / 1000,
      endUtcMs: curUtcMs,
      maxCurKt, maxWindKt, maxWaveM, maxPrecipProb, minSogKmh, unholdableCount, wxUsed,
    };
  }

  function scanBestWindow(hazard, paddleMs, api) {
    if (!api.hasModel()) return null;
    const wc = new Float64Array(6), ws = new Float64Array(6);
    let best = null;
    for (let offMin = -180; offMin <= 180; offMin += 15) {
      const tMs = hazard.arrivalUtcMs + offMin * 60000;
      api.computeWeightsAtUtcMs(tMs, wc, ws);
      const fl = api.sampleFlowMercAtWeights(hazard.mx, hazard.my, wc, ws);
      if (!fl) continue;
      const eta = api.sampleEtaMsl(hazard.mx, hazard.my, wc, ws);
      const wx = api.sampleWeather ? api.sampleWeather(hazard.mx, hazard.my, tMs, eta, fl[0], fl[1]) : null;
      const ph = evalPointPhysics(fl[0], fl[1], Math.max(0, fl[2] + eta), hazard.cogDeg, paddleMs, wx);
      const cost = Math.max(0, -ph.alongKt) * 2.2 + Math.abs(ph.crossKt) * 1.6 +
        (ph.shallow ? 1.5 : 0) + (ph.ripRisk === 'standing' ? 3.0 : ph.ripRisk === 'steep' ? 1.5 : 0) +
        ph.waveH * 0.8 - Math.max(0, ph.alongKt) * 0.4;
      const rec = { offMin, utcMs: tMs, cost, ...ph };
      if (!best || cost < best.cost) best = rec;
    }
    return best ? { best } : null;
  }

  function analyzeRoute(points, paddleKmh, startUtcMs, api) {
    if (!points || points.length < 2) return null;
    const paddleMs = Math.max(0.5, paddleKmh / KMH_PER_MS);
    const main = simulatePass(points, paddleMs, startUtcMs, api);
    const fast = simulatePass(points, paddleMs * 1.12, startUtcMs, api);
    const slow = simulatePass(points, paddleMs * 0.84, startUtcMs, api);
    const stillWaterSec = main.totalDistM / paddleMs;

    const hazards = [];
    let cluster = null;
    for (const s of main.samples) {
      const isTricky = s.severity >= 2 || (s.severity === 1 && (Math.abs(s.crossKt) >= 0.35 || -s.alongKt >= 0.35 || s.waveH >= 0.70));
      if (isTricky) {
        if (cluster && (s.distFromStartM - cluster.endDistM) < 480) {
          cluster.endDistM = s.distFromStartM;
          if (s.score > cluster.peak.score) cluster.peak = s;
        } else {
          if (cluster) hazards.push(cluster);
          cluster = { startDistM: s.distFromStartM, endDistM: s.distFromStartM, peak: s };
        }
      }
    }
    if (cluster) hazards.push(cluster);

    const flagged = hazards.map((cl, i) => {
      const p = cl.peak;
      const win = scanBestWindow(p, paddleMs, api);
      return {
        num: i + 1,
        spanM: Math.max(130, cl.endDistM - cl.startDistM),
        ...p,
        bestWindow: win ? win.best : null,
      };
    });

    return {
      points, paddleKmh, paddleMs, startUtcMs,
      totalDistM: main.totalDistM,
      totalDistKm: main.totalDistM / 1000,
      totalDistNm: main.totalDistM / 1852,
      stillWaterSec,
      estSec: main.totalSec,
      fastSec: Math.min(fast.totalSec, main.totalSec),
      slowSec: Math.max(slow.totalSec, main.totalSec),
      endUtcMs: main.endUtcMs,
      maxCurKt: main.maxCurKt,
      maxWindKt: main.maxWindKt,
      maxWaveM: main.maxWaveM,
      maxPrecipProb: main.maxPrecipProb,
      wxUsed: main.wxUsed,
      unholdableCount: main.unholdableCount,
      samples: main.samples,
      hazards: flagged,
    };
  }

  const simulate = (points, kmh, startUtcMs, api) => simulatePass(points, Math.max(0.5, kmh / KMH_PER_MS), startUtcMs, api);
  return { analyzeRoute, simulate, haversineM, bearingDeg };
})();
