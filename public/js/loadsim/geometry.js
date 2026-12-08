// ===== 模擬裝板：3D 幾何判定（6 方向 / 重疊 / Contour 輪廓 / 支撐）=====
// 座標系（單位 cm）：
//   X = 板長方向 0 → baseL（0 = 板前端）
//   Z = 板寬方向 -baseW/2 → +baseW/2（左右對稱）
//   Y = 高度 0 → height
// Contour 以兩個剖面多邊形描述（凸多邊形，逆時針）：
//   profileZ：u = z, v = y（寬 × 高剖面，主要收角在此）
//   profileX：u = x, v = y（長 × 高剖面，前/後端斜切）
// 兩者的交集即為可用空間。
export const LOADSIM_EPS = 0.01;        // 0.1 mm 容差
export const LOADSIM_SUPPORT_EPS = 0.5; // 支撐判定容差 5 mm

// ===== 6 種軸向擺法（涵蓋所有 90° 旋轉後不重複的擺法）=====
// dims：{ l = 長(X)、w = 寬(Z)、h = 高(Y) }（依使用者輸入的原始方向）
export function loadsimOrientations(dims) {
  const { l, w, h } = dims;
  return [
    { x: l, y: h, z: w, label: '正放' },
    { x: w, y: h, z: l, label: '水平轉 90°' },
    { x: l, y: w, z: h, label: '側倒' },
    { x: h, y: w, z: l, label: '側倒＋轉 90°' },
    { x: w, y: l, z: h, label: '前倒' },
    { x: h, y: l, z: w, label: '前倒＋轉 90°' }
  ];
}

export function loadsimOrientCount() { return 6; }

// 「不可以 up-side-down」允許的方向：只有「正放」與「水平轉 90°」。
// 索引 2、3（側倒）與 4、5（前倒）都會讓貨物原本的高度軸變成水平 → 一律視為倒置。
export const LOADSIM_FLAT_ORIENTS = [0, 1];

// 這個方向是否「貼平」（正放／水平轉 90°）
export function loadsimIsFlatOrient(orient) {
  const count = loadsimOrientCount();
  const idx = ((Math.round(Number(orient) || 0) % count) + count) % count;
  return LOADSIM_FLAT_ORIENTS.includes(idx);
}

// 下一個旋轉方向。flatOnly=true（此件不可以倒置）：
//   正放 ⇄ 水平轉 90°（貼著板面順時針轉 90°）；
//   本來是側倒／前倒 → 先轉回正放（把原高度軸轉回向上）。
export function loadsimNextOrient(item, flatOnly) {
  const count = loadsimOrientCount();
  const idx = ((Math.round(Number(item && item.orient) || 0) % count) + count) % count;
  if (!flatOnly) return (idx + 1) % count;
  const pos = LOADSIM_FLAT_ORIENTS.indexOf(idx);
  if (pos < 0) return LOADSIM_FLAT_ORIENTS[0];
  return LOADSIM_FLAT_ORIENTS[(pos + 1) % LOADSIM_FLAT_ORIENTS.length];
}

// 目前方向的三軸尺寸
export function loadsimDimsOf(item) {
  const list = loadsimOrientations(item.dims);
  const idx = ((item.orient % list.length) + list.length) % list.length;
  return list[idx];
}

// 目前方向的名稱（給 tooltip 用）
export function loadsimOrientLabel(item) {
  const list = loadsimOrientations(item.dims);
  const idx = ((item.orient % list.length) + list.length) % list.length;
  return list[idx].label;
}

// 貨物在空間中的包圍盒（x/y/z 都是「最小角」座標）
export function loadsimExtents(item) {
  const d = loadsimDimsOf(item);
  return {
    x0: item.x, x1: item.x + d.x,
    y0: item.y, y1: item.y + d.y,
    z0: item.z, z1: item.z + d.z
  };
}

export function loadsimRectsOverlap(a, b, eps = LOADSIM_EPS) {
  return a.x0 < b.x1 - eps && b.x0 < a.x1 - eps &&
    a.y0 < b.y1 - eps && b.y0 < a.y1 - eps &&
    a.z0 < b.z1 - eps && b.z0 < a.z1 - eps;
}

// ===== 多邊形工具 =====
export function loadsimPolyArea(poly) {
  let area = 0;
  for (let i = 0; i < poly.length; i++) {
    const [u1, v1] = poly[i];
    const [u2, v2] = poly[(i + 1) % poly.length];
    area += u1 * v2 - u2 * v1;
  }
  return area / 2;
}

// 統一成逆時針（面積 > 0）
export function loadsimEnsureCcw(poly) {
  const points = (Array.isArray(poly) ? poly : [])
    .filter(p => Array.isArray(p) && p.length >= 2 && isFinite(Number(p[0])) && isFinite(Number(p[1])))
    .map(p => [Number(p[0]), Number(p[1])]);
  if (points.length < 3) return [];
  return loadsimPolyArea(points) < 0 ? points.slice().reverse() : points;
}

export function loadsimPolyBounds(poly) {
  const bounds = { u0: Infinity, u1: -Infinity, v0: Infinity, v1: -Infinity };
  poly.forEach(([u, v]) => {
    if (u < bounds.u0) bounds.u0 = u;
    if (u > bounds.u1) bounds.u1 = u;
    if (v < bounds.v0) bounds.v0 = v;
    if (v > bounds.v1) bounds.v1 = v;
  });
  return bounds;
}

// 方位名稱門檻：表面與「水平面」或「垂直面」的夾角 ≤ 20°（法向量 |cos| ≥ 0.94）
// 才叫「上方／底部」「前端／後端」「左側／右側」，更斜的一律算上／下斜角。
// 舊門檻 0.8（≈37°）會讓 36° 左右的斜切（Q9-01 的 30"×22"、ZA 的 48"×35"）被標成
// 「上方」，出界訊息就變成「上方超出 xx cm」（其實是撞斜切）；61° 的 ZB 斜切
// （15.5"×29"）則被標成「前端／後端」。
const LOADSIM_FLAT_NORMAL_COS = 0.94;

// 由外向法向量決定人類可讀的方位名稱
// axis：'z' → 左側/右側；'x' → 前端/後端
function loadsimPlaneLabel(nx, ny, axis) {
  const ox = -nx; // 外向法向量
  const oy = -ny;
  if (Math.abs(oy) > LOADSIM_FLAT_NORMAL_COS) return oy > 0 ? '上方' : '底部';
  if (Math.abs(ox) > LOADSIM_FLAT_NORMAL_COS) {
    if (axis === 'x') return ox > 0 ? '後端' : '前端';
    return ox > 0 ? '右側' : '左側';
  }
  const vertical = oy > 0 ? '上' : '下';
  if (axis === 'x') return `${ox > 0 ? '後' : '前'}${vertical}斜角`;
  return `${ox > 0 ? '右' : '左'}${vertical}斜角`;
}

// 多邊形是否為凸（逆時針）：只要有一個凹角就回傳 false
// 用途：凹多邊形（例如 A1 的階梯剖面）不能只用「所有邊的半平面交集」判定，
//       因為半平面交集等於凸包，會把凹角外側的空間誤判成可用。
export function loadsimPolyIsConvex(poly) {
  const pts = loadsimEnsureCcw(poly);
  if (pts.length < 3) return false;
  for (let i = 0; i < pts.length; i++) {
    const [u1, v1] = pts[i];
    const [u2, v2] = pts[(i + 1) % pts.length];
    const [u3, v3] = pts[(i + 2) % pts.length];
    const cross = (u2 - u1) * (v3 - v2) - (v2 - v1) * (u3 - u2);
    if (cross < -1e-9) return false;
  }
  return true;
}

// 點是否在多邊形內（射線法；落在邊上／頂點上視為「在內」）
export function loadsimPointInPolygon(u, v, poly) {
  const pts = Array.isArray(poly) ? poly : [];
  if (pts.length < 3) return false;

  // 先判邊界（含端點）：凹多邊形的轉角處常剛好落在線上
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const [ui, vi] = pts[i];
    const [uj, vj] = pts[j];
    const ex = ui - uj;
    const ey = vi - vj;
    const len = Math.hypot(ex, ey);
    if (len < LOADSIM_EPS) continue;
    const dist = Math.abs(ex * (v - vj) - ey * (u - uj)) / len;
    const t = ((u - uj) * ex + (v - vj) * ey) / (len * len);
    if (dist <= LOADSIM_EPS && t >= -1e-9 && t <= 1 + 1e-9) return true;
  }

  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const [ui, vi] = pts[i];
    const [uj, vj] = pts[j];
    if ((vi > v) !== (vj > v) && u < ((uj - ui) * (v - vi)) / (vj - vi) + ui) {
      inside = !inside;
    }
  }
  return inside;
}

// 建立半平面（逆時針多邊形：內側在行進方向左側 → 內側滿足 dot(p, n) >= c）
// 回傳的陣列另外掛上 .poly（原始逆時針多邊形），讓 loadsimTestRectInPolygon
// 能判斷凹角（凹多邊形需要「真正的點在多邊形內」而不是只有半平面）。
export function loadsimBuildPlanes(poly, axis) {
  const ccw = loadsimEnsureCcw(poly);
  const planes = [];
  for (let i = 0; i < ccw.length; i++) {
    const [u1, v1] = ccw[i];
    const [u2, v2] = ccw[(i + 1) % ccw.length];
    const du = u2 - u1;
    const dv = v2 - v1;
    const len = Math.hypot(du, dv);
    if (len < LOADSIM_EPS) continue;
    const nx = -dv / len;
    const ny = du / len;
    planes.push({
      u1, v1, u2, v2,
      nx, ny,
      c: u1 * nx + v1 * ny,
      label: loadsimPlaneLabel(nx, ny, axis),
      axis
    });
  }
  planes.poly = ccw;
  return planes;
}

// 矩形（u0,v0)-(u1,v1) 是否完全落在多邊形內；並回報每個方位超出多少
export function loadsimTestRectInPolygon(u0, v0, u1, v1, planes) {
  const corners = [[u0, v0], [u1, v0], [u1, v1], [u0, v1]];
  // 凹多邊形（A1 的階梯）：半平面交集＝凸包，凹角外側的半平面會把「合法位置」判成出界，
  // 因此只有「真的落在多邊形外的角」才算超出。
  const poly = planes && Array.isArray(planes.poly) ? planes.poly : null;
  const concave = poly ? !loadsimPolyIsConvex(poly) : false;
  const overflows = [];
  let fit = true;
  let worst = 0;
  for (const plane of planes) {
    let maxPen = -Infinity;
    let genuine = false;
    for (const [u, v] of corners) {
      const pen = plane.c - (u * plane.nx + v * plane.ny);
      if (pen > maxPen) maxPen = pen;
      if (pen > LOADSIM_EPS && (!concave || !loadsimPointInPolygon(u, v, poly))) genuine = true;
    }
    if (maxPen > LOADSIM_EPS && genuine) {
      fit = false;
      overflows.push({ label: plane.label, amount: maxPen, plane });
      if (maxPen > worst) worst = maxPen;
    }
  }
  return { fit, overflows, worst };
}

// ===== 超出輪廓的多邊形裁切 =====
// 取「矩形 ∩ 該邊外側」的區域（外側＝dot(p, n) < c）；回傳多邊形（可能為空）
export function loadsimClipRectOutside(rect, plane) {
  const signed = p => p[0] * plane.nx + p[1] * plane.ny - plane.c;
  const isOutside = p => signed(p) <= 1e-9;
  const out = [];
  for (let i = 0; i < rect.length; i++) {
    const a = rect[i];
    const b = rect[(i + 1) % rect.length];
    const aOut = isOutside(a);
    const bOut = isOutside(b);
    if (aOut) out.push(a);
    if (aOut !== bOut) {
      const sa = signed(a);
      const sb = signed(b);
      const t = sa / (sa - sb);
      out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
    }
  }
  return out;
}

// ===== 「界的那一條邊」=====
// 出界標籤要能連到「被跨越的輪廓邊」，所以算出「貨物剖面 ∩ 該超出平面」的線段：
//   plane.axis === 'z' → 剖面 (u = z, v = y)；axis === 'x' → 剖面 (u = x, v = y)
// 回傳 { a: [u, v], b: [u, v] }（若只碰到一點，a 與 b 相同）
export function loadsimOverflowBoundary(ext, entry) {
  const plane = entry && entry.plane;
  if (!plane || !ext) return null;
  const isZ = plane.axis === 'z';
  const u0 = isZ ? ext.z0 : ext.x0;
  const u1 = isZ ? ext.z1 : ext.x1;
  const corners = [[u0, ext.y0], [u1, ext.y0], [u1, ext.y1], [u0, ext.y1]];
  const signed = ([u, v]) => u * plane.nx + v * plane.ny - plane.c;
  const eps = 1e-6;
  const points = [];
  for (let i = 0; i < corners.length; i++) {
    const a = corners[i];
    const b = corners[(i + 1) % corners.length];
    const sa = signed(a);
    const sb = signed(b);
    if (Math.abs(sa) <= eps) points.push(a);
    if ((sa > eps && sb < -eps) || (sa < -eps && sb > eps)) {
      const t = sa / (sa - sb);
      points.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
    }
  }
  if (!points.length) {
    // 沒有交點（理論上不會發生）：退回最貼近平面的一個角
    let best = corners[0];
    let bestAbs = Infinity;
    corners.forEach(corner => {
      const d = Math.abs(signed(corner));
      if (d < bestAbs) { bestAbs = d; best = corner; }
    });
    return { a: best, b: best };
  }
  // 取距離最遠的兩點＝線段兩端
  let a = points[0];
  let b = points[0];
  let span = -1;
  for (let i = 0; i < points.length; i++) {
    for (let j = i + 1; j < points.length; j++) {
      const d = Math.hypot(points[i][0] - points[j][0], points[i][1] - points[j][1]);
      if (d > span) { span = d; a = points[i]; b = points[j]; }
    }
  }
  return { a, b };
}

// 支撐面積門檻（0～1）：只有勾選「上貨需壓在下方貨物 X% 面積」時才套用比例；
// 取消勾選＝只要有支撐就算（門檻 0，但仍然要有接觸）。
export function loadsimSupportMinRatio(options = {}) {
  if (options.supportAreaEnabled === false) return 0;
  const pct = options.supportMinPct === undefined ? 50 : Number(options.supportMinPct);
  const value = isFinite(pct) ? pct : 50;
  return Math.max(0, Math.min(1, value / 100));
}

// 取得貨物「下方最高支撐面」的高度（地板 = 0）：3D 拖曳時用來自動疊放
// minRatio > 0 時只會停在「支撐面積合格」的層，避免放上去又彈回；
// minRatio = 0 時停在「有接觸」的最高層（不是隨便一層）。
export function loadsimSupportHeight(ext, others, minRatio = 0) {
  const list = others || [];
  const min = Math.max(0, Math.min(1, Number(minRatio) || 0));
  const height = Math.max(0, ext.y1 - ext.y0);

  // 候選層＝地板 + 所有「水平有重疊」的貨物頂面
  const levels = [0];
  list.forEach(other => {
    const e = loadsimExtents(other);
    const overlapX = Math.min(e.x1, ext.x1) - Math.max(e.x0, ext.x0);
    const overlapZ = Math.min(e.z1, ext.z1) - Math.max(e.z0, ext.z0);
    if (overlapX > LOADSIM_SUPPORT_EPS && overlapZ > LOADSIM_SUPPORT_EPS && e.y1 > 0) {
      levels.push(Math.round(e.y1 * 100) / 100);
    }
  });
  const sorted = [...new Set(levels)].sort((a, b) => b - a);

  for (const y of sorted) {
    if (y <= LOADSIM_EPS) return 0; // 地板
    const shifted = { x0: ext.x0, x1: ext.x1, y0: y, y1: y + height, z0: ext.z0, z1: ext.z1 };
    const ratio = loadsimSupportRatio(shifted, list);
    if (ratio > 1e-9 && ratio >= min - 1e-9) return y;
  }
  return 0;
}

// 貨物是否「有東西頂住」（貼地或有其他貨物頂面支撐）
// minRatio：上層貨物底面至少要有多少比例面積落在下層貨物頂面（0 = 只要有接觸就算）
export function loadsimIsSupported(ext, others, minRatio = 0) {
  if (ext.y0 <= LOADSIM_EPS) return true;
  const ratio = loadsimSupportRatio(ext, others);
  if (ratio <= 0) return false;
  return ratio >= Math.max(0, Math.min(1, Number(minRatio) || 0)) - 1e-9;
}

// 支撐面積比例（0～1）：同一高度接觸的貨物頂面「聯集」面積 ÷ 上層貨物底面積
// 用途：避免只壓到一點點就往上疊（預設要求 >= 50%）。
export function loadsimSupportRatio(ext, others) {
  const baseW = ext.x1 - ext.x0;
  const baseD = ext.z1 - ext.z0;
  const baseArea = baseW * baseD;
  if (!(baseArea > 0)) return 0;

  const supports = [];
  (others || []).forEach(other => {
    const e = loadsimExtents(other);
    if (Math.abs(e.y1 - ext.y0) > LOADSIM_SUPPORT_EPS) return;
    const x0 = Math.max(e.x0, ext.x0);
    const x1 = Math.min(e.x1, ext.x1);
    const z0 = Math.max(e.z0, ext.z0);
    const z1 = Math.min(e.z1, ext.z1);
    if (x1 - x0 > LOADSIM_SUPPORT_EPS && z1 - z0 > LOADSIM_SUPPORT_EPS) {
      supports.push({ x0, x1, z0, z1 });
    }
  });
  if (!supports.length) return 0;

  // 用所有邊界切格，逐格判斷是否被支撐物覆蓋 → 重疊的支撐物不會重複計算面積
  const xs = new Set([ext.x0, ext.x1]);
  const zs = new Set([ext.z0, ext.z1]);
  supports.forEach(s => { xs.add(s.x0); xs.add(s.x1); zs.add(s.z0); zs.add(s.z1); });
  const xsList = [...xs].sort((a, b) => a - b);
  const zsList = [...zs].sort((a, b) => a - b);

  let covered = 0;
  for (let i = 0; i < xsList.length - 1; i++) {
    const dx = xsList[i + 1] - xsList[i];
    if (dx <= 0) continue;
    const cx = (xsList[i] + xsList[i + 1]) / 2;
    for (let j = 0; j < zsList.length - 1; j++) {
      const dz = zsList[j + 1] - zsList[j];
      if (dz <= 0) continue;
      const cz = (zsList[j] + zsList[j + 1]) / 2;
      if (supports.some(s => cx > s.x0 && cx < s.x1 && cz > s.z0 && cz < s.z1)) {
        covered += dx * dz;
      }
    }
  }
  return Math.min(1, covered / baseArea);
}

// ===== 板底 ring track（四邊的加強框）=====
// 最底層（貼地）的貨物不能壓在 ring track 上；第二層以上不受限制。
// 兩種板：厚板＝四邊內縮 3.5"(長向)／4"(寬向) → 內側可用 118" × 88"
//         薄板＝四邊內縮 2.5"(長向)／3"(寬向) → 內側可用 120" × 90"
export const LOADSIM_INCH_CM = 2.54;

export const LOADSIM_PLATE_TYPES = {
  thin: { key: 'thin', label: '薄板', innerLIn: 120, innerWIn: 90, insetXIn: 2.5, insetZIn: 3 },
  thick: { key: 'thick', label: '厚板', innerLIn: 118, innerWIn: 88, insetXIn: 3.5, insetZIn: 4 }
};

export const LOADSIM_DEFAULT_PLATE = 'thin';

export function loadsimPlateType(type) {
  return LOADSIM_PLATE_TYPES[type] ? type : LOADSIM_DEFAULT_PLATE;
}

export function loadsimPlateInfo(type) {
  return LOADSIM_PLATE_TYPES[loadsimPlateType(type)];
}

// ring track 內側（第一層可裝貨的範圍）：以「板面（貼地）」四邊往內縮
export function loadsimRingRect(spec, plateType) {
  const info = loadsimPlateInfo(plateType);
  const floorX0 = spec.floorX0 === undefined ? 0 : spec.floorX0;
  const floorX1 = spec.floorX1 === undefined ? spec.baseL : spec.floorX1;
  const floorZ0 = spec.floorZ0 === undefined ? -spec.baseW / 2 : spec.floorZ0;
  const floorZ1 = spec.floorZ1 === undefined ? spec.baseW / 2 : spec.floorZ1;
  const insetX = info.insetXIn * LOADSIM_INCH_CM;
  const insetZ = info.insetZIn * LOADSIM_INCH_CM;
  const x0 = floorX0 + insetX;
  const x1 = floorX1 - insetX;
  const z0 = floorZ0 + insetZ;
  const z1 = floorZ1 - insetZ;
  const base = { plateType: info.key, label: info.label, insetX, insetZ };
  // 板面比 ring track 還窄（罕見的縮小板型）→ 退化成整個板面
  if (x1 - x0 < 40 || z1 - z0 < 40) {
    return {
      ...base, x0: floorX0, x1: floorX1, z0: floorZ0, z1: floorZ1,
      insetX: 0, insetZ: 0, widthCm: floorX1 - floorX0, depthCm: floorZ1 - floorZ0, disabled: true
    };
  }
  return { ...base, x0, x1, z0, z1, widthCm: x1 - x0, depthCm: z1 - z0 };
}

// 貨物底面壓到多少 ring track（cm）：0 = 完全在內框裡（第一層才需要檢查）
export function loadsimRingOverlap(ext, ring) {
  if (!ring || ring.disabled) return 0;
  const dx = Math.max(0, ring.x0 - ext.x0, ext.x1 - ring.x1);
  const dz = Math.max(0, ring.z0 - ext.z0, ext.z1 - ring.z1);
  return Math.max(dx, dz);
}

// 貨物底面「壓在 ring track 上」的區塊（最多 4 條，已裁在板面內）：
// 3D／2D 都用它把被壓到的 ring 帶畫成紅色斜線（跟超出輪廓同一套提示）。
export function loadsimRingHitRects(ext, spec) {
  const ring = spec && spec.ringRect;
  if (!ring || ring.disabled) return [];
  const floorX0 = spec.floorX0 === undefined ? 0 : spec.floorX0;
  const floorX1 = spec.floorX1 === undefined ? spec.baseL : spec.floorX1;
  const floorZ0 = spec.floorZ0 === undefined ? -spec.baseW / 2 : spec.floorZ0;
  const floorZ1 = spec.floorZ1 === undefined ? spec.baseW / 2 : spec.floorZ1;
  const clip = (a, b, lo, hi) => [Math.max(a, lo), Math.min(b, hi)];
  const rects = [];
  const push = (x0, x1, z0, z1) => {
    if (x1 - x0 > LOADSIM_EPS && z1 - z0 > LOADSIM_EPS) rects.push({ x0, x1, z0, z1 });
  };
  // 前端 / 後端（x 方向）的 ring 帶
  const [cz0, cz1] = clip(ext.z0, ext.z1, Math.max(ring.z0, floorZ0), Math.min(ring.z1, floorZ1));
  push(Math.max(ext.x0, floorX0), Math.min(ext.x1, ring.x0), cz0, cz1);
  push(Math.max(ext.x0, ring.x1), Math.min(ext.x1, floorX1), cz0, cz1);
  // 左側 / 右側（z 方向）的 ring 帶
  const [cx0, cx1] = clip(ext.x0, ext.x1, Math.max(ring.x0, floorX0), Math.min(ring.x1, floorX1));
  push(cx0, cx1, Math.max(ext.z0, floorZ0), Math.min(ext.z1, ring.z0));
  push(cx0, cx1, Math.max(ext.z0, ring.z1), Math.min(ext.z1, floorZ1));
  return rects;
}

// 輪廓（剖面多邊形）的最大範圍：外擴型板型（H2/H3/H4/W2）的輪廓比板面大，
// 拖曳範圍要以輪廓為基準，第二層以上的貨物才推得到 OVERHANG 區。
export function loadsimContourBounds(spec) {
  const spanOf = (poly, fallback0, fallback1) => {
    if (!Array.isArray(poly) || !poly.length) return [fallback0, fallback1];
    const us = poly.map(point => point[0]);
    return [Math.min(...us), Math.max(...us)];
  };
  const [x0, x1] = spanOf(spec.profileX, 0, spec.baseL);
  const [z0, z1] = spanOf(spec.profileZ, -spec.baseW / 2, spec.baseW / 2);
  return { x0, x1, z0, z1 };
}

// ===== 單一貨物的完整合法性檢查 =====
// 回傳 { ok, fits, overlaps, overflows, supported, supportRatio, overhangMax, onRing }
export function loadsimEvaluatePlacement(item, spec, others, options = {}) {
  const allowOverhang = !!options.allowOverhang;
  const requireSupport = options.requireSupport !== false;
  // 上貨需壓在下方貨物上的最低面積比例（勾選「X% 面積」才有；取消勾選＝有接觸即可）
  const supportMin = loadsimSupportMinRatio(options);
  const ext = loadsimExtents(item);

  const zy = loadsimTestRectInPolygon(ext.z0, ext.y0, ext.z1, ext.y1, spec.planesZ);
  const xy = loadsimTestRectInPolygon(ext.x0, ext.y0, ext.x1, ext.y1, spec.planesX);
  const overflows = [...zy.overflows, ...xy.overflows];
  const overlaps = (others || []).filter(other => loadsimRectsOverlap(ext, loadsimExtents(other)));
  const supportRatio = ext.y0 <= LOADSIM_EPS ? 1 : loadsimSupportRatio(ext, others || []);
  // supportMin = 0（沒勾面積比例）時仍要求「有接觸」（ratio > 0），不是完全不管支撐
  const supported = !requireSupport ||
    (supportMin > 0 ? supportRatio >= supportMin - 1e-9 : supportRatio > 1e-9);
  const fits = zy.fit && xy.fit;
  const overhangMax = overflows.reduce((max, o) => Math.max(max, o.amount), 0);
  // 板底 ring track：只有「最底層（貼地）」會被檢查，第二層以上完全不限制。
  // 與「超出輪廓」同一套處理：預設 **允許但標紅＋標示壓到多少**，
  // 只有嚴格模式（allowOverhang === false）才真的擋下來。
  const ringOverlap = ext.y0 <= LOADSIM_EPS ? loadsimRingOverlap(ext, spec.ringRect) : 0;
  const onRing = ringOverlap > LOADSIM_EPS;
  const ringBlocked = onRing && !allowOverhang;

  return {
    ext,
    fits,
    overlaps,
    overflows,
    supported,
    supportRatio,
    supportMin,
    overhangMax,
    onRing,
    ringBlocked,
    ringOverlap,
    ring: spec.ringRect || null,
    ok: overlaps.length === 0 && supported && (fits || allowOverhang) && !ringBlocked
  };
}

// 不合法的原因（給提示文字，cm 由呼叫端轉單位）
export function loadsimPlacementReason(report, options = {}) {
  if (!report) return '';
  if (report.overlaps.length) return '與其他貨物重疊';
  if (report.ringBlocked) {
    const ring = report.ring;
    const dims = ring && ring.widthCm && ring.depthCm
      ? `（${ring.label || ''}第一層可用 ${ring.widthCm.toFixed(0)} × ${ring.depthCm.toFixed(0)} cm）`
      : '';
    return `第一層不可壓在板底 ring track 上${dims}：請往內移，或先鋪一層底板再疊上去`;
  }
  if (!report.supported) {
    const need = Math.round((report.supportMin === undefined ? 0.5 : report.supportMin) * 100);
    if (need <= 0) return '下方沒有支撐（不可懸空）：請移到板上或疊在其他貨物上';
    const ratio = Math.round((report.supportRatio || 0) * 100);
    return `下方支撐面積只有 ${ratio}%（需 ≥ ${need}%）：請往內移，或先鋪一層底`;
  }
  if (!report.fits && !options.allowOverhang) {
    const list = report.overflows
      .slice()
      .sort((a, b) => b.amount - a.amount)
      .slice(0, 2)
      .map(o => `${o.label} ${o.amount.toFixed(1)}cm`);
    return `超出 Contour 輪廓（${list.join('、')}）`;
  }
  return '';
}

// 把貨物夾在「板面（貼地）」範圍內（**嚴格**：完全不能超出板面）
// 注意：外擴型板型（H2/H3/H4/W2）的輪廓比板面大，貼地仍以板面為準。
// 拖曳／方向鍵請用下面的 loadsimClampToMoveArea()（板面再外 40cm，才騎得出板邊）。
export function loadsimClampToBase(item, spec) {
  const d = loadsimDimsOf(item);
  const floorX0 = spec.floorX0 === undefined ? 0 : spec.floorX0;
  const floorX1 = spec.floorX1 === undefined ? spec.baseL : spec.floorX1;
  const floorZ0 = spec.floorZ0 === undefined ? -spec.baseW / 2 : spec.floorZ0;
  const floorZ1 = spec.floorZ1 === undefined ? spec.baseW / 2 : spec.floorZ1;
  const maxX = Math.max(floorX0, floorX1 - d.x);
  const maxZ = Math.max(floorZ0, floorZ1 - d.z);
  item.x = Math.min(Math.max(item.x, floorX0), maxX);
  item.z = Math.min(Math.max(item.z, floorZ0), maxZ);
  item.y = Math.max(item.y, 0);
  return item;
}

// ===== 可移動範圍（滑鼠拖曳與方向鍵共用）=====
// 基準＝「板面（貼地）」與「輪廓」兩者較大者，再往外 MARGIN 公分：
// 外擴型板型（H2/H3/H4/W2）的輪廓比板面大 → 疊高後的貨物才推得到 OVERHANG 區；
// 一般板型輪廓＝板面，行為與以前相同（可以騎出板邊 40cm）。
// 滑鼠拖曳另外會把 X / Z 再放寬到暫存區（extraMaxX / extraMaxZ）。
export const LOADSIM_MOVE_MARGIN_CM = 40;

export function loadsimClampToMoveArea(item, spec, margin = LOADSIM_MOVE_MARGIN_CM, extraMaxX = null, extraMaxZ = null) {
  const d = loadsimDimsOf(item);
  const floorX0 = spec.floorX0 === undefined ? 0 : spec.floorX0;
  const floorX1 = spec.floorX1 === undefined ? spec.baseL : spec.floorX1;
  const floorZ0 = spec.floorZ0 === undefined ? -spec.baseW / 2 : spec.floorZ0;
  const floorZ1 = spec.floorZ1 === undefined ? spec.baseW / 2 : spec.floorZ1;
  const outer = loadsimContourBounds(spec);
  const minX = Math.min(floorX0, outer.x0) - margin;
  const minZ = Math.min(floorZ0, outer.z0) - margin;
  const baseMaxX = Math.max(floorX1, outer.x1) - d.x + margin;
  const baseMaxZ = Math.max(floorZ1, outer.z1) - d.z + margin;
  const maxX = Math.max(baseMaxX, extraMaxX === null ? -Infinity : extraMaxX);
  const maxZ = Math.max(baseMaxZ, extraMaxZ === null ? -Infinity : extraMaxZ);
  item.x = Math.min(Math.max(item.x, minX), maxX);
  item.z = Math.min(Math.max(item.z, minZ), maxZ);
  item.y = Math.min(Math.max(item.y, 0), Math.max(0, spec.heightCm - d.y + margin));
  return item;
}

// ===== 暫存區（把貨物暫時拖出 Contour 放著）=====
// 三個暫存區（都貼地 y = 0）：
//   ① 板子「後方（+X）」：x = baseL + gap 起、深度 260cm、寬度同板寬
//   ② 板子「前方（+Z，靠觀察者）」：z = baseW/2 + gap 起、深度 220cm、長度同板長
//   ③ ① 與 ② 的延伸重疊角落（板後 × 板前的斜角空地）：x、z 各自從兩區起點開始
// 貨物拖進任一個 → item.staged = true（不在板上：不計重量、不做輪廓／重疊／ring 判定）。
//
// 面積（2026-11 依需求「3 個暫存區面積增加一倍」）：
//   寬度／長度維持「同板面」（否則 ① 會壓到 ②），所以面積加倍＝深度 ×2。
//   ① = 板寬 × 260cm、② = 板長 × 220cm（都是原面積的 2 倍）；
//   ③ 同時沿用 ① 的 X 深度與 ② 的 Z 深度（兩邊都加倍）→ 面積為原本的 4 倍。
//   要再調整大小只改 LOADSIM_STAGE_AREA_SCALE 即可（1 = 還原原本尺寸）。
export const LOADSIM_STAGE_GAP_CM = 30;          // ① 與板子（輪廓）之間的間隔
export const LOADSIM_STAGE_BASE_DEPTH_CM = 130;  // ① 原始深度（沿 X）
export const LOADSIM_STAGE2_GAP_CM = 30;         // ② 與板子（輪廓）之間的間隔
export const LOADSIM_STAGE2_BASE_DEPTH_CM = 110; // ② 原始深度（沿 Z）
export const LOADSIM_STAGE_AREA_SCALE = 2;       // 面積倍率（2 = 面積增加一倍）
export const LOADSIM_STAGE_DEPTH_CM = LOADSIM_STAGE_BASE_DEPTH_CM * LOADSIM_STAGE_AREA_SCALE;   // ① 暫存區深度（沿 X）＝260
export const LOADSIM_STAGE2_DEPTH_CM = LOADSIM_STAGE2_BASE_DEPTH_CM * LOADSIM_STAGE_AREA_SCALE; // ② 暫存區深度（沿 Z）＝220

export function loadsimStageRect(spec) {
  const x0 = spec.baseL + LOADSIM_STAGE_GAP_CM;
  return {
    id: 'back',
    label: '暫存區①',
    x0,
    x1: x0 + LOADSIM_STAGE_DEPTH_CM,
    z0: -spec.baseW / 2,
    z1: spec.baseW / 2,
    y: 0
  };
}

// 第二個暫存區：板子前方（+Z，靠近觀察者）；長度同板長、貼地
export function loadsimStageRect2(spec) {
  const z0 = spec.baseW / 2 + LOADSIM_STAGE2_GAP_CM;
  return {
    id: 'front',
    label: '暫存區②',
    x0: 0,
    x1: spec.baseL,
    z0,
    z1: z0 + LOADSIM_STAGE2_DEPTH_CM,
    y: 0
  };
}

// 第三個暫存區：①（板後 +X）與 ②（板前 +Z）延伸出去的重疊角落
export function loadsimStageRect3(spec) {
  const back = loadsimStageRect(spec);
  const front = loadsimStageRect2(spec);
  return {
    id: 'corner',
    label: '暫存區③',
    x0: back.x0,
    x1: back.x1,
    z0: front.z0,
    z1: front.z1,
    y: 0
  };
}

// 三個暫存區（① 板後方、② 板前方、③ 兩區延伸的重疊角落）
export function loadsimStageRects(spec) {
  return [loadsimStageRect(spec), loadsimStageRect2(spec), loadsimStageRect3(spec)];
}

// 貨物「中心」落在暫存區內（放開時用來決定算不算暫存）
export function loadsimInStage(ext, stage) {
  if (!stage) return false;
  const cx = (ext.x0 + ext.x1) / 2;
  const cz = (ext.z0 + ext.z1) / 2;
  return cx >= stage.x0 && cx <= stage.x1 && cz >= stage.z0 && cz <= stage.z1;
}

// 貨物中心落在哪一個暫存區（① 板後方 / ② 板前方）；都不在就回 null
export function loadsimStageAt(ext, spec) {
  const rects = loadsimStageRects(spec);
  for (let i = 0; i < rects.length; i++) {
    if (loadsimInStage(ext, rects[i])) return rects[i];
  }
  return null;
}

// 拖曳時允許的最大 X / Z：至少放寬到「可以整件放進暫存區」
export function loadsimStageMaxExtent(spec, dims) {
  const rects = loadsimStageRects(spec);
  return rects.reduce((acc, rect) => ({
    x: Math.max(acc.x, rect.x1 - dims.x),
    z: Math.max(acc.z, rect.z1 - dims.z)
  }), { x: -Infinity, z: -Infinity });
}

// 把貨物夾在暫存區內（貼地）
export function loadsimClampToStage(item, stage) {
  const d = loadsimDimsOf(item);
  const maxX = Math.max(stage.x0, stage.x1 - d.x);
  const maxZ = Math.max(stage.z0, stage.z1 - d.z);
  item.x = Math.min(Math.max(item.x, stage.x0), maxX);
  item.z = Math.min(Math.max(item.z, stage.z0), maxZ);
  item.y = 0;
  return item;
}

// ===== 共用暫存區（所有 ULD 共用同一組暫存位置）=====
// 暫存區的座標（①②③）是相對「目前這塊板型」的絕對 cm；不同 ULD 的板面大小可能差很多，
// 所以同一件暫存貨物要顯示在另一塊 ULD 時，必須依「在原本暫存區內的相對位置」換算到
// 那一塊的暫存區，否則會落到畫面外（看起來像貨物消失）。
// 回傳新的 { x, z }（貼地 y = 0；不改動傳入的 item）。
export function loadsimMapStagePosition(item, fromSpec, toSpec) {
  const d = loadsimDimsOf(item);
  const x = Number(item.x) || 0;
  const z = Number(item.z) || 0;
  const toRects = loadsimStageRects(toSpec);
  if (!toRects.length) return { x, z };
  const fromRects = loadsimStageRects(fromSpec || toSpec);
  const cx = x + d.x / 2;
  const cz = z + d.z / 2;

  // 來源暫存區＝中心落在哪一區；都不在（舊資料／中途改過板型）→ 取最近的
  let index = fromRects.findIndex(rect =>
    cx >= rect.x0 && cx <= rect.x1 && cz >= rect.z0 && cz <= rect.z1);
  if (index < 0) {
    let best = Infinity;
    fromRects.forEach((rect, i) => {
      const dx = Math.max(rect.x0 - cx, 0, cx - rect.x1);
      const dz = Math.max(rect.z0 - cz, 0, cz - rect.z1);
      const dist = dx * dx + dz * dz;
      if (dist < best) { best = dist; index = i; }
    });
  }
  if (index < 0) index = 0;
  const src = fromRects[index] || toRects[0];
  const dst = toRects[index] || toRects[0];
  const u = Math.max(0, Math.min(1, (cx - src.x0) / Math.max(1, src.x1 - src.x0)));
  const v = Math.max(0, Math.min(1, (cz - src.z0) / Math.max(1, src.z1 - src.z0)));
  const nextX = dst.x0 + u * (dst.x1 - dst.x0) - d.x / 2;
  const nextZ = dst.z0 + v * (dst.z1 - dst.z0) - d.z / 2;
  // 夾在目標暫存區內（貨物比暫存區大時置中），貨物一定看得到、也拖得動
  return {
    x: Math.min(Math.max(nextX, dst.x0), Math.max(dst.x0, dst.x1 - d.x)),
    z: Math.min(Math.max(nextZ, dst.z0), Math.max(dst.z0, dst.z1 - d.z))
  };
}
