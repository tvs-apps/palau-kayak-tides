// Zero-dependency GPX 1.1 & KML 2.2 Importer / Exporter with color & icon preservation
window.PalauGeoIO = (() => {
  'use strict';

  const CAT_DEFAULT_COLOR = {
    camp: '#10b981', beach: '#f59e0b', pass: '#38bdf8', dock: '#818cf8',
    snorkel: '#f472b6', hazard: '#ef4444', island: '#cbd5e1', custom: '#facc15',
  };

  function guessCategory(name = '', sym = '', desc = '') {
    const s = `${name} ${sym} ${desc}`.toLowerCase();
    if (/camp|tent|bivouac|sleep/.test(s)) return 'camp';
    if (/beach|sand|landing/.test(s)) return 'beach';
    if (/pass|channel|cut|current|tide|bridge/.test(s)) return 'pass';
    if (/dock|pier|launch|marina|harbor|harbour|anchor|ranger/.test(s)) return 'dock';
    if (/snorkel|dive|lake|cave|wreck|coral|arch|milky|clam|fish/.test(s)) return 'snorkel';
    if (/hazard|danger|reef|rock|shallow|no.?entry|restrict|warn|preserve/.test(s)) return 'hazard';
    if (/island|islet|bay|point/.test(s)) return 'island';
    return 'custom';
  }

  function normalizeHex(str) {
    if (!str) return null;
    const s = str.trim().replace(/^#/, '');
    if (/^[0-9a-fA-F]{6}$/.test(s)) return `#${s.toLowerCase()}`;
    if (/^[0-9a-fA-F]{3}$/.test(s)) return `#${s[0]}${s[0]}${s[1]}${s[1]}${s[2]}${s[2]}`.toLowerCase();
    const named = {
      red: '#ef4444', blue: '#38bdf8', green: '#10b981', yellow: '#facc15',
      orange: '#fb923c', purple: '#a855f7', magenta: '#e879f9', pink: '#f472b6',
      cyan: '#22d3ee', white: '#f8fafc', black: '#334155',
    };
    return named[s.toLowerCase()] || null;
  }

  function kmlColorToHex(aabbggrr) {
    if (!aabbggrr) return null;
    const s = aabbggrr.trim().replace(/^#/, '');
    if (s.length === 8) return `#${s.slice(6, 8)}${s.slice(4, 6)}${s.slice(2, 4)}`.toLowerCase();
    if (s.length === 6) return `#${s.slice(4, 6)}${s.slice(2, 4)}${s.slice(0, 2)}`.toLowerCase();
    return null;
  }

  function hexToKmlColor(hex, alpha = 'ff') {
    const h = (normalizeHex(hex) || '#facc15').slice(1);
    return `${alpha}${h.slice(4, 6)}${h.slice(2, 4)}${h.slice(0, 2)}`;
  }

  function firstText(el, localName) {
    const nodes = el.getElementsByTagNameNS('*', localName);
    if (nodes.length > 0 && nodes[0].textContent) return nodes[0].textContent.trim();
    const plain = el.getElementsByTagName(localName);
    return (plain.length > 0 && plain[0].textContent) ? plain[0].textContent.trim() : '';
  }

  function escXml(str) {
    return String(str || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  function parseGPX(doc, groupName) {
    const pins = [];
    const routes = [];
    const now = Date.now();

    const wpts = [...doc.getElementsByTagNameNS('*', 'wpt')];
    wpts.forEach((w, idx) => {
      const lat = parseFloat(w.getAttribute('lat'));
      const lon = parseFloat(w.getAttribute('lon'));
      if (!Number.isFinite(lat) || !Number.isFinite(lon)) return;
      const name = firstText(w, 'name') || `Waypoint ${idx + 1}`;
      const desc = firstText(w, 'desc') || firstText(w, 'cmt') || '';
      const sym = firstText(w, 'sym') || firstText(w, 'type') || '';
      const rawCat = firstText(w, 'palau_cat');
      const cat = CAT_DEFAULT_COLOR[rawCat] ? rawCat : guessCategory(name, sym, desc);
      const extColor = normalizeHex(firstText(w, 'palau_color') || firstText(w, 'color') || firstText(w, 'DisplayColor'));
      pins.push({
        id: `pin_${now}_${idx}_${Math.random().toString(36).slice(2, 6)}`,
        name, lat, lon, cat,
        color: extColor || CAT_DEFAULT_COLOR[cat] || '#facc15',
        note: desc,
        group: groupName,
      });
    });

    const parsePtList = (nodes) => {
      const pts = [];
      for (const p of nodes) {
        const lat = parseFloat(p.getAttribute('lat'));
        const lon = parseFloat(p.getAttribute('lon'));
        if (Number.isFinite(lat) && Number.isFinite(lon)) {
          pts.push({ lat, lon, name: firstText(p, 'name') || '' });
        }
      }
      return pts;
    };

    [...doc.getElementsByTagNameNS('*', 'rte')].forEach((r, idx) => {
      const pts = parsePtList(r.getElementsByTagNameNS('*', 'rtept'));
      if (pts.length >= 2) {
        routes.push({
          id: `rt_${now}_r${idx}_${Math.random().toString(36).slice(2, 5)}`,
          name: firstText(r, 'name') || `${groupName} Route ${idx + 1}`,
          color: normalizeHex(firstText(r, 'palau_color') || firstText(r, 'color')) || '#38bdf8',
          group: groupName,
          points: pts,
        });
      }
    });

    [...doc.getElementsByTagNameNS('*', 'trk')].forEach((t, idx) => {
      const pts = parsePtList(t.getElementsByTagNameNS('*', 'trkpt'));
      if (pts.length >= 2) {
        routes.push({
          id: `rt_${now}_t${idx}_${Math.random().toString(36).slice(2, 5)}`,
          name: firstText(t, 'name') || `${groupName} Track ${idx + 1}`,
          color: normalizeHex(firstText(t, 'palau_color') || firstText(t, 'color')) || '#38bdf8',
          group: groupName,
          points: pts,
        });
      }
    });

    return { pins, routes };
  }

  function parseKmlCoords(text) {
    const pts = [];
    const tokens = (text || '').trim().split(/\s+/);
    for (const tok of tokens) {
      const parts = tok.split(',');
      if (parts.length < 2) continue;
      const lon = parseFloat(parts[0]);
      const lat = parseFloat(parts[1]);
      if (Number.isFinite(lat) && Number.isFinite(lon)) pts.push({ lat, lon, name: '' });
    }
    return pts;
  }

  function parseKML(doc, groupName) {
    const pins = [];
    const routes = [];
    const now = Date.now();

    // Index <Style> colors & icons
    const styleColors = {};
    for (const st of doc.getElementsByTagNameNS('*', 'Style')) {
      const id = st.getAttribute('id');
      if (!id) continue;
      const ic = st.getElementsByTagNameNS('*', 'IconStyle')[0];
      const lc = st.getElementsByTagNameNS('*', 'LineStyle')[0];
      const col = kmlColorToHex(ic ? firstText(ic, 'color') : '') || kmlColorToHex(lc ? firstText(lc, 'color') : '');
      const href = ic ? firstText(ic, 'href') : '';
      styleColors[`#${id}`] = { color: col, href };
    }
    for (const sm of doc.getElementsByTagNameNS('*', 'StyleMap')) {
      const id = sm.getAttribute('id');
      if (!id) continue;
      for (const pair of sm.getElementsByTagNameNS('*', 'Pair')) {
        if (firstText(pair, 'key') === 'normal') {
          const ref = firstText(pair, 'styleUrl');
          if (styleColors[ref]) styleColors[`#${id}`] = styleColors[ref];
        }
      }
    }

    const placemarks = [...doc.getElementsByTagNameNS('*', 'Placemark')];
    placemarks.forEach((pm, idx) => {
      const name = firstText(pm, 'name') || `Place ${idx + 1}`;
      const rawDesc = firstText(pm, 'description').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
      const sUrl = firstText(pm, 'styleUrl');
      const inlineStyle = pm.getElementsByTagNameNS('*', 'Style')[0];
      const inlineColor = inlineStyle ? kmlColorToHex(firstText(inlineStyle, 'color')) : null;
      const stInfo = styleColors[sUrl] || {};
      const color = inlineColor || stInfo.color || null;

      // Check ExtendedData for Palau metadata
      let palauCat = '', palauCol = '';
      for (const d of pm.getElementsByTagNameNS('*', 'Data')) {
        const dn = d.getAttribute('name');
        if (dn === 'palau_cat') palauCat = firstText(d, 'value');
        if (dn === 'palau_color') palauCol = firstText(d, 'value');
      }

      const ptEl = pm.getElementsByTagNameNS('*', 'Point')[0];
      if (ptEl) {
        const pts = parseKmlCoords(firstText(ptEl, 'coordinates'));
        if (pts.length > 0) {
          const cat = CAT_DEFAULT_COLOR[palauCat] ? palauCat : guessCategory(name, stInfo.href || '', rawDesc);
          pins.push({
            id: `pin_${now}_${idx}_${Math.random().toString(36).slice(2, 6)}`,
            name, lat: pts[0].lat, lon: pts[0].lon, cat,
            color: normalizeHex(palauCol) || color || CAT_DEFAULT_COLOR[cat] || '#facc15',
            note: rawDesc.slice(0, 220),
            group: groupName,
          });
        }
      }

      const lineEl = pm.getElementsByTagNameNS('*', 'LineString')[0];
      if (lineEl) {
        const pts = parseKmlCoords(firstText(lineEl, 'coordinates'));
        if (pts.length >= 2) {
          routes.push({
            id: `rt_${now}_k${idx}_${Math.random().toString(36).slice(2, 5)}`,
            name,
            color: normalizeHex(palauCol) || color || '#38bdf8',
            group: groupName,
            points: pts,
          });
        }
      }

      const gxTracks = pm.getElementsByTagNameNS('*', 'Track');
      if (gxTracks.length > 0) {
        const pts = [];
        for (const c of gxTracks[0].getElementsByTagNameNS('*', 'coord')) {
          const parts = (c.textContent || '').trim().split(/\s+/);
          if (parts.length >= 2) {
            const lon = parseFloat(parts[0]), lat = parseFloat(parts[1]);
            if (Number.isFinite(lat) && Number.isFinite(lon)) pts.push({ lat, lon, name: '' });
          }
        }
        if (pts.length >= 2) {
          routes.push({
            id: `rt_${now}_gx${idx}_${Math.random().toString(36).slice(2, 5)}`,
            name, color: color || '#38bdf8', group: groupName, points: pts,
          });
        }
      }
    });

    return { pins, routes };
  }

  function parseText(text, filename = 'Imported') {
    const parser = new DOMParser();
    const doc = parser.parseFromString(text, 'application/xml');
    const rootName = (doc.documentElement && doc.documentElement.localName || '').toLowerCase();
    const group = filename.replace(/\.(gpx|kml)$/i, '');
    if (rootName === 'gpx') return parseGPX(doc, group);
    if (rootName === 'kml') return parseKML(doc, group);
    if (text.includes('<gpx')) return parseGPX(doc, group);
    if (text.includes('<kml')) return parseKML(doc, group);
    throw new Error('Unrecognized file format (expected .gpx or .kml)');
  }

  function exportGPX(pins, routes) {
    const lines = [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<gpx version="1.1" creator="Palau Kayak Nav &amp; Tides" xmlns="http://www.topografix.com/GPX/1/1">',
      '  <metadata><name>Palau Kayak Waypoints &amp; Routes</name></metadata>',
    ];
    for (const p of pins) {
      lines.push(`  <wpt lat="${p.lat.toFixed(6)}" lon="${p.lon.toFixed(6)}">`);
      lines.push(`    <name>${escXml(p.name)}</name>`);
      if (p.note) lines.push(`    <desc>${escXml(p.note)}</desc>`);
      lines.push(`    <sym>${escXml(p.cat)}</sym>`);
      lines.push(`    <extensions><palau_cat>${escXml(p.cat)}</palau_cat><palau_color>${escXml(p.color)}</palau_color></extensions>`);
      lines.push('  </wpt>');
    }
    for (const r of routes) {
      lines.push('  <rte>');
      lines.push(`    <name>${escXml(r.name)}</name>`);
      lines.push(`    <extensions><palau_color>${escXml(r.color || '#38bdf8')}</palau_color></extensions>`);
      for (const pt of r.points) {
        lines.push(`    <rtept lat="${pt.lat.toFixed(6)}" lon="${pt.lon.toFixed(6)}">${pt.name ? `<name>${escXml(pt.name)}</name>` : ''}</rtept>`);
      }
      lines.push('  </rte>');
    }
    lines.push('</gpx>');
    return lines.join('\n');
  }

  function exportKML(pins, routes) {
    const lines = [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<kml xmlns="http://www.opengis.net/kml/2.2">',
      '  <Document>',
      '    <name>Palau Kayak Waypoints &amp; Routes</name>',
    ];
    for (const p of pins) {
      const kcol = hexToKmlColor(p.color);
      lines.push('    <Placemark>');
      lines.push(`      <name>${escXml(p.name)}</name>`);
      if (p.note) lines.push(`      <description>${escXml(p.note)}</description>`);
      lines.push(`      <Style><IconStyle><color>${kcol}</color></IconStyle></Style>`);
      lines.push(`      <ExtendedData><Data name="palau_cat"><value>${escXml(p.cat)}</value></Data><Data name="palau_color"><value>${escXml(p.color)}</value></Data></ExtendedData>`);
      lines.push(`      <Point><coordinates>${p.lon.toFixed(6)},${p.lat.toFixed(6)},0</coordinates></Point>`);
      lines.push('    </Placemark>');
    }
    for (const r of routes) {
      const kcol = hexToKmlColor(r.color || '#38bdf8');
      const coords = r.points.map((pt) => `${pt.lon.toFixed(6)},${pt.lat.toFixed(6)},0`).join(' ');
      lines.push('    <Placemark>');
      lines.push(`      <name>${escXml(r.name)}</name>`);
      lines.push(`      <Style><LineStyle><color>${kcol}</color><width>3</width></LineStyle></Style>`);
      lines.push(`      <ExtendedData><Data name="palau_color"><value>${escXml(r.color || '#38bdf8')}</value></Data></ExtendedData>`);
      lines.push(`      <LineString><tessellate>1</tessellate><coordinates>${coords}</coordinates></LineString>`);
      lines.push('    </Placemark>');
    }
    lines.push('  </Document>', '</kml>');
    return lines.join('\n');
  }

  return { parseText, exportGPX, exportKML, CAT_DEFAULT_COLOR };
})();
