/**
 * 待办任务 · 清单：右侧一张不带边框的极简清单，上方三组细体大数字（要我处理的 / 我派出去的 / 已完成），
 * 入场时从 0 滚上来。任务一步步推进，被推进的那一行泛起一层淡主色；完成时状态环变成勾、标题被划掉，
 * 整行往右滑出收起，「已完成」加一。不时有新任务从顶部插进来。
 * 颜色只有主色和灰：进行中、等我审用主色，其余状态和来源都用灰。
 */
import {
  INTRO_DISPLAY_SCALE,
  clamp,
  easeIn,
  easeOut,
  lerp,
  n2,
  pickRandom,
  seg,
} from "../pageIntroMotion";
import type { IntroScene, SceneCtx } from "../useSceneLoop";
import { brandMix, el } from "./sceneDom";

export const ISSUE_STATES = ["pending", "queued", "running", "review", "ended"] as const;
export type IssueState = (typeof ISSUE_STATES)[number];
/** 每个状态归到哪组统计：0 要我处理的、1 我派出去的、2 已完成。 */
const BUCKET: Record<IssueState, 0 | 1 | 2> = {
  pending: 0,
  queued: 1,
  running: 1,
  review: 0,
  ended: 2,
};
const STATE_COLOR: Record<IssueState, string> = {
  pending: "var(--fg-muted)",
  queued: "var(--fg-muted)",
  running: "var(--wna-primary)",
  review: "var(--wna-primary)",
  ended: "var(--fg-muted)",
};
const STAT_DOT = ["var(--wna-primary)", "var(--fg-muted)", "var(--fg-subtle)"] as const;
const ENDED = ISSUE_STATES.length - 1;

export const ISSUE_POOL = [
  ["loginTimeout", "github"],
  ["weeklyReport", "team"],
  ["reviewPr", "github"],
  ["quoteMail", "feishu"],
  ["meetingDeck", "colleague"],
  ["translateDocs", "agent"],
  ["buildFailure", "github"],
  ["competitorSheet", "agent"],
  ["apiTests", "feishu_project"],
  ["invoices", "feishu"],
  ["feedback", "feishu_project"],
] as const;
export type IssueSource = (typeof ISSUE_POOL)[number][1];
export type IssueWhen = "justNow" | "min3" | "min10" | "min25" | "hour1" | "yesterday";

export interface IssuesLabels {
  stats: readonly [string, string, string];
  states: Record<IssueState, string>;
  sources: Record<IssueSource, string>;
  titles: Record<(typeof ISSUE_POOL)[number][0], string>;
  when: Record<IssueWhen, string>;
}

interface Row {
  title: string;
  src: IssueSource;
  st: number;
  when: IssueWhen;
  at: number;
  el: HTMLDivElement;
  hl: number;
  gone: number;
  counted?: boolean;
  lk: number;
  y?: number;
}
interface IssuesData {
  panel: HTMLDivElement;
  stats: HTMLDivElement;
  list: HTMLDivElement;
  statEls: HTMLElement[];
  shown: number[];
  done: number;
  rows: Row[];
  pool: (typeof ISSUE_POOL)[number][];
  next: number;
}

const SVG_NS = "http://www.w3.org/2000/svg";
function svgEl(tag: string, attrs: Record<string, string>, parent: Element): SVGElement {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
  parent.appendChild(node);
  return node;
}

function ring(state: IssueState, animated: boolean, parent: Element) {
  const c = STATE_COLOR[state];
  const svg = svgEl(
    "svg",
    { viewBox: "0 0 20 20", width: "20", height: "20", "aria-hidden": "true" },
    parent,
  );
  svg.setAttribute("class", `flex-none ${state === "running" && animated ? "animate-spin" : ""}`);
  const circle = (extra: Record<string, string>) =>
    svgEl(
      "circle",
      { cx: "10", cy: "10", r: "7.5", fill: "none", "stroke-width": "1.5", ...extra },
      svg,
    );
  if (state === "pending") circle({ stroke: c, "stroke-dasharray": "2.5 2.6" });
  else if (state === "queued") circle({ stroke: c });
  else if (state === "running") {
    circle({ stroke: "var(--border-strong)" });
    svgEl(
      "path",
      {
        d: "M10 2.5a7.5 7.5 0 0 1 7.5 7.5",
        fill: "none",
        stroke: c,
        "stroke-width": "1.8",
        "stroke-linecap": "round",
      },
      svg,
    );
  } else if (state === "review") {
    circle({ stroke: c });
    svgEl("circle", { cx: "10", cy: "10", r: "3", fill: c }, svg);
  } else {
    svgEl("circle", { cx: "10", cy: "10", r: "8.5", fill: c }, svg);
    svgEl(
      "path",
      {
        d: "M6.3 10.2l2.4 2.4 5-5",
        fill: "none",
        stroke: "var(--surface)",
        "stroke-width": "1.8",
        "stroke-linecap": "round",
        "stroke-linejoin": "round",
      },
      svg,
    );
  }
}

function renderRow(r: Row, labels: IssuesLabels, animated: boolean) {
  const state = ISSUE_STATES[r.st];
  r.el.textContent = "";
  ring(state, animated, r.el);
  const tx = el("div", "min-w-0 flex-1", r.el);
  const title = el(
    "b",
    "relative inline-block max-w-full truncate text-body font-medium transition-colors duration-500",
    tx,
    r.title,
  );
  title.style.color = state === "ended" ? "var(--fg-muted)" : "";
  const strike = el("i", "absolute left-0 h-px bg-fg-muted transition-all duration-500", title);
  strike.style.top = "52%";
  strike.style.width = state === "ended" ? "100%" : "0";
  const meta = el("div", "mt-0.5 flex items-center gap-1.5 text-caption text-fg-muted", tx);
  el("i", "h-1.5 w-1.5 rounded-full bg-fg-subtle", meta);
  meta.appendChild(document.createTextNode(`${labels.sources[r.src]} · ${labels.when[r.when]}`));
  const st = el("span", "flex-none text-caption font-semibold", r.el, labels.states[state]);
  st.style.color = STATE_COLOR[state];
}

function addRow(
  ctx: SceneCtx<IssuesData>,
  labels: IssuesLabels,
  st: number,
  when: IssueWhen,
  at: number,
) {
  const d = ctx.data;
  const item = d.pool.shift();
  if (!item) return;
  d.pool.push(item);
  const rowEl = el("div", "absolute inset-x-0 flex items-center gap-3.5 rounded-xl px-3.5", d.list);
  rowEl.style.height = "60px";
  rowEl.style.opacity = "0";
  const line = el("i", "absolute bottom-0 right-3.5 h-px bg-line", rowEl);
  line.style.left = "46px";
  const r: Row = {
    title: labels.titles[item[0]],
    src: item[1],
    st,
    when,
    at,
    el: rowEl,
    hl: -1e9,
    gone: 0,
    lk: Math.random() * 0.3,
  };
  renderRow(r, labels, ctx.animated);
  rowEl.appendChild(line);
  d.rows.push(r);
}

const SEED: readonly [number, IssueWhen][] = [
  [3, "hour1"],
  [2, "justNow"],
  [0, "min3"],
  [1, "min10"],
  [2, "min25"],
  [3, "yesterday"],
];

/**
 * 文案区最大宽度：不能压到右侧清单上。清单宽 clamp(42%, 300, 480)、右留 5%，文案左留 7%；
 * 外壳开了 inline-size 容器，这里用 cqw 跟着画面宽度算。
 */
export const ISSUES_CTA_MAX_WIDTH =
  "max(240px, min(420px, calc(100cqw - clamp(300px, 42cqw, 480px) - 12cqw - 36px)))";

/** 统计区到清单的间距（px）。 */
const LIST_GAP_PX = 92;

/** 按舞台尺寸摆放右侧清单；行在清单里按槽位用 transform 排，与舞台尺寸无关。 */
function placePanel(
  parts: Pick<IssuesData, "panel" | "stats" | "list">,
  W: number,
  H: number,
): void {
  const pw = clamp(W * 0.42, 300, 480);
  parts.panel.style.left = `${W - pw - W * 0.05}px`;
  parts.panel.style.width = `${pw}px`;
  const top = H * 0.16;
  parts.stats.style.top = `${top}px`;
  parts.list.style.top = `${top + LIST_GAP_PX}px`;
}

export function createIssuesScene(labels: IssuesLabels): IntroScene<IssuesData> {
  return {
    ctaAt: 1400,
    settle: 2000,
    leaveMs: 700,
    mount(ctx) {
      const panel = el("div", "absolute inset-y-0", ctx.html);
      const stats = el("div", "absolute inset-x-0 flex gap-8", panel);
      const statEls = labels.stats.map((label, i) => {
        const box = el("div", "", stats);
        const num = el(
          "b",
          "block font-light tabular-nums leading-none tracking-tight text-fg",
          box,
          "0",
        );
        num.style.fontSize = `calc(var(--fs-title) * ${INTRO_DISPLAY_SCALE.stat})`;
        const cap = el("span", "mt-2 flex items-center gap-1.5 text-caption text-fg-muted", box);
        el("i", "h-1.5 w-1.5 rounded-full", cap).style.background = STAT_DOT[i];
        cap.appendChild(document.createTextNode(label));
        return num;
      });
      const list = el("div", "absolute inset-x-0 bottom-0", panel);
      placePanel({ panel, stats, list }, ctx.W, ctx.H);
      const mask = "linear-gradient(to bottom, #000 70%, transparent)";
      list.style.maskImage = mask;
      list.style.webkitMaskImage = mask;
      const data: IssuesData = {
        panel,
        stats,
        list,
        statEls,
        shown: [0, 0, 0],
        done: 12,
        rows: [],
        pool: [...ISSUE_POOL],
        next: 1600,
      };
      ctx.data = data;
      SEED.forEach(([st, when], i) => addRow(ctx, labels, st, when, 350 + i * 90));
      return data;
    },
    relayout(ctx) {
      placePanel(ctx.data, ctx.W, ctx.H);
    },
    frame(ctx) {
      const { t, leave: L, data: d } = ctx;
      if (ctx.animated && L === 0 && t > d.next) {
        d.next = t + 900;
        const live = d.rows.filter((r) => !r.gone && t > r.at + 500);
        const movable = live.filter((r) => r.st < ENDED);
        if (live.length < 6 || Math.random() < 0.18) addRow(ctx, labels, 0, "justNow", t);
        else if (movable.length) {
          const r = pickRandom(movable);
          r.st = r.st === 0 ? 1 : r.st + 1;
          r.when = "justNow";
          const line = r.el.lastElementChild;
          renderRow(r, labels, ctx.animated);
          if (line) r.el.appendChild(line);
          r.hl = t;
          if (r.st === ENDED) r.gone = t + 1100;
        }
      }
      const alive = d.rows.filter((r) => !(r.gone && t > r.gone));
      const counts = [0, 0, 0];
      alive.forEach((r) => {
        if (t >= r.at) counts[BUCKET[ISSUE_STATES[r.st]]]++;
      });
      d.rows.forEach((r) => {
        if (r.gone && t > r.gone && !r.counted) {
          r.counted = true;
          d.done++;
        }
      });
      counts[2] = d.done + alive.filter((r) => r.st === ENDED).length;
      counts.forEach((v, i) => {
        d.shown[i] = ctx.animated ? lerp(d.shown[i], v * seg(t, 300, 1200), 0.12) : v;
        d.statEls[i].textContent = String(Math.round(d.shown[i]));
      });
      // 排位：新的在最上面
      const k = ctx.animated ? 1 - Math.pow(0.002, (ctx.dt / 1000) * 1.8) : 1;
      let slot = 0;
      d.rows = d.rows.filter((r) => {
        const keep = !(r.gone && t > r.gone + 500);
        if (!keep) r.el.remove();
        return keep;
      });
      [...d.rows]
        .sort((a, b) => b.at - a.at)
        .forEach((r) => {
          const collapsing = !!r.gone && t > r.gone;
          const ty = slot * 62;
          if (!collapsing) slot++;
          r.y = t < r.at ? ty - 20 : lerp(r.y ?? ty - 20, ty, k);
          const intro = ctx.animated ? seg(t, r.at, r.at + 450) : 1;
          const out = collapsing ? seg(t, r.gone, r.gone + 450) : 0;
          const lv = easeIn(seg(L, r.lk, r.lk + 0.55));
          r.el.style.transform = `translate(${n2(out * 40 + lv * 60)}px,${n2(r.y)}px)`;
          r.el.style.opacity = String(n2(easeOut(intro) * (1 - out) * (1 - lv)));
          r.el.style.background =
            ctx.animated && t - r.hl < 900
              ? `linear-gradient(90deg, ${brandMix(8)}, transparent 80%)`
              : "";
        });
      d.panel.style.opacity = String(n2(1 - easeIn(seg(L, 0.4, 1))));
    },
  };
}
