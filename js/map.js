// Renders the Leaflet map of training routes decoded from Strava's summary_polyline.
const ChubbyMap = (() => {
  const LONDON_START = [51.4680, -0.0357]; // Blackheath — traditional London Marathon start

  // Basemap: OpenFreeMap's "Positron" vector style — free, no API key, no
  // usage limits. (CARTO's light_all raster tiles, used before, now return an
  // "API KEY REQUIRED" watermark on every tile.) MapLibre GL renders it and is
  // fetched only once the map draws, so it adds nothing to page load. If it
  // can't load or the browser has no WebGL, fall back to OpenStreetMap's own
  // raster tiles, desaturated so the orange routes stay the focus.
  const OFM_STYLE = 'https://tiles.openfreemap.org/styles/positron';
  const MAPLIBRE_ASSETS = [
    { tag: 'link', rel: 'stylesheet', href: 'https://unpkg.com/maplibre-gl@5.24.1/dist/maplibre-gl.css', integrity: 'sha384-uTttxo/aOKbdE5RlD/SPzSDoDmNvGlUYPjONi2MN/b7c9HPSvW07OIuyP7uL6jxK' },
    { tag: 'script', src: 'https://unpkg.com/maplibre-gl@5.24.1/dist/maplibre-gl.js', integrity: 'sha384-nXMl9YiLoSG5KBPTFgvxVuIqQQcqIvo0bFrvoEaGJC6r7IibIzF1S36Zbf/sKBtL' },
    { tag: 'script', src: 'https://unpkg.com/@maplibre/maplibre-gl-leaflet@0.1.4/leaflet-maplibre-gl.js', integrity: 'sha384-tXYNKOHx4T02jMP7YYCtBxPIv1B5gaA5mcVPBzqMp6d7VzWzxJgI2aWF/nJLrQdS' },
  ];
  let maplibreReady = null;

  function loadAsset({ tag, ...attrs }) {
    return new Promise((resolve, reject) => {
      const node = document.createElement(tag);
      Object.assign(node, attrs, { crossOrigin: 'anonymous' });
      if (tag === 'script') node.async = false;
      node.onload = resolve;
      node.onerror = () => reject(new Error(`could not load ${attrs.src || attrs.href}`));
      document.head.appendChild(node);
    });
  }

  function hasWebGL() {
    try {
      const canvas = document.createElement('canvas');
      return !!(canvas.getContext('webgl2') || canvas.getContext('webgl'));
    } catch (e) {
      return false;
    }
  }

  // Scripts load in order (async=false): the Leaflet plugin needs the global
  // `maplibregl` that the first script defines.
  function loadMaplibre() {
    if (!maplibreReady) maplibreReady = Promise.all(MAPLIBRE_ASSETS.map(loadAsset));
    return maplibreReady;
  }

  function addRasterBasemap(map) {
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
      maxZoom: 19,
      className: 'basemap-muted',
    }).addTo(map);
  }

  function addBasemap(map) {
    if (!hasWebGL()) {
      addRasterBasemap(map);
      return;
    }
    loadMaplibre()
      .then(() => {
        L.maplibreGL({ style: OFM_STYLE }).addTo(map);
      })
      .catch((err) => {
        console.warn('[chubby.run] vector basemap unavailable, using OpenStreetMap tiles:', err);
        addRasterBasemap(map);
      });
  }

  function fmtKm(m) { return (m / 1000).toFixed(1); }
  function fmtDate(iso) {
    return new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
  }

  function render(activities) {
    const el = document.getElementById('activityMap');
    if (!el || typeof L === 'undefined') return;

    const routed = activities.filter((a) => a.map && a.map.summary_polyline);

    const map = L.map(el, { scrollWheelZoom: false, maxZoom: 19 });
    addBasemap(map);

    const bounds = [];
    routed.forEach((a) => {
      const latlngs = decodePolyline(a.map.summary_polyline);
      if (!latlngs.length) return;
      const line = L.polyline(latlngs, {
        color: '#FC4C02',
        weight: 3,
        opacity: 0.75,
      }).addTo(map);

      line.on('mouseover', () => line.setStyle({ weight: 5, opacity: 1 }));
      line.on('mouseout', () => line.setStyle({ weight: 3, opacity: 0.75 }));

      const title = document.createElement('div');
      title.className = 'map-popup-title';
      title.textContent = a.name;
      const meta = document.createElement('div');
      meta.className = 'map-popup-meta';
      meta.textContent = `${fmtDate(a.start_date_local)} • ${fmtKm(a.distance)} km`;
      const popupBody = document.createElement('div');
      popupBody.appendChild(title);
      popupBody.appendChild(meta);
      line.bindPopup(popupBody);

      latlngs.forEach((ll) => bounds.push(ll));
    });

    // Mark the London Marathon 2027 start point as a fixed goal reference.
    const goalIcon = L.divIcon({
      className: '',
      html: '<div style="width:14px;height:14px;border-radius:50%;background:#14151A;border:3px solid #fff;box-shadow:0 1px 4px rgba(0,0,0,0.4)"></div>',
      iconSize: [14, 14],
      iconAnchor: [7, 7],
    });
    L.marker(LONDON_START, { icon: goalIcon })
      .addTo(map)
      .bindPopup('<div class="map-popup-title">London Marathon 2027</div><div class="map-popup-meta">Start line — Blackheath, 25 April 2027</div>');

    if (bounds.length) {
      map.fitBounds(bounds, { padding: [30, 30] });
    } else {
      map.setView(LONDON_START, 10);
    }
  }

  return { render };
})();
