/**
 * 区块背景（方案 2.9、《皮肤常量化方案》10.2～10.5）的纯计算：取值夹到允许范围、按区块生成样式。
 *
 * 只开放 G1 判定为零硬编码颜色的区块：`app`（窗口背板）、`conversation`、`file`、`terminal`。
 * `editor`（BrowserTabBody / MiniMonacoDiff 各 3 处）与 `page`（TaskGraphEditor 等 6 处）还有写死的
 * 颜色，铺背景会露馅，主题里写了也不铺。
 *
 * 画法：背景图直接作为区块根节点的多层 background 画在自己的底色之上，最上面压一层用区块底色
 * 调出来的「面纱」，不加伪元素、不改 position / z-index，不影响区块里的层叠与弹层。
 * 不透明度并进面纱：底色上铺不透明度 o 的图、再盖 v 的面纱，等价于不透明图上盖
 * `1 - o × (1 - v)` 的面纱。区块内 `--surface` 换成透明，让正文区露出背景；卡片、标签等
 * `--surface-elevated` 不动。模糊在铺之前用 canvas 预先算好（见 applyThemeRegions）。
 */
import type { Region } from "../../../generated/commands";

/** 与宿主 `theme/constants.rs` 的 REGION_* 一致（宿主导入时已校验，这里再夹一次防旧数据）。 */
export const REGION_OPACITY_MIN = 0.2;
export const REGION_OPACITY_MAX = 1;
export const REGION_BLUR_MAX = 24;
export const REGION_VEIL_MAX = 0.95;
export const REGION_FOCUS_MAX = 100;

export const OPEN_REGIONS = ["app", "conversation", "file", "terminal"] as const;
export type OpenRegion = (typeof OPEN_REGIONS)[number];

/** 面纱下限（《皮肤常量化方案》10.5）：保证正文对比度。 */
export const REGION_VEIL_FLOOR: Record<OpenRegion, number> = {
  app: 0.35,
  conversation: 0.72,
  file: 0.6,
  terminal: 0.72,
};

/**
 * 主题明暗两套都设了 AI 回复底板时放宽的下限（用户 12-01）：正文可读性由底板保证，面纱不必再盖厚。
 * 只放宽下限；主题没写 veil 时仍用 REGION_VEIL_FLOOR 做默认值。与宿主 REGION_VEIL_FLOORS_WITH_PANEL 一致。
 */
export const REGION_VEIL_FLOOR_WITH_PANEL: Partial<Record<OpenRegion, number>> = {
  conversation: 0,
};

/** 区块根节点。窗口背板是 AppLayout 外框（`se-app-frame`），其余是工作区面板。 */
export const REGION_SELECTOR: Record<OpenRegion, string> = {
  app: ".se-app-frame",
  conversation: '.workspace-pane[data-workspace-pane-kind="conversation"]',
  file: '.workspace-pane[data-workspace-pane-kind="file"]',
  terminal: '.workspace-pane[data-workspace-pane-kind="terminal"]',
};

/** 面纱用的底色：窗口背板用背板色，面板用本面板的底色（都是现有 token）。 */
const REGION_BASE_COLOR: Record<OpenRegion, string> = {
  app: "var(--system-backdrop-bg)",
  conversation: "var(--workspace-pane-surface)",
  file: "var(--workspace-pane-surface)",
  terminal: "var(--workspace-pane-surface)",
};

/** 极简态（`se-clean-mode`）不铺区块背景。 */
const ROOT_GUARD = ":root:not(.se-clean-mode)";

export interface NormalizedRegion {
  region: OpenRegion;
  image: string;
  opacity: number;
  blur: number;
  veil: number;
  fit: "cover" | "contain";
  focusX: number;
  focusY: number;
}

function clamp(value: number | null | undefined, min: number, max: number, fallback: number) {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, value));
}

export function isOpenRegion(name: string): name is OpenRegion {
  return (OPEN_REGIONS as readonly string[]).includes(name);
}

/** `hasPanel`：主题设了 AI 回复底板（见 assistantPanelVeil.ts）。 */
export function normalizeRegion(
  region: OpenRegion,
  spec: Region,
  hasPanel = false,
): NormalizedRegion {
  const fallback = REGION_VEIL_FLOOR[region];
  const floor = (hasPanel ? REGION_VEIL_FLOOR_WITH_PANEL[region] : undefined) ?? fallback;
  return {
    region,
    image: spec.image,
    opacity: clamp(spec.opacity, REGION_OPACITY_MIN, REGION_OPACITY_MAX, REGION_OPACITY_MAX),
    blur: clamp(spec.blur, 0, REGION_BLUR_MAX, 0),
    veil: clamp(spec.veil, floor, REGION_VEIL_MAX, fallback),
    fit: spec.fit === "contain" ? "contain" : "cover",
    focusX: clamp(spec.focusX, 0, REGION_FOCUS_MAX, 50),
    focusY: clamp(spec.focusY, 0, REGION_FOCUS_MAX, 50),
  };
}

/** manifest.regions → 开放区块的规范值；未开放的区块与没有图片的项丢掉。 */
export function normalizeRegions(
  regions: Partial<Record<string, Region>> | null | undefined,
  hasPanel = false,
): NormalizedRegion[] {
  const out: NormalizedRegion[] = [];
  for (const name of OPEN_REGIONS) {
    const spec = regions?.[name];
    if (spec?.image) out.push(normalizeRegion(name, spec, hasPanel));
  }
  return out;
}

/** 不透明度并进面纱后的面纱强度（0～1）。 */
export function effectiveVeil(region: Pick<NormalizedRegion, "opacity" | "veil">): number {
  return 1 - region.opacity * (1 - region.veil);
}

function percent(value: number): string {
  return `${Math.round(value * 1000) / 10}%`;
}

/** `blob:` 地址只含 URL 安全字符，仍按 CSS 字符串转义一次。 */
function cssUrl(url: string): string {
  return `url("${url.replace(/["\\\n]/g, "")}")`;
}

/** 一个区块的样式；`url` 是已经处理好（必要时已模糊）的图片地址。 */
export function buildRegionCss(region: NormalizedRegion, url: string): string {
  const root = `${ROOT_GUARD} ${REGION_SELECTOR[region.region]}`;
  const veil = `color-mix(in srgb, ${REGION_BASE_COLOR[region.region]} ${percent(
    effectiveVeil(region),
  )}, transparent)`;
  const lines = [
    `${root} {`,
    `  background-image: linear-gradient(${veil}, ${veil}), ${cssUrl(url)};`,
    `  background-size: 100% 100%, ${region.fit};`,
    `  background-position: 0 0, ${region.focusX}% ${region.focusY}%;`,
    "  background-repeat: no-repeat;",
    "}",
  ];
  if (region.region !== "app") {
    lines.push(
      `${root} > * { --surface: transparent; --surface-app: transparent; }`,
      `${root} .workspace-pane-header { background-color: transparent; }`,
    );
  }
  return lines.join("\n");
}
