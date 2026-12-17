/**
 * 自动化节点 · 光流：下半屏一块淡点阵上横着一条流程，连线从左到右描出来，节点依次浮现。
 * 之后每隔一会儿「跑一次」：一道细长的光走完全程（两次走上面、一次走下面），光头经过的节点
 * 变成主色、漾开一圈细线再慢慢退回。同一时间最多两道光。
 */
import {
  clamp,
  easeIn,
  easeInOut,
  easeOut,
  expoOut,
  lerp,
  n2,
  rgba,
  seg,
} from "../pageIntroMotion";
import type { IntroScene, SceneCtx } from "../useSceneLoop";
import { brandMix, el, lineIcon } from "./sceneDom";

const ICON: Record<string, readonly string[]> = {
  clock: ["M12 3.5a8.5 8.5 0 1 0 0 17a8.5 8.5 0 1 0 0-17z", "M12 7.5V12l3 2"],
  spark: [
    "M12 3.5l1.9 5.1 5.1 1.9-5.1 1.9L12 17.5l-1.9-5.1L5 10.5l5.1-1.9z",
    "M18.5 16.5l.7 1.8 1.8.7-1.8.7-.7 1.8-.7-1.8-1.8-.7 1.8-.7z",
  ],
  split: ["M5 12h5l4-5h5M10 12l4 5h5", "M3.5 12a1.5 1.5 0 1 0 3 0a1.5 1.5 0 1 0-3 0"],
  text: ["M5 6.5h14M5 11h14M5 15.5h9"],
  code: ["M9 7l-5 5 5 5M15 7l5 5-5 5"],
  send: ["M4 11.5L20 4l-6.5 16-2.7-6.8z", "M10.8 13.2L20 4"],
};

export const AUTOMATION_NODES = [
  { id: "trig", col: 0, row: 0, ic: "clock" },
  { id: "agent", col: 1, row: 0, ic: "spark" },
  { id: "cond", col: 2, row: 0, ic: "split" },
  { id: "llm", col: 3, row: -1, ic: "text" },
  { id: "script", col: 3, row: 1, ic: "code" },
  { id: "remote", col: 4, row: 0, ic: "send" },
] as const;
type NodeId = (typeof AUTOMATION_NODES)[number]["id"];

const EDGES: readonly [NodeId, NodeId][] = [
  ["trig", "agent"],
  ["agent", "cond"],
  ["cond", "llm"],
  ["cond", "script"],
  ["llm", "remote"],
  ["script", "remote"],
];
const ROUTES: readonly NodeId[][] = [
  ["trig", "agent", "cond", "llm", "remote"],
  ["trig", "agent", "cond", "script", "remote"],
];
const AU = { speed: 0.4, every: 2300, tail: 190, half: 28 };

export interface AutomationLabels {
  nodes: Record<NodeId, { title: string; sub: string }>;
}

type P = { x: number; y: number };
interface Path {
  pts: P[];
  len: number[];
  total: number;
}
interface Seg {
  kind: "edge" | "node";
  id?: NodeId;
  p: Path;
  s0: number;
  s1: number;
}
interface NodeView {
  id: NodeId;
  col: number;
  row: number;
  el: HTMLDivElement;
  at: number;
  hit: number;
}
interface Run {
  route: number;
  s: number;
  hits: Set<NodeId>;
  still?: boolean;
}
/** 节点坐标、连线和跑光路线：只由舞台尺寸决定，缩放时整体重算。 */
interface AutomationLayout {
  pos: Record<NodeId, P>;
  paths: Record<string, Path>;
  routes: { segs: Seg[]; total: number }[];
}
interface AutomationData extends AutomationLayout {
  grid: HTMLDivElement;
  nodes: NodeView[];
  runs: Run[];
  lastRun: number;
  runN: number;
  /** 漾开的细线按节点记，画的时候再取当前坐标，缩放中也跟着节点走。 */
  ripples: { id: NodeId; t0: number }[];
}

function sampleCurve(A: P, B: P, count = 48): Path {
  const dx = (B.x - A.x) * 0.55;
  const pts: P[] = [];
  for (let i = 0; i <= count; i++) {
    const u = i / count;
    const v = 1 - u;
    pts.push({
      x:
        v * v * v * A.x + 3 * v * v * u * (A.x + dx) + 3 * v * u * u * (B.x - dx) + u * u * u * B.x,
      y: v * v * v * A.y + 3 * v * v * u * A.y + 3 * v * u * u * B.y + u * u * u * B.y,
    });
  }
  return withLengths(pts);
}

function withLengths(pts: P[]): Path {
  let acc = 0;
  const len = [0];
  for (let i = 1; i < pts.length; i++) {
    acc += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y);
    len.push(acc);
  }
  return { pts, len, total: acc };
}

/** 按弧长取点。 */
function pointAt(path: Path, s: number): P {
  const { pts, len } = path;
  if (s <= 0) return pts[0];
  if (s >= path.total) return pts[pts.length - 1];
  let i = 1;
  while (len[i] < s) i++;
  const k = (s - len[i - 1]) / (len[i] - len[i - 1]);
  return { x: lerp(pts[i - 1].x, pts[i].x, k), y: lerp(pts[i - 1].y, pts[i].y, k) };
}

function buildRoutes(pos: Record<NodeId, P>, paths: Record<string, Path>) {
  return ROUTES.map((ids) => {
    const segs: Seg[] = [];
    let s = 0;
    ids.forEach((id, i) => {
      if (i > 0) {
        const p = paths[`${ids[i - 1]}>${id}`];
        segs.push({ kind: "edge", p, s0: s, s1: s + p.total });
        s += p.total;
      }
      const P0 = pos[id];
      const last = i === ids.length - 1;
      const p = withLengths([
        { x: P0.x - AU.half, y: P0.y },
        { x: last ? P0.x : P0.x + AU.half, y: P0.y },
      ]);
      segs.push({ kind: "node", id, p, s0: s, s1: s + p.total });
      s += p.total;
    });
    return { segs, total: s };
  });
}

/** 按舞台尺寸排出节点、连线和路线；mount 和缩放重排共用。 */
function layoutFlow(W: number, H: number): AutomationLayout {
  const x0 = W * 0.12;
  const x1 = W * 0.88;
  const cy = H * 0.66;
  const dy = clamp(H * 0.13, 64, 96);
  const pos = {} as Record<NodeId, P>;
  AUTOMATION_NODES.forEach((nd) => {
    pos[nd.id] = { x: lerp(x0, x1, nd.col / 4), y: cy + nd.row * dy };
  });
  const paths: Record<string, Path> = {};
  EDGES.forEach(([a, b]) => {
    paths[`${a}>${b}`] = sampleCurve(
      { x: pos[a].x + AU.half, y: pos[a].y },
      { x: pos[b].x - AU.half, y: pos[b].y },
    );
  });
  return { pos, paths, routes: buildRoutes(pos, paths) };
}

function drawEdges(ctx: SceneCtx<AutomationData>, g: CanvasRenderingContext2D, fade: number) {
  const { t, data: d, col } = ctx;
  g.lineWidth = 1.2;
  g.lineCap = "round";
  for (const [a, b] of EDGES) {
    const p = d.paths[`${a}>${b}`];
    const na = d.nodes.find((x) => x.id === a);
    if (!na) continue;
    const k = easeInOut(seg(t, na.at + 180, na.at + 620));
    if (k <= 0) continue;
    g.strokeStyle = rgba(col.muted, 0.35 * fade);
    g.beginPath();
    const last = Math.max(1, Math.round(k * (p.pts.length - 1)));
    g.moveTo(p.pts[0].x, p.pts[0].y);
    for (let i = 1; i <= last; i++) g.lineTo(p.pts[i].x, p.pts[i].y);
    g.stroke();
    if (k < 1) glow(g, p.pts[last], 10, ctx.col.brandLight, 0.9);
  }
}

function glow(
  g: CanvasRenderingContext2D,
  p: P,
  r: number,
  c: readonly [number, number, number],
  a: number,
) {
  const hg = g.createRadialGradient(p.x, p.y, 0, p.x, p.y, r);
  hg.addColorStop(0, rgba(c, a));
  hg.addColorStop(1, rgba(c, 0));
  g.fillStyle = hg;
  g.beginPath();
  g.arc(p.x, p.y, r, 0, Math.PI * 2);
  g.fill();
}

function drawRuns(ctx: SceneCtx<AutomationData>, g: CanvasRenderingContext2D, fade: number) {
  const { t, leave: L, data: d, col } = ctx;
  const speedK = 1 + 2.5 * easeIn(L);
  if (ctx.animated && t > 1500 && L === 0 && t - d.lastRun > AU.every) {
    d.lastRun = t;
    d.runN++;
    d.runs.push({ route: d.runN % 3 === 0 ? 1 : 0, s: 0, hits: new Set() });
  }
  if (!ctx.animated && !d.runs.length) {
    const llm = d.routes[0].segs.find((x) => x.id === "llm");
    d.runs.push({ route: 0, s: (llm?.s0 ?? 0) + 20, hits: new Set(), still: true });
  }
  g.globalCompositeOperation = col.dark ? "lighter" : "source-over";
  d.runs = d.runs.filter((run) => {
    if (!run.still) run.s += AU.speed * ctx.dt * speedK;
    const R = d.routes[run.route];
    if (run.s - AU.tail > R.total) return false;
    const at = (s: number) => {
      const sg = R.segs.find((x) => s >= x.s0 && s <= x.s1) ?? R.segs[R.segs.length - 1];
      return { ...pointAt(sg.p, s - sg.s0), sg };
    };
    const head = at(Math.min(run.s, R.total));
    if (head.sg.kind === "node" && head.sg.id && !run.hits.has(head.sg.id) && !run.still) {
      run.hits.add(head.sg.id);
      const nd = d.nodes.find((x) => x.id === head.sg.id);
      if (nd) {
        nd.hit = t;
        d.ripples.push({ id: nd.id, t0: t });
      }
    }
    // 光尾：细分成很多小段，透明度按平方渐变，颜色从主色过渡到主色浅阶
    const steps = 28;
    g.lineWidth = 2;
    for (let i = 0; i < steps; i++) {
      const sA = run.s - AU.tail * (1 - i / steps);
      const sB = run.s - AU.tail * (1 - (i + 1) / steps);
      if (sB < 0 || sA > R.total) continue;
      const A = at(clamp(sA, 0, R.total));
      const B = at(clamp(sB, 0, R.total));
      const k = (i + 1) / steps;
      g.strokeStyle = rgba(k < 0.6 ? col.brand : col.brandLight, k * k * 0.95 * fade);
      g.beginPath();
      g.moveTo(A.x, A.y);
      g.lineTo(B.x, B.y);
      g.stroke();
    }
    if (run.s <= R.total) {
      glow(g, head, 16, col.brandLight, 0.55 * fade);
      g.fillStyle = rgba(col.dark ? col.fg : col.brand, fade);
      g.beginPath();
      g.arc(head.x, head.y, 2.4, 0, Math.PI * 2);
      g.fill();
    }
    return true;
  });
  g.globalCompositeOperation = "source-over";
  d.ripples = d.ripples.filter((rp) => {
    const k = (t - rp.t0) / 900;
    if (k >= 1) return false;
    const s = 26 + 18 * easeOut(k);
    const rp0 = d.pos[rp.id];
    g.strokeStyle = rgba(col.brand, 0.45 * (1 - k) * fade);
    g.lineWidth = 1;
    g.beginPath();
    if (typeof g.roundRect === "function")
      g.roundRect(rp0.x - s, rp0.y - s, s * 2, s * 2, 16 + 8 * k);
    else g.rect(rp0.x - s, rp0.y - s, s * 2, s * 2);
    g.stroke();
    return true;
  });
}

export function createAutomationScene(labels: AutomationLabels): IntroScene<AutomationData> {
  return {
    ctaAt: 1700,
    settle: 2600,
    leaveMs: 750,
    mount(ctx) {
      const { W, H } = ctx;
      const grid = el("div", "absolute inset-0", ctx.html);
      grid.style.backgroundImage = "radial-gradient(var(--border-strong) 1px, transparent 1.2px)";
      grid.style.backgroundSize = "24px 24px";
      const gm = "radial-gradient(60% 55% at 55% 62%, #000, transparent)";
      grid.style.maskImage = gm;
      grid.style.webkitMaskImage = gm;
      const nodes = AUTOMATION_NODES.map((nd): NodeView => {
        const box = el(
          "div",
          "absolute left-0 top-0 grid place-items-center rounded-2xl border border-line-strong bg-surface-elevated text-fg-secondary",
          ctx.html,
        );
        box.style.width = "52px";
        box.style.height = "52px";
        box.style.margin = "-26px 0 0 -26px";
        lineIcon(ICON[nd.ic], 22, box);
        const lbl = el("div", "absolute left-1/2 whitespace-nowrap text-center", box);
        lbl.style.top = "62px";
        lbl.style.transform = "translateX(-50%)";
        el("b", "block text-caption font-semibold text-fg", lbl, labels.nodes[nd.id].title);
        el("small", "text-micro text-fg-muted", lbl, labels.nodes[nd.id].sub);
        return {
          id: nd.id,
          col: nd.col,
          row: nd.row,
          el: box,
          at: 300 + nd.col * 240 + (nd.row ? 80 : 0),
          hit: -1e9,
        };
      });
      return {
        ...layoutFlow(W, H),
        grid,
        nodes,
        runs: [],
        lastRun: -1e9,
        runN: 0,
        ripples: [],
      };
    },
    relayout(ctx) {
      // 节点和跑光进度都保留，只换坐标与路线；跑光的弧长超出新路线时由 drawRuns 自然收尾。
      Object.assign(ctx.data, layoutFlow(ctx.W, ctx.H));
      // 静止画面那道光按旧路线的弧长定的位，丢掉让下一帧按新路线重新放。
      ctx.data.runs = ctx.data.runs.filter((run) => !run.still);
    },
    frame(ctx) {
      const { g, W, H, t, leave: L, data: d } = ctx;
      const fade = 1 - easeIn(seg(L, 0.25, 1));
      if (g) {
        g.clearRect(0, 0, W, H);
        drawEdges(ctx, g, fade);
        drawRuns(ctx, g, fade);
      }
      for (const nd of d.nodes) {
        const p = expoOut(seg(t, nd.at, nd.at + 700));
        const P0 = d.pos[nd.id];
        const lit = ctx.animated
          ? clamp(1 - (t - nd.hit) / 1400)
          : ["trig", "agent", "cond"].includes(nd.id)
            ? 0.5
            : 0;
        const out = easeIn(seg(L, nd.col * 0.08, nd.col * 0.08 + 0.5));
        nd.el.style.transform = `translate(${n2(P0.x)}px,${n2(P0.y + (1 - p) * 14 - out * 10)}px) scale(${n2(0.9 + 0.1 * p)})`;
        nd.el.style.opacity = String(n2(p * (1 - out)));
        nd.el.style.borderColor = lit > 0.02 ? brandMix(20 + 60 * lit) : "";
        nd.el.style.boxShadow =
          lit > 0.02 ? `0 8px ${n2(24 * lit)}px -8px ${brandMix(55 * lit)}` : "";
        nd.el.style.color = lit > 0.25 ? "var(--wna-primary)" : "";
      }
      d.grid.style.opacity = String(n2((ctx.animated ? seg(t, 0, 800) : 1) * fade));
    },
  };
}
