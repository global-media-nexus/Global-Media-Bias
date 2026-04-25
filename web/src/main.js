import maplibregl from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import './style.css';

/** Carto GL basemaps — toggle swaps style; layers are re-mounted on `style.load`. */
const BASEMAP = {
  light: 'https://basemaps.cartocdn.com/gl/positron-gl-style/style.json',
  dark: 'https://basemaps.cartocdn.com/gl/dark-matter-gl-style/style.json',
};

const THEME_STORAGE_KEY = 'wm-theme';

function getStoredTheme() {
  try {
    return localStorage.getItem(THEME_STORAGE_KEY) === 'dark' ? 'dark' : 'light';
  } catch {
    return 'light';
  }
}

/** Whole-page UI + map basemap use the same theme. */
function applyUiTheme(theme) {
  const isDark = theme === 'dark';
  document.documentElement.setAttribute('data-theme', isDark ? 'dark' : 'light');
  document.documentElement.style.colorScheme = isDark ? 'dark' : 'light';
  try {
    localStorage.setItem(THEME_STORAGE_KEY, isDark ? 'dark' : 'light');
  } catch {
    /* ignore */
  }
}

/* ===== Arc geometry: quadratic Bézier in lon/lat (flat map, Atlantic-centered view) ===== */

function flatMapLonDelta(from, to) {
  return to - from;
}

/**
 * 计算二次贝塞尔控制点（Perpendicular Offset）：
 * - 以 P1->P2 方向向量的“右法向量”作为弯曲方向
 * - A->B 与 B->A 会自然分离到两侧，形成透镜/眼状双向弧
 */
function arcParams(lon1, lat1, lon2, lat2, spreadLat = 0) {
  const dx = flatMapLonDelta(lon1, lon2);
  const dy = lat2 - lat1;
  const span = Math.hypot(dx, dy) || 1;
  const midLon = (lon1 + lon2) / 2;
  const midLat = (lat1 + lat2) / 2;

  // Right-hand normal of direction vector (dx,dy): (dy,-dx)
  const nx = dy / span;
  const ny = -dx / span;

  // Bend amount scales with distance; clamp to keep arcs stable.
  const bend = Math.max(0.9, Math.min(span * 0.24, 28));
  const offset = bend + spreadLat * 0.2;

  const ctrlLon = midLon + nx * offset;
  const ctrlLat = Math.max(-78, Math.min(84, midLat + ny * offset));
  return { ctrlLon, ctrlLat };
}

/**
 * 生成弧线的坐标。
 * 二次贝塞尔：P(t) = (1-t)²·A + 2(1-t)t·C + t²·B
 */
function arcCoords(lon1, lat1, lon2, lat2, segments = 80, spreadLat = 0) {
  const { ctrlLon, ctrlLat } = arcParams(lon1, lat1, lon2, lat2, spreadLat);
  const coords = [];
  for (let i = 0; i <= segments; i++) {
    const t = i / segments;
    const s = 1 - t;
    coords.push([
      s * s * lon1 + 2 * s * t * ctrlLon + t * t * lon2,
      s * s * lat1 + 2 * s * t * ctrlLat + t * t * lat2,
    ]);
  }
  return coords;
}

/** 弧线上参数 t 处的点 */
function arcPointAt(lon1, lat1, lon2, lat2, spreadLat, t) {
  const { ctrlLon, ctrlLat } = arcParams(lon1, lat1, lon2, lat2, spreadLat);
  const s = 1 - t;
  return [
    s * s * lon1 + 2 * s * t * ctrlLon + t * t * lon2,
    s * s * lat1 + 2 * s * t * ctrlLat + t * t * lat2,
  ];
}

/** 弧线上参数 t 处的切线方位角（从北顺时针，度） */
function arcBearingAt(lon1, lat1, lon2, lat2, spreadLat, t) {
  const eps = 0.012;
  const p0 = arcPointAt(lon1, lat1, lon2, lat2, spreadLat, Math.max(0, t - eps));
  const p1 = arcPointAt(lon1, lat1, lon2, lat2, spreadLat, Math.min(1, t + eps));
  const dLat = p1[1] - p0[1];
  const dLonLocal = p1[0] - p0[0];
  return ((Math.atan2(dLonLocal, dLat) * 180) / Math.PI + 360) % 360;
}

/** 为每条边分配纬度偏移，避免多选国家时弧线叠在同一高度 */
function arcSpreadForEdge(sourceIso, targetIso, index, total) {
  const key = `${sourceIso}\0${targetIso}`;
  let h = 2166136261;
  for (let i = 0; i < key.length; i++) {
    h ^= key.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  const u = ((h >>> 0) % 10001) / 10000;
  const fromHash = (u - 0.5) * 11;
  const fromIndex = total <= 1 ? 0 : ((index / (total - 1)) - 0.5) * 7;
  const many = total > 12 ? 1.4 : total > 6 ? 1.15 : 1;
  return Math.max(-14, Math.min(14, (fromHash * 0.65 + fromIndex) * many));
}

/** GeoJSON LineString */
function arcGeometry(lon1, lat1, lon2, lat2, spreadLat = 0) {
  const coords = arcCoords(lon1, lat1, lon2, lat2, 80, spreadLat);
  return { type: 'LineString', coordinates: coords };
}

/* ===== 箭头图标 ===== */

function addFlowArrowImage(map) {
  const size = 64;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) return false;
  ctx.clearRect(0, 0, size, size);
  ctx.translate(size / 2, size / 2);
  ctx.beginPath();
  ctx.moveTo(0, -size * 0.38);
  ctx.lineTo(size * 0.26, size * 0.32);
  ctx.lineTo(0, size * 0.14);
  ctx.lineTo(-size * 0.26, size * 0.32);
  ctx.closePath();
  // SDF icon: draw in white so we can tint via `icon-color`.
  ctx.fillStyle = '#ffffff';
  ctx.strokeStyle = 'rgba(255,255,255,0.85)';
  ctx.lineWidth = 1.25;
  ctx.fill();
  ctx.stroke();
  const imageData = ctx.getImageData(0, 0, size, size);
  if (map.hasImage('flow-arrow')) return true;
  try {
    map.addImage('flow-arrow', imageData, { pixelRatio: 1, sdf: true });
    return true;
  } catch {
    return false;
  }
}

/**
 * 浅色底图上的情绪色：蓝(偏负) → 灰(中性) → 红(偏正)，低饱和、印刷风格，便于辨关系。
 * @param {number} s sentiment in [-1, 1]
 */
function sentimentColor(s) {
  const stops = [
    { v: -1, c: [30, 58, 138] },   // #1e3a8a
    { v: -0.5, c: [59, 130, 246] },// #3b82f6
    { v: 0, c: [209, 213, 219] },  // #d1d5db
    { v: 0.5, c: [239, 68, 68] },  // #ef4444
    { v: 1, c: [127, 29, 29] },    // #7f1d1d
  ];
  const x = Math.max(-1, Math.min(1, Number.isFinite(s) ? s : 0));
  for (let i = 0; i < stops.length - 1; i++) {
    const a = stops[i];
    const b = stops[i + 1];
    if (x <= b.v) {
      const u = (x - a.v) / (b.v - a.v || 1);
      const r = Math.round(a.c[0] + (b.c[0] - a.c[0]) * u);
      const g = Math.round(a.c[1] + (b.c[1] - a.c[1]) * u);
      const bl = Math.round(a.c[2] + (b.c[2] - a.c[2]) * u);
      return `rgb(${r},${g},${bl})`;
    }
  }
  return 'rgb(127,29,29)';
}

/** GKG dataset sentiment labels are Chinese; map to English in the UI. */
function sentimentLabelEn(zh) {
  if (zh === '偏负面') return 'Negative';
  if (zh === '中性') return 'Neutral';
  if (zh === '偏正面') return 'Positive';
  return String(zh ?? '');
}

function el(html) {
  const t = document.createElement('template');
  t.innerHTML = html.trim();
  return t.content.firstElementChild;
}

function buildShell() {
  const root = document.getElementById('app');
  root.innerHTML = `
    <main class="layout">
      <aside class="panel" id="side-panel">
        <header class="hero">
          <div class="hero-inner">
            <h1>Global Media Flow</h1>
          </div>
        </header>
        <div>
          <div class="panel-section-title">Time period</div>
          <div class="period-wrap">
            <select id="period-select" class="period-select"></select>
          </div>
        </div>
        <div>
          <div class="panel-section-title">Search countries/regions</div>
          <div class="search-wrap">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="11" cy="11" r="8"/><path d="m21 21-4.35-4.35"/></svg>
            <input type="search" id="country-search" placeholder="Name or ISO3 / ISO2…" autocomplete="off" />
          </div>
        </div>
        <div>
          <div class="panel-section-title">Selected (≥2 for links)</div>
          <div class="chips" id="chips"></div>
          <p class="hint" id="selection-hint">Select at least <strong>two</strong> countries to show sentiment links between them.</p>
        </div>
        <div class="flex-grow">
          <div class="panel-section-title">Country/region list</div>
          <div class="country-list" id="country-list"></div>
        </div>
        <div class="panel-actions">
          <button type="button" id="btn-clear">Clear selection</button>
          <button type="button" id="btn-all">Select all</button>
        </div>
        <div>
          <div class="panel-section-title">Map view</div>
          <div class="panel-actions map-view-actions">
            <button type="button" id="btn-world-view" class="btn-map-primary">World view</button>
            <button type="button" id="btn-focus-selection">Fit selection</button>
          </div>
        </div>
        <div class="toggle-row">
          <label for="toggle-theme">Dark theme</label>
          <label class="toggle">
            <input type="checkbox" id="toggle-theme" />
            <span class="toggle-slider"></span>
          </label>
        </div>
        <div class="legend">
          <div class="legend-gradient"></div>
          <div class="legend-labels"><span>Negative (blue)</span><span>Neutral</span><span>Positive (red)</span></div>
        </div>
        <div class="toggle-row">
          <label for="toggle-table">Show data table below map</label>
          <label class="toggle">
            <input type="checkbox" id="toggle-table" checked />
            <span class="toggle-slider"></span>
          </label>
        </div>
      </aside>
      <div class="map-wrap">
        <div id="map"></div>
        <div class="map-loading" id="map-loading">Loading map and data…</div>
      </div>
    </main>
    <section class="table-section" id="table-section">
      <div class="table-head">
        <h2>Data</h2>
        <span class="table-meta" id="table-meta"></span>
      </div>
      <div class="table-scroll">
        <table class="data-table" id="data-table">
          <thead>
            <tr>
              <th data-sort="source">Source <span class="sort-ind">↕</span></th>
              <th data-sort="target">Reported <span class="sort-ind">↕</span></th>
              <th data-sort="sentiment">Sentiment <span class="sort-ind">↕</span></th>
              <th data-sort="volume">Volume <span class="sort-ind">↕</span></th>
            </tr>
          </thead>
          <tbody id="table-body"></tbody>
        </table>
      </div>
    </section>
    <footer class="site-footer">GKG aggregate CSV (Mean_Tone / Count) · Carto basemaps · MapLibre GL</footer>
  `;

  const style = document.createElement('style');
  style.textContent = `.flex-grow { flex: 1; display: flex; flex-direction: column; min-height: 0; }`;
  root.appendChild(style);
}

async function main() {
  // Only the map page mounts the visualization (#map is created inside buildShell).
  if (!document.getElementById('app')?.hasAttribute('data-map-page')) {
    return;
  }

  buildShell();

  const initialTheme = getStoredTheme();
  applyUiTheme(initialTheme);
  const themeToggle = document.getElementById('toggle-theme');
  if (themeToggle) themeToggle.checked = initialTheme === 'dark';

  const loading = document.getElementById('map-loading');
  loading.classList.add('visible');

  const res = await fetch(`${import.meta.env.BASE_URL}data/viz_dataset.json`);
  if (!res.ok) throw new Error(`Failed to load data: ${res.status}`);
  /** @type {{ countries: {iso3:string,iso2:string,name_zh:string,lat:number,lon:number}[], links: Record<string,unknown>[] }} */
  const dataset = await res.json();

  const byKey = new Map(dataset.countries.map((c) => [c.iso3, c]));
  const selected = new Set();
  ['CHN', 'USA', 'RUS'].forEach((iso3) => {
    if (byKey.has(iso3)) selected.add(iso3);
  });

  /** 当前已选月份（必选） */
  let activePeriod = { year: 0, month: 0 };

  let sortKey = 'volume';
  let sortDir = -1;
  let mapLoaded = false;

  const map = new maplibregl.Map({
    container: 'map',
    style: initialTheme === 'dark' ? BASEMAP.dark : BASEMAP.light,
    center: [0, 16],
    zoom: 0.95,
    bearing: 0,
    minZoom: 0.35,
    maxZoom: 6,
    pitch: 0,
    minPitch: 0,
    maxPitch: 0,
    dragRotate: false,
    touchPitch: false,
    attributionControl: true,
    renderWorldCopies: false,
  });

  map.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'top-right');

  const popup = new maplibregl.Popup({
    closeButton: false,
    closeOnClick: false,
    className: 'custom-popup',
    maxWidth: '280px',
  });

  // Popup 内容缓存（避免 mousemove 时重复构建 DOM）
  let activePopupId = null;
  function resetPopupState() {
    activePopupId = null;
    popup.remove();
  }

  function showLinkPopup(props, lngLat) {
    // GeoJSON feature 的 id 在 properties.id（arcs）或同名字段（arrows）中提供
    const lineId = props?.id;
    if (activePopupId === lineId) {
      popup.setLngLat(lngLat).addTo(map);
      return;
    }
    activePopupId = lineId;
    const inner = el(`
      <div class="media-flow-popup-content">
        <h3>${props.source_country} → ${props.reported_country}</h3>
        <dl>
          <dt>Mean Tone</dt><dd>${Number(props.mean_tone).toFixed(3)}</dd>
          <dt>Volume</dt><dd>${props.news_volume}</dd>
        </dl>
      </div>
    `);
    popup.setLngLat(lngLat).setDOMContent(inner).addTo(map);
  }

  /** 当前 arcs source 内 feature.id 集合与元数据索引（用于 feature-state hover/dim） */
  let arcFeatureIds = [];
  let arcMetaById = new Map();

  // Hover 状态：用于避免不同层（arcs-line / arcs-hit / arc-arrows）相互覆盖 popup 与高亮
  let hoveredArcId = null;
  let hoveredArrowId = null;
  let popupOwner = null; // 'arc' | 'arrow' | null
  let focusedArcId = null;

  function clearArcFeatureState() {
    if (!map.getSource('arcs')) return;
    arcFeatureIds.forEach((id) => {
      map.setFeatureState({ source: 'arcs', id }, { hover: false, dimmed: false, focus: false });
      if (map.getSource('arc-arrows')) {
        map.setFeatureState({ source: 'arc-arrows', id }, { hover: false, dimmed: false });
      }
    });
    focusedArcId = null;
  }

  function setFocusedArc(id) {
    if (!map.getSource('arcs')) return;
    if (focusedArcId && focusedArcId !== id) {
      map.setFeatureState({ source: 'arcs', id: focusedArcId }, { focus: false });
    }
    focusedArcId = id;
    map.setFeatureState({ source: 'arcs', id }, { focus: true });
  }

  function clearFocusedArc() {
    if (!map.getSource('arcs')) return;
    if (!focusedArcId) return;
    map.setFeatureState({ source: 'arcs', id: focusedArcId }, { focus: false });
    focusedArcId = null;
  }

  function setArcHighlightByCountry(iso3) {
    if (!map.getSource('arcs')) return;
    arcFeatureIds.forEach((id) => {
      const m = arcMetaById.get(id);
      const hit = !!m && (m.source_iso3 === iso3 || m.target_iso3 === iso3);
      map.setFeatureState({ source: 'arcs', id }, { hover: hit, dimmed: !hit });
    });
  }

  function setArcHighlightByLine(lineId) {
    if (!map.getSource('arcs')) return;
    const base = arcMetaById.get(lineId);
    if (!base) return;
    const related = new Set([base.source_iso3, base.target_iso3]);
    arcFeatureIds.forEach((id) => {
      const m = arcMetaById.get(id);
      const hit = id === lineId || (m && (related.has(m.source_iso3) || related.has(m.target_iso3)));
      map.setFeatureState({ source: 'arcs', id }, { hover: !!hit, dimmed: !hit });
    });
  }

  // 聚光灯：仅当前一条 hover=true，其余全部 dimmed=true（仅在 hover 时启用，mouseleave 恢复）
  function applySpotlight(lineId) {
    if (!map.getSource('arcs')) return;
    arcFeatureIds.forEach((id) => {
      const hit = id === lineId;
      map.setFeatureState({ source: 'arcs', id }, { hover: hit, dimmed: !hit });
      if (map.getSource('arc-arrows')) {
        map.setFeatureState({ source: 'arc-arrows', id }, { hover: hit, dimmed: !hit });
      }
    });
  }

  function clearSpotlight() {
    if (!map.getSource('arcs')) return;
    arcFeatureIds.forEach((id) => {
      map.setFeatureState({ source: 'arcs', id }, { hover: false, dimmed: false });
      if (map.getSource('arc-arrows')) {
        map.setFeatureState({ source: 'arc-arrows', id }, { hover: false, dimmed: false });
      }
    });
  }

  const mapLayerEvents = {
    // arcs-line：只负责“视觉高亮”，popup 由 arcs-hit 触发（避免层重叠造成闪烁）
    arcEnter: (e) => {
      map.getCanvas().style.cursor = 'pointer';
      const f = e.features?.[0];
      const id = f?.id ?? f?.properties?.id;
      if (!id) return;
      if (hoveredArcId == null && hoveredArrowId == null) setArcHighlightByLine(id);
    },
    arcLeave: () => {
      map.getCanvas().style.cursor = '';
      if (hoveredArcId == null && hoveredArrowId == null) clearArcFeatureState();
    },

    // arcs-hit：负责 popup 的悬停显示 + 随鼠标移动
    arcHitEnter: (e) => {
      map.getCanvas().style.cursor = 'pointer';
      const f = e.features?.[0];
      const props = f?.properties;
      const id = f?.id ?? props?.id;
      if (!props || !id) return;
      hoveredArcId = id;
      popupOwner = 'arc';
      hoveredArrowId = null;
      // 聚光灯：仅当前线亮，其余全部变暗
      applySpotlight(id);
      showLinkPopup(props, e.lngLat);
    },
    arcHitMove: (e) => {
      const f = e.features?.[0];
      const props = f?.properties;
      if (!props) return;
      const id = props?.id;
      if (!id) return;
      if (hoveredArcId !== id) {
        hoveredArcId = id;
        applySpotlight(id);
      }
      popupOwner = 'arc';
      showLinkPopup(props, e.lngLat);
    },
    arcHitLeave: () => {
      map.getCanvas().style.cursor = '';
      hoveredArcId = null;
      if (popupOwner === 'arc') {
        popupOwner = null;
        resetPopupState();
      }
      if (hoveredArrowId == null) clearArcFeatureState();
      clearSpotlight();
    },

    // arc-arrows：悬停显示 popup，并触发同一条线的高亮
    arrowEnter: (e) => {
      map.getCanvas().style.cursor = 'pointer';
      const f = e.features?.[0];
      const props = f?.properties;
      const id = props?.id;
      if (!props || !id) return;
      hoveredArrowId = id;
      popupOwner = 'arrow';
      hoveredArcId = null;
      applySpotlight(id);
      showLinkPopup(props, e.lngLat);
    },
    arrowLeave: () => {
      map.getCanvas().style.cursor = '';
      hoveredArrowId = null;
      if (popupOwner === 'arrow' && hoveredArcId == null) {
        popupOwner = null;
        resetPopupState();
      }
      if (hoveredArcId == null) clearArcFeatureState();
      clearSpotlight();
    },

    // pins：仅改变高亮，不显示 popup（悬停时把 popup 关闭，避免信息与当前热点不一致）
    pinEnter: (e) => {
      map.getCanvas().style.cursor = 'pointer';
      const f = e.features?.[0];
      const iso3 = f?.properties?.iso3;
      if (!iso3) return;
      hoveredArcId = null;
      hoveredArrowId = null;
      popupOwner = null;
      resetPopupState();
      setArcHighlightByCountry(iso3);
    },
    pinLeave: () => {
      map.getCanvas().style.cursor = '';
      clearArcFeatureState();
    },
  };

  let arrowLayerMounted = false;

  function mountDataLayers() {
    if (map.getSource('arcs')) return;

    map.addSource('arcs', {
      type: 'geojson',
      data: { type: 'FeatureCollection', features: [] },
      promoteId: 'id', // UUID string IDs: promoteId lets setFeatureState work with strings
    });

    map.addSource('arc-arrows', {
      type: 'geojson',
      data: { type: 'FeatureCollection', features: [] },
      promoteId: 'id',
    });

    map.addSource('pins', {
      type: 'geojson',
      data: { type: 'FeatureCollection', features: [] },
    });

    const arrowImageOk = addFlowArrowImage(map);

    map.addLayer({
      id: 'arcs-line',
      type: 'line',
      source: 'arcs',
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: {
        'line-color': '#d1d5db',
        'line-width': 1.5,
        'line-opacity': [
          'case',
          ['boolean', ['feature-state', 'hover'], false],
          0.9,
          ['boolean', ['feature-state', 'dimmed'], false],
          0.1,
          0.45,
        ],
      },
    });

    // Underlay halo: only visible when feature-state hover=true.
    map.addLayer(
      {
        id: 'arcs-line-halo',
        type: 'line',
        source: 'arcs',
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: {
          'line-color': 'rgba(255, 255, 255, 0.5)',
          'line-width': [
            'interpolate',
            ['linear'],
            ['get', 'weight'],
            0,
            9.5,
            1,
            22,
          ],
          'line-blur': 2,
          'line-opacity': [
            'case',
            ['boolean', ['feature-state', 'hover'], false],
            1,
            0,
          ],
        },
      },
      'arcs-line',
    );

    // Highlight overlay: same color scale as arcs-line, but only when hover=true.
    map.addLayer({
      id: 'arcs-line-highlight',
      type: 'line',
      source: 'arcs',
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: {
        'line-color': '#d1d5db',
        'line-width': [
          'interpolate',
          ['linear'],
          ['get', 'weight'],
          0,
          3.5,
          1,
          16,
        ],
        'line-opacity': [
          'case',
          ['boolean', ['feature-state', 'hover'], false],
          1,
          0,
        ],
      },
    });

    // Invisible hitbox layer to make thin lines easy to click/hover.
    map.addLayer({
      id: 'arcs-hit',
      type: 'line',
      source: 'arcs',
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: {
        'line-color': '#000000',
        'line-width': 15,
        'line-opacity': 0,
      },
    });

    arrowLayerMounted = false;
    if (arrowImageOk) {
      map.addLayer({
        id: 'arc-arrows-contrast',
        type: 'symbol',
        source: 'arc-arrows',
        layout: {
          'icon-image': 'flow-arrow',
          'icon-size': 0.68,
          'icon-keep-upright': false,
          'icon-allow-overlap': true,
          'icon-ignore-placement': true,
          'icon-rotation-alignment': 'map',
          'icon-rotate': ['coalesce', ['to-number', ['get', 'bearing']], 0],
        },
        paint: {
          'icon-opacity': [
            'case',
            ['boolean', ['feature-state', 'hover'], false],
            0.96,
            ['boolean', ['feature-state', 'dimmed'], false],
            0.16,
            0.82,
          ],
          'icon-color': 'rgba(255,255,255,0.58)',
          'icon-halo-color': 'rgba(255,255,255,0.92)',
          'icon-halo-width': 1.05,
          'icon-halo-blur': 0.45,
        },
      });
      map.addLayer({
        id: 'arc-arrows-color',
        type: 'symbol',
        source: 'arc-arrows',
        layout: {
          'icon-image': 'flow-arrow',
          'icon-size': 0.56,
          'icon-keep-upright': false,
          'icon-allow-overlap': true,
          'icon-ignore-placement': true,
          'icon-rotation-alignment': 'map',
          'icon-rotate': ['coalesce', ['to-number', ['get', 'bearing']], 0],
        },
        paint: {
          'icon-opacity': [
            'case',
            ['boolean', ['feature-state', 'hover'], false],
            1,
            ['boolean', ['feature-state', 'dimmed'], false],
            0.18,
            0.95,
          ],
          'icon-color': '#d1d5db',
        },
      });
      arrowLayerMounted = true;
    }

    map.addLayer({
      id: 'pins-outer',
      type: 'circle',
      source: 'pins',
      paint: {
        'circle-radius': 11,
        'circle-color': '#2563a5',
        'circle-opacity': 0.2,
        'circle-blur': 0.6,
      },
    });

    map.addLayer({
      id: 'pins-inner',
      type: 'circle',
      source: 'pins',
      paint: {
        'circle-radius': 4.5,
        'circle-color': '#ffffff',
        'circle-stroke-width': 2,
        'circle-stroke-color': '#1e4d7a',
      },
    });

    map.off('mouseenter', 'arcs-line', mapLayerEvents.arcEnter);
    map.off('mouseleave', 'arcs-line', mapLayerEvents.arcLeave);
    map.off('mouseenter', 'arcs-hit', mapLayerEvents.arcHitEnter);
    map.off('mousemove', 'arcs-hit', mapLayerEvents.arcHitMove);
    map.off('mouseleave', 'arcs-hit', mapLayerEvents.arcHitLeave);

    map.on('mouseenter', 'arcs-line', mapLayerEvents.arcEnter);
    map.on('mouseleave', 'arcs-line', mapLayerEvents.arcLeave);
    map.on('mouseenter', 'arcs-hit', mapLayerEvents.arcHitEnter);
    map.on('mousemove', 'arcs-hit', mapLayerEvents.arcHitMove);
    map.on('mouseleave', 'arcs-hit', mapLayerEvents.arcHitLeave);

    if (arrowLayerMounted) {
      ['arc-arrows-contrast', 'arc-arrows-color'].forEach((id) => {
        map.off('mouseenter', id, mapLayerEvents.arrowEnter);
        map.off('mouseleave', id, mapLayerEvents.arrowLeave);
        map.on('mouseenter', id, mapLayerEvents.arrowEnter);
        map.on('mouseleave', id, mapLayerEvents.arrowLeave);
      });
    }

    map.off('mouseenter', 'pins-inner', mapLayerEvents.pinEnter);
    map.off('mouseleave', 'pins-inner', mapLayerEvents.pinLeave);
    map.off('mouseenter', 'pins-outer', mapLayerEvents.pinEnter);
    map.off('mouseleave', 'pins-outer', mapLayerEvents.pinLeave);
    map.on('mouseenter', 'pins-inner', mapLayerEvents.pinEnter);
    map.on('mouseleave', 'pins-inner', mapLayerEvents.pinLeave);
    map.on('mouseenter', 'pins-outer', mapLayerEvents.pinEnter);
    map.on('mouseleave', 'pins-outer', mapLayerEvents.pinLeave);
  }

  map.on('load', () => {
    mapLoaded = true;
    loading.classList.remove('visible');

    map.dragRotate?.disable();
    map.touchZoomRotate?.disableRotation?.();
    map.touchPitch?.disable?.();

    mountDataLayers();
    refresh({ worldView: true });
  });

  themeToggle?.addEventListener('change', (e) => {
    const dark = e.target.checked;
    applyUiTheme(dark ? 'dark' : 'light');
    resetPopupState();
    map.setStyle(dark ? BASEMAP.dark : BASEMAP.light);
    map.once('idle', () => {
      map.dragRotate?.disable();
      map.touchZoomRotate?.disableRotation?.();
      map.touchPitch?.disable?.();
      mountDataLayers();
      refresh();
    });
  });

  function fitWorldView(duration = 0) {
    if (!mapLoaded) return;
    map.fitBounds(
      [
        [-172, -54],
        [172, 72],
      ],
      {
        padding: { top: 28, bottom: 28, left: 28, right: 28 },
        duration,
        maxZoom: 1.22,
      },
    );
  }

  function fitSelectionView(duration = 700) {
    if (!mapLoaded || selected.size < 2) return;
    const pts = [...selected]
      .map((k) => byKey.get(k))
      .filter(Boolean);
    if (!pts.length) return;
    const b = new maplibregl.LngLatBounds();
    pts.forEach((c) => b.extend([c.lon, c.lat]));
    map.fitBounds(b, { padding: 88, maxZoom: 3.6, duration });
  }

  document.getElementById('btn-world-view').onclick = () => {
    resetPopupState();
    fitWorldView(850);
  };
  document.getElementById('btn-focus-selection').onclick = () => {
    resetPopupState();
    fitSelectionView(850);
  };

  function getFilteredLinks() {
    if (selected.size < 2) return [];
    if (!(activePeriod?.year > 0 && activePeriod?.month > 0)) return [];
    return dataset.links.filter((L) => {
    // Hard exclude domestic self-reporting links.
    if (L.source_iso3 === L.target_iso3) return false;
      if (!selected.has(L.source_iso3) || !selected.has(L.target_iso3)) return false;
      if (L.year !== activePeriod.year || L.month !== activePeriod.month) return false;
      return true;
    });
  }

  /** @param {{ worldView?: boolean; fitSelection?: boolean; focusDuration?: number }} [opts] */
  function refresh(opts = {}) {
    const links = getFilteredLinks();
    const nLinks = links.length;

    const validSentiments = links
      .map((l) => Math.abs(Number(l.sentiment) || 0))
      .sort((a, b) => a - b);

    let maxAbsSentiment = 0.5;
    if (validSentiments.length > 0) {
      const p90Index = Math.floor(validSentiments.length * 0.9);
      maxAbsSentiment = Math.max(0.5, validSentiments[p90Index]);
    }

    // Log-normalized weight in [0,1] with a fixed lower anchor at 0.
    const validVolumes = links
      .map((l) => Number(l.news_volume) || 0)
      .filter((v) => v > 0);
    const maxVol = Math.max(...validVolumes, 1);
    const maxLog = Math.log1p(maxVol);

    function volumeWeight(link) {
      const v = Number(link.news_volume) || 0;
      return Math.max(0, Math.min(1, Math.log1p(v) / maxLog));
    }

    const features = links.map((L, idx) => {
      const a = byKey.get(L.source_iso3);
      const b = byKey.get(L.target_iso3);
      if (!a || !b) return null;
      const spread = arcSpreadForEdge(
        L.source_iso3,
        L.target_iso3,
        idx,
        nLinks,
      );
      const geometry = arcGeometry(a.lon, a.lat, b.lon, b.lat, spread);
      const s = Number(L.sentiment) || 0;
      const colorWeight = Math.max(-1, Math.min(1, s / maxAbsSentiment));
      return {
        id: L.id,
        type: 'Feature',
        properties: {
          id: L.id,
          sentiment: Number(L.sentiment) || 0,
          news_volume: L.news_volume,
          weight: volumeWeight(L),
          color_weight: colorWeight,
          sentiment_label: L.sentiment_label,
          mean_tone: L.mean_tone,
          source_country: L.source_country,
          reported_country: L.reported_country,
          source_iso3: L.source_iso3,
          target_iso3: L.target_iso3,
        },
        geometry,
      };
    }).filter(Boolean);

    const arrowFeatures = links.map((L, idx) => {
      const a = byKey.get(L.source_iso3);
      const b = byKey.get(L.target_iso3);
      if (!a || !b) return null;
      const spread = arcSpreadForEdge(
        L.source_iso3,
        L.target_iso3,
        idx,
        nLinks,
      );
      const [arrowLon, arrowLat] = arcPointAt(a.lon, a.lat, b.lon, b.lat, spread, 0.8);
      const bearing = arcBearingAt(a.lon, a.lat, b.lon, b.lat, spread, 0.8);
      const s = Number(L.sentiment) || 0;
      const colorWeight = Math.max(-1, Math.min(1, s / maxAbsSentiment));
      return {
        type: 'Feature',
        properties: {
          id: L.id,
          bearing,
          color_weight: colorWeight,
          mean_tone: L.mean_tone,
          news_volume: L.news_volume,
          source_country: L.source_country,
          reported_country: L.reported_country,
        },
        geometry: { type: 'Point', coordinates: [arrowLon, arrowLat] },
      };
    }).filter(Boolean);

    arcFeatureIds = features.map((f) => f.id);
    arcMetaById = new Map(features.map((f) => [f.id, {
      source_iso3: f.properties.source_iso3,
      target_iso3: f.properties.target_iso3,
    }]));

    const pinFeatures = [...selected].map((key) => {
      const c = byKey.get(key);
      if (!c) return null;
      return {
        type: 'Feature',
        properties: { name: c.name_zh, iso3: key },
        geometry: { type: 'Point', coordinates: [c.lon, c.lat] },
      };
    }).filter(Boolean);

    if (mapLoaded) {
      const arcSource = map.getSource('arcs');
      const arrowSource = map.getSource('arc-arrows');
      const pinSource = map.getSource('pins');
      if (arcSource && arrowSource && pinSource) {
        arcSource.setData({ type: 'FeatureCollection', features });
        arrowSource.setData({ type: 'FeatureCollection', features: arrowFeatures });
        pinSource.setData({ type: 'FeatureCollection', features: pinFeatures });

        // Width maps directly from precomputed weight [0,1].
        map.setPaintProperty('arcs-line', 'line-width', [
          'interpolate',
          ['linear'],
          ['get', 'weight'],
          0,
          1.5,
          1,
          14,
        ]);

        // Opacity: hover=1, dimmed=0.07, otherwise weight-based interpolation.
        map.setPaintProperty('arcs-line', 'line-opacity', [
          'case',
          ['boolean', ['feature-state', 'hover'], false], 1,
          ['boolean', ['feature-state', 'dimmed'], false], 0.07,
          ['interpolate', ['linear'], ['get', 'weight'], 0, 0.25, 1, 0.85],
        ]);

        map.setPaintProperty('arcs-line', 'line-color', [
          'interpolate',
          ['linear'],
          ['get', 'color_weight'],
          -1,
          '#1e3a8a',
          -0.5,
          '#3b82f6',
          -0.15,
          '#93c5fd',
          0,
          '#d1d5db',
          0.15,
          '#fca5a5',
          0.5,
          '#ef4444',
          1,
          '#7f1d1d',
        ]);

        const colorStops = [
          'interpolate',
          ['linear'],
          ['get', 'color_weight'],
          -1, '#1e3a8a',
          -0.5, '#3b82f6',
          -0.15, '#93c5fd',
          0, '#d1d5db',
          0.15, '#fca5a5',
          0.5, '#ef4444',
          1, '#7f1d1d',
        ];
        map.setPaintProperty('arcs-line-highlight', 'line-color', colorStops);
        if (arrowLayerMounted) {
          map.setPaintProperty('arc-arrows-color', 'icon-color', colorStops);
        }
        clearArcFeatureState();
      }

      if (opts.worldView) {
        fitWorldView(0);
      } else if (opts.fitSelection) {
        fitSelectionView(opts.focusDuration ?? 650);
      }
    }

    renderChips();
    renderHint(links.length);
    renderTable(links);
  }

  function renderHint(nLinks) {
    const hint = document.getElementById('selection-hint');
    if (selected.size < 2) {
      hint.innerHTML = `Select at least <strong>two</strong> countries to show sentiment links.`;
    } else if (nLinks === 0) {
      hint.innerHTML = `No GKG links between the current selection — try adding countries or another combination.`;
    } else {
      hint.innerHTML = `<strong>${nLinks}</strong> link(s); hover an arc for details.`;
    }
  }

  function renderChips() {
    const box = document.getElementById('chips');
    box.replaceChildren();
    [...selected]
      .sort()
      .forEach((key) => {
        const c = byKey.get(key);
        const chip = el(`
          <span class="chip">${c?.name_zh ?? key}
            <button type="button" aria-label="Remove ${key}">×</button>
          </span>
        `);
        chip.querySelector('button').onclick = () => {
          selected.delete(key);
          syncCheckboxes();
          refresh();
        };
        box.appendChild(chip);
      });
  }

  const searchInput = document.getElementById('country-search');
  const listEl = document.getElementById('country-list');

  function syncCheckboxes() {
    listEl.querySelectorAll('.country-item').forEach((row) => {
      const key = row.dataset.iso;
      row.classList.toggle('selected', selected.has(key));
      const cb = row.querySelector('input');
      if (cb) cb.checked = selected.has(key);
    });
  }

  function renderCountryList(filter = '') {
    const q = filter.trim().toLowerCase();
    listEl.replaceChildren();
    dataset.countries
      .filter(
        (c) =>
          !q ||
          c.name_zh.toLowerCase().includes(q) ||
          c.iso2.toLowerCase().includes(q) ||
          c.iso3.toLowerCase().includes(q),
      )
      .sort((a, b) => a.name_zh.localeCompare(b.name_zh, 'en'))
      .forEach((c) => {
        const row = el(`
          <label class="country-item" data-iso="${c.iso3}">
            <input type="checkbox" ${selected.has(c.iso3) ? 'checked' : ''} />
            <span class="iso">${c.iso3}</span>
            <span class="name">${c.name_zh}</span>
          </label>
        `);
        row.addEventListener('change', (ev) => {
          const t = ev.target;
          if (t instanceof HTMLInputElement) {
            if (t.checked) selected.add(c.iso3);
            else selected.delete(c.iso3);
            row.classList.toggle('selected', t.checked);
            refresh();
          }
        });
        listEl.appendChild(row);
      });
  }

  searchInput.addEventListener('input', () => renderCountryList(searchInput.value));

  document.getElementById('btn-clear').onclick = () => {
    selected.clear();
    syncCheckboxes();
    renderCountryList(searchInput.value);
    refresh();
  };

  document.getElementById('btn-all').onclick = () => {
    dataset.countries.forEach((c) => selected.add(c.iso3));
    syncCheckboxes();
    refresh();
  };

  document.getElementById('toggle-table').addEventListener('change', (e) => {
    const on = e.target.checked;
    document.getElementById('table-section').classList.toggle('hidden', !on);
  });

  function sortedLinks(links) {
    const arr = [...links];
    const mul = sortDir;
    arr.sort((a, b) => {
      if (sortKey === 'volume') return mul * (a.news_volume - b.news_volume);
      if (sortKey === 'sentiment')
        return mul * (a.mean_tone - b.mean_tone);
      if (sortKey === 'source')
        return mul * a.source_country.localeCompare(b.source_country, 'en');
      return mul * a.reported_country.localeCompare(b.reported_country, 'en');
    });
    return arr;
  }

  function renderTable(links) {
    const body = document.getElementById('table-body');
    const meta = document.getElementById('table-meta');
    meta.textContent =
      selected.size < 2
        ? 'Select at least two countries to show the table.'
        : `${links.length} row(s) · click a column header to sort`;

    body.replaceChildren();
    sortedLinks(links).forEach((L) => {
      const tr = document.createElement('tr');
      const col = sentimentColor(L.sentiment);
      tr.innerHTML = `
        <td>${L.source_country}</td>
        <td>${L.reported_country}</td>
        <td class="num">
          <span class="sentiment-cell">
            <span class="sentiment-dot" style="color:${col};background:${col}"></span>
            ${Number(L.mean_tone).toFixed(3)}
          </span>
        </td>
        <td class="num">${L.news_volume}</td>
      `;
      body.appendChild(tr);
    });
  }

  const defaultSortTh = document.querySelector('.data-table th[data-sort="volume"]');
  if (defaultSortTh) {
    defaultSortTh.classList.add('sorted');
    const dsi = defaultSortTh.querySelector('.sort-ind');
    if (dsi) dsi.textContent = '↓';
  }

  document.querySelectorAll('.data-table th[data-sort]').forEach((th) => {
    th.addEventListener('click', () => {
      const key = th.getAttribute('data-sort');
      if (sortKey === key) sortDir *= -1;
      else {
        sortKey = key;
        sortDir = key === 'source' || key === 'target' ? 1 : -1;
      }
      document.querySelectorAll('.data-table th').forEach((h) => {
        h.classList.remove('sorted');
        const ind = h.querySelector('.sort-ind');
        if (ind) ind.textContent = '↕';
      });
      th.classList.add('sorted');
      const ind = th.querySelector('.sort-ind');
      if (ind) ind.textContent = sortDir < 0 ? '↓' : '↑';
      renderTable(getFilteredLinks());
    });
  });

  // ── Year-month selector ──────────────────────────────────────────────
  const periodSelect = document.getElementById('period-select');

  // Extract sorted unique year-month pairs from the dataset
  const periodSet = new Map();
  dataset.links.forEach((L) => {
    const key = `${L.year}-${String(L.month).padStart(2, '0')}`;
    if (!periodSet.has(key)) periodSet.set(key, { year: L.year, month: L.month });
  });
  const sortedPeriods = [...periodSet.entries()].sort(([a], [b]) => a.localeCompare(b));

  const MONTH_NAMES = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];

  sortedPeriods.forEach(([key, { year, month }]) => {
    const opt = document.createElement('option');
    opt.value = key;
    opt.textContent = `${year} · ${MONTH_NAMES[month - 1]}`;
    periodSelect.appendChild(opt);
  });

  if (sortedPeriods.length > 0) {
    const [firstKey, firstPeriod] = sortedPeriods[0];
    activePeriod = firstPeriod;
    periodSelect.value = firstKey;
  } else {
    activePeriod = { year: 0, month: 0 };
  }

  periodSelect.addEventListener('change', () => {
    const val = periodSelect.value;
    activePeriod = periodSet.get(val) ?? activePeriod;
    refresh();
  });
  // ─────────────────────────────────────────────────────────────────────

  renderCountryList();
  syncCheckboxes();
  refresh();
}


main().catch((err) => {
  console.error(err);
  document.getElementById('app').innerHTML = `
    <div style="padding:2rem;font-family:system-ui;color:#1c2433;background:#e8eaee;min-height:100vh;">
      <h1>Failed to load</h1>
      <p>${String(err.message)}</p>
      <p style="color:#5c6570">Run <code>npm run sync-data</code> in <code>web/</code> and ensure <code>public/data/viz_dataset.json</code> exists.</p>
    </div>
  `;
});
