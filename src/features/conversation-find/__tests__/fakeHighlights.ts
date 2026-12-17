/** jsdom 没有 CSS Custom Highlight API：测试里装一个记录 Range 的最小实现。 */
import { FIND_HIGHLIGHT_CURRENT, FIND_HIGHLIGHT_MATCH } from "../constants";

export class FakeHighlight {
  readonly ranges: Range[];
  priority = 0;
  constructor(...ranges: Range[]) {
    this.ranges = ranges;
  }
}

export interface InstalledHighlights {
  registry: Map<string, FakeHighlight>;
  matchTexts: () => string[];
  currentText: () => string | null;
  uninstall: () => void;
}

export function installFakeHighlights(): InstalledHighlights {
  const registry = new Map<string, FakeHighlight>();
  const g = globalThis as unknown as Record<string, unknown>;
  const css = (g.CSS ?? {}) as Record<string, unknown>;
  const previousCss = g.CSS;
  const previousHighlight = g.Highlight;
  g.CSS = { ...css, highlights: registry };
  g.Highlight = FakeHighlight;
  return {
    registry,
    matchTexts: () =>
      (registry.get(FIND_HIGHLIGHT_MATCH)?.ranges ?? []).map((range) => range.toString()),
    currentText: () => registry.get(FIND_HIGHLIGHT_CURRENT)?.ranges[0]?.toString() ?? null,
    uninstall: () => {
      g.CSS = previousCss;
      g.Highlight = previousHighlight;
    },
  };
}

/** 等 MutationObserver 回调与 rAF（setup 里 rAF 是 setTimeout 0）。 */
export async function flushFrames(count = 2): Promise<void> {
  for (let i = 0; i < count; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
}
