import {
  ANNOTATION_COLORS,
  HIGHLIGHT_FLASH_NAME,
  HIGHLIGHT_NAME_PREFIX,
  HIGHLIGHT_PICKED_NAME,
  HIGHLIGHT_REPLIED_NAME,
  type AnnotationColor,
} from "./constants";

/**
 * 用 CSS Custom Highlight API 画高亮：不改动 XMarkdown 渲染出的 DOM，避免和 React
 * 协调冲突，也不会干扰大纲的 MutationObserver。Highlight 名称是全局的，分屏时多个
 * 预览各自登记 range，这里合并后统一写入。
 */

type ColorRanges = Partial<Record<AnnotationColor, Range[]>>;

/** 叠在颜色之上的状态层：已有 Agent 回复、挑选模式里被选中。 */
export interface StateRanges {
  replied: Range[];
  picked: Range[];
}

const rangesByOwner = new Map<string, ColorRanges>();
const statesByOwner = new Map<string, StateRanges>();
const flashByOwner = new Map<string, Range>();

const STATE_LAYERS: ReadonlyArray<[keyof StateRanges, string]> = [
  ["replied", HIGHLIGHT_REPLIED_NAME],
  ["picked", HIGHLIGHT_PICKED_NAME],
];

interface HighlightRegistry {
  set: (name: string, highlight: object) => void;
  delete: (name: string) => void;
}

type HighlightCtor = new (...ranges: Range[]) => object;

function registry(): { highlights: HighlightRegistry; Highlight: HighlightCtor } | null {
  const css = globalThis.CSS as unknown as { highlights?: HighlightRegistry } | undefined;
  const Highlight = (globalThis as unknown as { Highlight?: HighlightCtor }).Highlight;
  return css?.highlights && Highlight ? { highlights: css.highlights, Highlight } : null;
}

/** 当前 WebView 是否支持高亮绘制；不支持时备注面板照常可用，只是正文里不着色。 */
export function supportsHighlights(): boolean {
  return registry() !== null;
}

function repaint() {
  const api = registry();
  if (!api) return;
  for (const color of ANNOTATION_COLORS) {
    const ranges = Array.from(rangesByOwner.values()).flatMap((byColor) => byColor[color] ?? []);
    const name = HIGHLIGHT_NAME_PREFIX + color;
    if (ranges.length > 0) api.highlights.set(name, new api.Highlight(...ranges));
    else api.highlights.delete(name);
  }
  for (const [key, name] of STATE_LAYERS) {
    const ranges = Array.from(statesByOwner.values()).flatMap((states) => states[key]);
    if (ranges.length > 0) api.highlights.set(name, new api.Highlight(...ranges));
    else api.highlights.delete(name);
  }
  const flashes = Array.from(flashByOwner.values());
  if (flashes.length > 0) api.highlights.set(HIGHLIGHT_FLASH_NAME, new api.Highlight(...flashes));
  else api.highlights.delete(HIGHLIGHT_FLASH_NAME);
}

export function setOwnerHighlights(owner: string, ranges: ColorRanges) {
  rangesByOwner.set(owner, ranges);
  repaint();
}

export function setOwnerStates(owner: string, states: StateRanges) {
  statesByOwner.set(owner, states);
  repaint();
}

export function setOwnerFlash(owner: string, range: Range | null) {
  if (range) flashByOwner.set(owner, range);
  else flashByOwner.delete(owner);
  repaint();
}

export function clearOwner(owner: string) {
  rangesByOwner.delete(owner);
  statesByOwner.delete(owner);
  flashByOwner.delete(owner);
  repaint();
}
