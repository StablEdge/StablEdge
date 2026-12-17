/**
 * 远端控制 · 信号球：约 640 个点聚成一个缓缓自转的球，球心是「这台电脑」；表面散着 StablEdge 手机
 * 和已支持的 9 个 IM 渠道。正面的渠道射出一道彗星光束进球心，球心闪一下，再沿原路回一道主色光束。
 * 颜色只有灰和主色：手机和回执用主色，其余渠道和来信光束用灰。
 */
import {
  clamp,
  easeIn,
  easeInOut,
  easeOut,
  expoOut,
  lerp,
  pickRandom,
  rgba,
  seg,
  type IntroColors,
} from "../pageIntroMotion";
import type { IntroScene, SceneCtx } from "../useSceneLoop";

export interface RemoteLabels {
  phone: string;
  computer: string;
  /** 依次对应 `REMOTE_CHANNELS`。 */
  channels: readonly string[];
}

/** 已支持的渠道；规划中的一个都不放。lat / lon 单位：度。 */
export const REMOTE_CHANNELS = [
  { id: "lark", lat: 38, lon: 40 },
  { id: "dingtalk", lat: -12, lon: 75 },
  { id: "wecom", lat: -40, lon: 20 },
  { id: "wechat", lat: 5, lon: 125 },
  { id: "qq", lat: 50, lon: 170 },
  { id: "slack", lat: -25, lon: 200 },
  { id: "discord", lat: 22, lon: 245 },
  { id: "telegram", lat: -52, lon: 280 },
  { id: "webhook", lat: 30, lon: 315 },
] as const;

const PHONE = { lat: 18, lon: -20 };
const RC = { dots: 640, spin: 0.00011, tilt: -0.42, every: 420, max: 4, fly: 760 };

type V3 = { x: number; y: number; z: number };
type P2 = { x: number; y: number };

interface Dot extends V3 {
  /** 飞入前的散落方向（弧度）和距离系数；起点 sx/sy 由它们按舞台尺寸换算。 */
  ang: number;
  spread: number;
  sx: number;
  sy: number;
  delay: number;
}
interface Node {
  name: string;
  phone: boolean;
  v: V3;
  at: number;
  ring: number;
  p: V3;
}
interface Pulse {
  nd: Node;
  t0: number;
  back: boolean;
}
interface RemoteData {
  C: P2;
  R: number;
  pts: Dot[];
  nodes: Node[];
  pulses: Pulse[];
  last: number;
  flare: number;
  mx: number;
  computerLabel: string;
}

/** 球心在舞台里的相对位置与半径占比。 */
const SPHERE_LAYOUT = { cx: 0.68, cy: 0.5, rH: 0.34, rW: 0.22 } as const;
/** 散落起点距球心 = max(W, H) × (base + rand × range)。 */
const SCATTER = { base: 0.5, range: 0.4 } as const;

/** 按舞台尺寸定球心、半径和各点的飞入起点；mount 和缩放重排共用。 */
function layoutSphere(pts: Dot[], W: number, H: number): { C: P2; R: number } {
  const C = { x: W * SPHERE_LAYOUT.cx, y: H * SPHERE_LAYOUT.cy };
  const R = Math.min(H * SPHERE_LAYOUT.rH, W * SPHERE_LAYOUT.rW);
  const far = Math.max(W, H);
  for (const p of pts) {
    const dist = far * (SCATTER.base + p.spread * SCATTER.range);
    p.sx = C.x + Math.cos(p.ang) * dist;
    p.sy = C.y + Math.sin(p.ang) * dist;
  }
  return { C, R };
}

function rotate(p: V3, a: number, b: number): V3 {
  const x1 = p.x * Math.cos(a) + p.z * Math.sin(a);
  const z1 = -p.x * Math.sin(a) + p.z * Math.cos(a);
  return {
    x: x1,
    y: p.y * Math.cos(b) - z1 * Math.sin(b),
    z: p.y * Math.sin(b) + z1 * Math.cos(b),
  };
}

/** A→C 的二次曲线控制点，往球外侧推一点，看起来像从表面弯进球心。 */
function curveCtrl(A: P2, C: P2): P2 {
  const mx = (A.x + C.x) / 2;
  const my = (A.y + C.y) / 2;
  const dx = C.x - A.x;
  const dy = C.y - A.y;
  const L = Math.hypot(dx, dy) || 1;
  const side = A.x - C.x > 0 ? 1 : -1;
  return { x: mx - (dy / L) * L * 0.22 * side, y: my + (dx / L) * L * 0.22 * side };
}

const qPoint = (A: P2, K: P2, B: P2, k: number): P2 => ({
  x: (1 - k) * (1 - k) * A.x + 2 * (1 - k) * k * K.x + k * k * B.x,
  y: (1 - k) * (1 - k) * A.y + 2 * (1 - k) * k * K.y + k * k * B.y,
});

function toVec(lat: number, lon: number): V3 {
  const la = (lat * Math.PI) / 180;
  const lo = (lon * Math.PI) / 180;
  return { x: Math.cos(la) * Math.sin(lo), y: -Math.sin(la), z: Math.cos(la) * Math.cos(lo) };
}

function drawGlow(g: CanvasRenderingContext2D, p: P2, r: number, color: string, clear: string) {
  const gl = g.createRadialGradient(p.x, p.y, 0, p.x, p.y, r);
  gl.addColorStop(0, color);
  gl.addColorStop(1, clear);
  g.fillStyle = gl;
  g.beginPath();
  g.arc(p.x, p.y, r, 0, Math.PI * 2);
  g.fill();
}

function drawNodes(ctx: SceneCtx<RemoteData>, g: CanvasRenderingContext2D, a: number, k: number) {
  const { t, data: d, col } = ctx;
  g.textAlign = "left";
  for (const nd of d.nodes) {
    const r = rotate(nd.v, a, RC.tilt);
    const depth = (r.z + 1) / 2;
    const show = easeOut(seg(t, nd.at, nd.at + 500)) * k;
    nd.p = { x: d.C.x + r.x * d.R * k, y: d.C.y + r.y * d.R * k, z: r.z };
    const vis = show * (0.15 + 0.85 * clamp((r.z + 0.25) / 0.9));
    if (vis <= 0.01) continue;
    const c = nd.phone ? col.brand : col.muted;
    const rp = seg(t, nd.ring, nd.ring + 700);
    if (rp > 0 && rp < 1) {
      g.strokeStyle = rgba(col.brand, (1 - rp) * 0.8 * vis);
      g.lineWidth = 1;
      g.beginPath();
      g.arc(nd.p.x, nd.p.y, 5 + rp * 18, 0, Math.PI * 2);
      g.stroke();
    }
    drawGlow(g, nd.p, 14, rgba(c, 0.4 * vis), rgba(c, 0));
    g.fillStyle = rgba(c, vis);
    g.beginPath();
    g.arc(nd.p.x, nd.p.y, nd.phone ? 4.2 : 3.2, 0, Math.PI * 2);
    g.fill();
    if (nd.phone) {
      g.strokeStyle = rgba(c, vis);
      g.lineWidth = 1;
      g.beginPath();
      g.arc(nd.p.x, nd.p.y, 7.5, 0, Math.PI * 2);
      g.stroke();
    }
    g.font = `${nd.phone ? 600 : 500} ${col.captionPx}px ${col.fontFamily}`;
    g.fillStyle = nd.phone ? rgba(col.brand, vis) : rgba(col.fg, 0.78 * vis * depth);
    g.fillText(nd.name, nd.p.x + 11, nd.p.y + 4);
  }
}

function drawPulses(ctx: SceneCtx<RemoteData>, g: CanvasRenderingContext2D) {
  const { t, leave: L, data: d, col } = ctx;
  if (ctx.animated && L === 0 && t > 1900 && t - d.last > RC.every && d.pulses.length < RC.max) {
    const cand = d.nodes.filter((x) => x.p.z > 0.15 && !d.pulses.some((p) => p.nd === x));
    if (cand.length) {
      d.last = t;
      d.pulses.push({ nd: pickRandom(cand), t0: t, back: false });
    }
  }
  g.lineCap = "round";
  const C = d.C;
  d.pulses = d.pulses.filter((p) => {
    const K = curveCtrl(p.nd.p, C);
    const pr = seg(t, p.t0, p.t0 + RC.fly);
    const e = easeInOut(pr);
    const color = p.back ? col.brand : col.muted;
    g.strokeStyle = rgba(color, 0.12 * (1 - L));
    g.lineWidth = 1;
    g.beginPath();
    g.moveTo(p.nd.p.x, p.nd.p.y);
    g.quadraticCurveTo(K.x, K.y, C.x, C.y);
    g.stroke();
    // 彗星：头亮尾暗
    const parts = 14;
    for (let i = 0; i < parts; i++) {
      const k1 = clamp(e - 0.28 * (1 - i / parts));
      const k2 = clamp(e - 0.28 * (1 - (i + 1) / parts));
      const P1 = qPoint(p.nd.p, K, C, p.back ? 1 - k1 : k1);
      const P2 = qPoint(p.nd.p, K, C, p.back ? 1 - k2 : k2);
      g.strokeStyle = rgba(color, (i / parts) * 0.95 * (1 - L));
      g.lineWidth = 0.6 + 1.8 * (i / parts);
      g.beginPath();
      g.moveTo(P1.x, P1.y);
      g.lineTo(P2.x, P2.y);
      g.stroke();
    }
    const head = qPoint(p.nd.p, K, C, p.back ? 1 - e : e);
    drawGlow(g, head, 9, rgba(color, 0.9 * (1 - L)), rgba(color, 0));
    if (pr < 1) return L < 1;
    if (!p.back) {
      p.back = true;
      p.t0 = t + 160;
      d.flare = 1;
      return true;
    }
    p.nd.ring = t;
    return false;
  });
}

function drawCore(ctx: SceneCtx<RemoteData>, g: CanvasRenderingContext2D, k: number) {
  const { t, leave: L, data: d, col } = ctx;
  const { C, R } = d;
  d.flare = Math.max(0, d.flare - ctx.dt / 600);
  const coreIn = easeOut(seg(t, 500, 1300));
  const cr = R * (0.32 + 0.12 * d.flare + 0.9 * easeIn(seg(L, 0.4, 1)));
  const fade = 1 - seg(L, 0.7, 1);
  const grd = g.createRadialGradient(C.x, C.y, 0, C.x, C.y, cr);
  grd.addColorStop(0, rgba(col.brand, 0.55 * coreIn * fade));
  grd.addColorStop(0.35, rgba(col.brandLight, 0.18 * coreIn * fade));
  grd.addColorStop(1, rgba(col.brand, 0));
  g.fillStyle = grd;
  g.beginPath();
  g.arc(C.x, C.y, cr, 0, Math.PI * 2);
  g.fill();
  g.fillStyle = rgba(col.dark ? col.fg : col.brand, coreIn * (1 - L));
  g.beginPath();
  g.arc(C.x, C.y, 3.2 + 2 * d.flare, 0, Math.PI * 2);
  g.fill();
  // 球下面：在线点 + 「这台电脑」
  g.font = `500 ${col.captionPx}px ${col.fontFamily}`;
  g.textAlign = "center";
  g.fillStyle = rgba(col.muted, 0.9 * coreIn * k);
  g.fillText(d.computerLabel, C.x + 6, C.y + R + 34);
  const w = g.measureText(d.computerLabel).width;
  g.fillStyle = rgba(col.brand, coreIn * k);
  g.beginPath();
  g.arc(C.x + 6 - w / 2 - 10, C.y + R + 30, 3, 0, Math.PI * 2);
  g.fill();
}

export function createRemoteScene(labels: RemoteLabels): IntroScene<RemoteData> {
  return {
    ctaAt: 1500,
    settle: 2600,
    leaveMs: 800,
    mount(ctx) {
      const golden = Math.PI * (3 - Math.sqrt(5));
      const pts = Array.from({ length: RC.dots }, (_, i): Dot => {
        const y = 1 - (i / (RC.dots - 1)) * 2;
        const r = Math.sqrt(1 - y * y);
        const th = golden * i;
        return {
          x: Math.cos(th) * r,
          y,
          z: Math.sin(th) * r,
          ang: Math.random() * Math.PI * 2,
          spread: Math.random(),
          sx: 0,
          sy: 0,
          delay: Math.random() * 500,
        };
      });
      const { C, R } = layoutSphere(pts, ctx.W, ctx.H);
      const all = [
        { name: labels.phone, phone: true, ...PHONE },
        ...REMOTE_CHANNELS.map((c, i) => ({
          name: labels.channels[i] ?? c.id,
          phone: false,
          ...c,
        })),
      ];
      const nodes = all.map(
        (nd, i): Node => ({
          name: nd.name,
          phone: nd.phone,
          v: toVec(nd.lat, nd.lon),
          at: 1050 + i * 70,
          ring: -1e9,
          p: { x: 0, y: 0, z: 0 },
        }),
      );
      return {
        C,
        R,
        pts,
        nodes,
        pulses: [],
        last: 0,
        flare: 0,
        mx: 0,
        computerLabel: labels.computer,
      };
    },
    relayout(ctx) {
      // 点、渠道节点都存的是单位球面坐标，换了球心和半径下一帧就画到新位置。
      Object.assign(ctx.data, layoutSphere(ctx.data.pts, ctx.W, ctx.H));
    },
    frame(ctx) {
      const { g, W, H, t, leave: L, data: d, col } = ctx;
      if (!g) return;
      g.clearRect(0, 0, W, H);
      const k = 1 - easeIn(L);
      d.mx = lerp(d.mx, ctx.mouse ? (ctx.mouse.x - d.C.x) / W : 0, 0.05);
      const a = t * RC.spin + d.mx * 1.2 + L * L * 3;
      drawSphere(g, d, a, t, k, col);
      drawCore(ctx, g, k);
      drawNodes(ctx, g, a, k);
      drawPulses(ctx, g);
    },
  };
}

function drawSphere(
  g: CanvasRenderingContext2D,
  d: RemoteData,
  a: number,
  t: number,
  k: number,
  col: IntroColors,
) {
  const dot = col.fg;
  for (const p of d.pts) {
    const r = rotate(p, a, RC.tilt);
    const f = expoOut(seg(t, p.delay, p.delay + 1100));
    const depth = (r.z + 1) / 2;
    const x = lerp(p.sx, d.C.x + r.x * d.R * k, f);
    const y = lerp(p.sy, d.C.y + r.y * d.R * k, f);
    g.fillStyle = rgba(dot, (0.06 + 0.42 * depth * depth) * f * (col.dark ? 0.9 : 0.75));
    const s = 0.7 + 1.1 * depth;
    g.fillRect(x - s / 2, y - s / 2, s, s);
  }
}
