/**
 * 能力 · 拨轮：画面中间一句大字「给 Agent 装上 ____」，空处像拨轮一样滚动各种能力；当前项是主色渐变字，
 * 上下两项沿圆柱面后倒、变淡、变虚。停稳后名字后面亮出「已打开」，下面一排分类跟着点亮、下划线滑过去。
 */
import {
  INTRO_DISPLAY_SCALE,
  INTRO_KICKER_CLASS,
  clamp,
  easeIn,
  easeOutBack,
  expoOut,
  lerp,
  n2,
  seg,
} from "../pageIntroMotion";
import type { IntroScene } from "../useSceneLoop";
import { brandMix, el } from "./sceneDom";

/**
 * 能力页开场是否显示「命令行工具」这一类（拨轮里的 git / ffmpeg 等 + 下方分类）。
 * mcpcli 那条线还没并进 0.4.5，先关着；mcpcli 并入 preview 后打开。
 */
export const ABILITY_INTRO_SHOW_CLI = false;

export const ABILITY_CATEGORY = {
  SKILL: "skill",
  MCP: "mcp",
  PLUGIN: "plugin",
  CLI: "cli",
} as const;
export type AbilityCategory = (typeof ABILITY_CATEGORY)[keyof typeof ABILITY_CATEGORY];

/**
 * 拨轮上的条目：`key` 是 `pageIntro.ability.item.*` 下的文案键；`name` 是不用翻译的专有名
 * （产品名、命令名），两者二选一。
 */
export interface AbilityItem {
  cat: AbilityCategory;
  key?: string;
  name?: string;
}

const ITEMS: readonly AbilityItem[] = [
  { cat: "skill", key: "weeklyReport" },
  { cat: "mcp", name: "GitHub" },
  { cat: "plugin", key: "teamwork" },
  { cat: "skill", key: "slides" },
  { cat: "cli", name: "git" },
  { cat: "mcp", key: "database" },
  { cat: "skill", key: "excel" },
  { cat: "plugin", key: "computerUse" },
  { cat: "skill", key: "webScrape" },
  { cat: "mcp", key: "larkDocs" },
  { cat: "skill", key: "codeReview" },
  { cat: "cli", name: "ffmpeg" },
  { cat: "skill", key: "pdf" },
  { cat: "mcp", key: "browser" },
  { cat: "skill", key: "translate" },
  { cat: "plugin", key: "calendar" },
  { cat: "skill", key: "imageGen" },
  { cat: "cli", name: "python" },
  { cat: "mcp", key: "kbSearch" },
  { cat: "skill", key: "minutes" },
  { cat: "skill", key: "contract" },
  { cat: "mcp", name: "Notion" },
  { cat: "cli", name: "docker" },
  { cat: "skill", key: "charts" },
  { cat: "mcp", name: "Figma" },
  { cat: "skill", key: "mailTriage" },
  { cat: "plugin", key: "remoteControl" },
  { cat: "skill", key: "sql" },
  { cat: "cli", name: "node" },
  { cat: "skill", key: "resume" },
];

/** 拨轮顺序：四类交替出现，读起来像一句一句不同的话。 */
export function abilityWheel(showCli: boolean = ABILITY_INTRO_SHOW_CLI): AbilityItem[] {
  const items = ITEMS.filter((it) => showCli || it.cat !== ABILITY_CATEGORY.CLI);
  return items
    .map((it, i) => ({ it, order: i % 7, i }))
    .sort((a, b) => a.order - b.order || a.i - b.i)
    .map((x) => x.it);
}

export function abilityCategories(showCli: boolean = ABILITY_INTRO_SHOW_CLI): AbilityCategory[] {
  const all = Object.values(ABILITY_CATEGORY);
  return showCli ? all : all.filter((c) => c !== ABILITY_CATEGORY.CLI);
}

export interface AbilityLabels {
  kicker: string;
  lead: string;
  enabled: string;
  /** 已解析好的拨轮文字，与 `wheel` 一一对应。 */
  wheel: readonly { cat: AbilityCategory; text: string }[];
  cats: readonly { cat: AbilityCategory; text: string }[];
}

const AB = { slots: 7, step: 1700, move: 680, deg: 26, start: 1700 };

interface Slot {
  el: HTMLDivElement;
  idx: number | null;
}
interface AbilityData {
  box: HTMLDivElement;
  row: HTMLDivElement;
  slots: Slot[];
  ok: HTMLDivElement;
  cats: HTMLSpanElement[];
  line: HTMLElement;
  cat: AbilityCategory | null;
  tx: number;
  ty: number;
  R: number;
}

/** 拨轮位置（可为小数）：先从远处快速转进来停在第一项，之后每 1.7 秒拨一格，带一点回弹。 */
function wheelPos(t: number, L: number): number {
  let c: number;
  if (t < AB.start) c = lerp(-16, 0, expoOut(seg(t, 120, AB.start)));
  else {
    const m = Math.floor((t - AB.start) / AB.step);
    const local = t - AB.start - m * AB.step;
    c = m + easeOutBack(seg(local, AB.step - AB.move, AB.step));
  }
  return c + 6 * easeIn(L);
}

const SEL_BG = "linear-gradient(100deg, var(--wna-primary) 5%, var(--brand-300) 95%)";

export function createAbilityScene(labels: AbilityLabels): IntroScene<AbilityData> {
  const N = labels.wheel.length;
  const at = (idx: number) => labels.wheel[((idx % N) + N) % N];
  return {
    ctaAt: 1500,
    settle: 2400,
    leaveMs: 750,
    mount(ctx) {
      const titlePx = ctx.col.titlePx;
      const fontPx = titlePx * INTRO_DISPLAY_SCALE.wheel;
      const lineH = Math.round(fontPx * 1.23);
      const wheelH = Math.round(lineH * 3.1);
      const box = el("div", "absolute inset-x-0 flex flex-col items-center", ctx.html);
      box.style.top = "41%";
      box.style.transform = "translateY(-50%)";
      box.style.perspective = "900px";
      const kicker = el("div", `mb-10 ${INTRO_KICKER_CLASS}`, box);
      el("span", "h-px w-5 bg-current", kicker);
      kicker.appendChild(document.createTextNode(labels.kicker));
      el("span", "h-px w-5 bg-current", kicker);
      const row = el("div", "relative flex items-center gap-5 font-semibold tracking-tight", box);
      row.style.fontSize = `calc(var(--fs-title) * ${INTRO_DISPLAY_SCALE.wheel})`;
      row.style.lineHeight = "1";
      const frame = el(
        "div",
        "pointer-events-none absolute left-1/2 border-y border-line-strong",
        row,
      );
      frame.style.top = "-14px";
      frame.style.bottom = "-14px";
      frame.style.width = "min(1180px, 96vw)";
      frame.style.transform = "translateX(-50%)";
      const mask = "linear-gradient(90deg, transparent, #000 28%, #000 72%, transparent)";
      frame.style.maskImage = mask;
      frame.style.webkitMaskImage = mask;
      el("span", "whitespace-nowrap text-fg", row, labels.lead);
      const wheel = el("div", "relative", row);
      wheel.style.width = `${Math.round(fontPx * 6.6)}px`;
      wheel.style.height = `${wheelH}px`;
      wheel.style.margin = `${-(wheelH - lineH) / 2}px 0`;
      wheel.style.perspective = "520px";
      const vmask =
        "linear-gradient(to bottom, transparent 4%, #000 36%, #000 64%, transparent 96%)";
      wheel.style.maskImage = vmask;
      wheel.style.webkitMaskImage = vmask;
      const slots = Array.from({ length: AB.slots }, (): Slot => {
        const item = el("div", "absolute left-0 whitespace-nowrap text-fg-secondary", wheel);
        item.style.top = `${(wheelH - lineH) / 2}px`;
        item.style.height = `${lineH}px`;
        item.style.lineHeight = `${lineH}px`;
        item.style.backfaceVisibility = "hidden";
        return { el: item, idx: null };
      });
      const ok = el(
        "div",
        "absolute top-1/2 z-10 inline-flex h-6 items-center gap-1 whitespace-nowrap rounded-full pl-2 pr-2.5 text-caption font-semibold tracking-normal text-brand",
        wheel,
      );
      ok.style.marginTop = "-12px";
      ok.style.background = brandMix(12);
      const knob = el("i", "relative h-2 w-3.5 flex-none rounded bg-brand", ok);
      el("i", "absolute right-px top-px h-1.5 w-1.5 rounded-full bg-surface", knob);
      ok.appendChild(document.createTextNode(labels.enabled));
      const catsRow = el("div", "relative mt-12 flex gap-8 text-body text-fg-subtle", box);
      const cats = labels.cats.map((c) => {
        const span = el(
          "span",
          "whitespace-nowrap transition-colors duration-300",
          catsRow,
          c.text,
        );
        span.dataset.cat = c.cat;
        return span;
      });
      const line = el("i", "absolute h-0.5 rounded-sm", catsRow);
      line.style.bottom = "-9px";
      line.style.background = SEL_BG;
      line.style.transition =
        "left .5s cubic-bezier(.2,.8,.2,1), width .5s cubic-bezier(.2,.8,.2,1)";
      return { box, row, slots, ok, cats, line, cat: null, tx: 0, ty: 0, R: wheelH * 0.75 };
    },
    relayout() {
      // 整块用百分比和 flex 居中排版，拨轮尺寸只跟字号走，与舞台宽高无关：缩放时什么都不用重排，
      // 也不能重建（会把拨轮停的位置、分类下划线打回初始）。鼠标视差每帧按 ctx.W/H 现算。
    },
    frame(ctx) {
      const { t, leave: L, data: d } = ctx;
      const cur = wheelPos(t, L);
      const base = Math.floor(cur);
      const sel = Math.round(cur);
      const mx = ctx.mouse && ctx.W ? ctx.mouse.x / ctx.W - 0.5 : 0;
      const my = ctx.mouse && ctx.H ? ctx.mouse.y / ctx.H - 0.5 : 0;
      d.tx = lerp(d.tx, mx, 0.05);
      d.ty = lerp(d.ty, my, 0.05);
      const inK = ctx.animated ? expoOut(seg(t, 0, 900)) : 1;
      const fade = 1 - easeIn(seg(L, 0.2, 1));
      d.box.style.opacity = String(n2(inK * fade));
      d.row.style.transform = `translateY(${n2((1 - inK) * 16 - 8 * easeIn(L))}px) rotateY(${n2(d.tx * 6)}deg) rotateX(${n2(-d.ty * 5)}deg)`;
      let selEl: HTMLDivElement | null = null;
      d.slots.forEach((slot, j) => {
        const idx = base - 3 + j;
        const off = idx - cur;
        const a = off * AB.deg;
        if (slot.idx !== idx) {
          slot.idx = idx;
          slot.el.textContent = at(idx).text;
        }
        const vis = Math.abs(a) < 88;
        slot.el.style.visibility = vis ? "" : "hidden";
        if (!vis) return;
        const rad = (a * Math.PI) / 180;
        slot.el.style.transform = `translateY(${n2(d.R * Math.sin(rad))}px) translateZ(${n2(d.R * (Math.cos(rad) - 1))}px) rotateX(${n2(-a)}deg)`;
        slot.el.style.opacity = String(n2(Math.pow(clamp(1 - Math.abs(off) * 0.7), 1.6)));
        slot.el.style.filter =
          Math.abs(off) > 0.15 ? `blur(${n2(Math.min(3, Math.abs(off) * 1.4))}px)` : "";
        const isSel = idx === sel && Math.abs(off) < 0.35;
        slot.el.style.backgroundImage = isSel ? SEL_BG : "";
        slot.el.style.backgroundClip = isSel ? "text" : "";
        slot.el.style.webkitBackgroundClip = isSel ? "text" : "";
        slot.el.style.color = isSel ? "transparent" : "";
        if (isSel) selEl = slot.el;
      });
      const local = t < AB.start ? -1 : (t - AB.start) % AB.step;
      const okK = !ctx.animated
        ? 1
        : t < AB.start
          ? seg(t, AB.start - 300, AB.start)
          : Math.min(
              seg(local, 120, 380),
              1 - seg(local, AB.step - AB.move - 260, AB.step - AB.move),
            );
      const selected = selEl as HTMLDivElement | null;
      if (selected) d.ok.style.left = `${selected.offsetWidth + 16}px`;
      d.ok.style.opacity = String(n2(selected ? okK * fade : 0));
      d.ok.style.transform = `translateX(${n2((1 - okK) * -8)}px) scale(${n2(0.92 + 0.08 * okK)})`;
      const cat = at(sel).cat;
      if (cat !== d.cat) {
        d.cat = cat;
        d.cats.forEach((s) => s.classList.toggle("text-fg", s.dataset.cat === cat));
        const on = d.cats.find((s) => s.dataset.cat === cat);
        if (on) {
          d.line.style.left = `${on.offsetLeft}px`;
          d.line.style.width = `${on.offsetWidth}px`;
        }
      }
    },
  };
}
