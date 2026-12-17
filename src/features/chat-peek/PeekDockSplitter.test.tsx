import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { readSplitterHitStart } from "../../shared/ui/__fixtures__/splitterHitProbe";
import { PEEK_DOCK_GAP_PX } from "./constants";
import { PEEK_DOCK_SIDE, type PeekDockSettings } from "./peekDockPrefs";
import { dockPeek, peekSplitterBoundaryX } from "./peekGeometry";
import { PeekDockSplitter } from "./PeekDockSplitter";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

const frame = { left: 100, top: 50, width: 1600, height: 800 };
const wide = { left: 400, top: 50, width: 1300, height: 800 };
// 真实调用传 PEEK_DOCK_GAP_PX（0）：800 × 0.4 = 320，剩 480 < 540 → 浮层；
// 1300 × 0.4 = 520，剩 780 ≥ 540 → 停靠。
const narrow = { ...wide, width: 800 };
const MIN_W = 540;

const CASES: {
  name: string;
  conversation: typeof wide;
  settings: PeekDockSettings;
  overlay: boolean;
}[] = [
  {
    name: "停靠左",
    conversation: wide,
    settings: { side: PEEK_DOCK_SIDE.LEFT, ratio: 0.4 },
    overlay: false,
  },
  {
    name: "停靠右",
    conversation: wide,
    settings: { side: PEEK_DOCK_SIDE.RIGHT, ratio: 0.4 },
    overlay: false,
  },
  {
    name: "浮层左",
    conversation: narrow,
    settings: { side: PEEK_DOCK_SIDE.LEFT, ratio: 0.4 },
    overlay: true,
  },
  {
    name: "浮层右",
    conversation: narrow,
    settings: { side: PEEK_DOCK_SIDE.RIGHT, ratio: 0.4 },
    overlay: true,
  },
];

function renderSplitter(conversation: typeof wide, settings: PeekDockSettings) {
  const dock = dockPeek(frame, conversation, settings, MIN_W, PEEK_DOCK_GAP_PX);
  render(
    <PeekDockSplitter
      dock={dock}
      settings={settings}
      conversationRef={{ current: null }}
      resizing={false}
      onResizeStart={() => {}}
      onResize={() => {}}
      onResizeEnd={() => {}}
    />,
  );
  return { dock, hit: readSplitterHitStart(screen.getByRole("separator")) };
}

describe("PeekDockSplitter 热区", () => {
  it.each(CASES)(
    "$name：热区从分界线起向右伸，不伸进前一块",
    ({ conversation, settings, overlay }) => {
      const { dock, hit } = renderSplitter(conversation, settings);
      expect(dock.overlay).toBe(overlay);
      expect(hit.boundary).toBe(`${peekSplitterBoundaryX(dock.region, settings)}px`);
      expect(hit.offsetRem).toBeGreaterThanOrEqual(0);
    },
  );

  it("停在左侧时热区落在临时编辑器外面，不盖住它贴边的滚动条", () => {
    const settings = CASES[0].settings;
    for (const conversation of [wide, narrow]) {
      const dock = dockPeek(frame, conversation, settings, MIN_W, PEEK_DOCK_GAP_PX);
      expect(peekSplitterBoundaryX(dock.region, settings)).toBe(
        dock.region.left + dock.region.width,
      );
    }
  });

  it("停在右侧时分界线是临时编辑器的左边缘，热区不伸进对话的滚动条", () => {
    const settings = CASES[1].settings;
    for (const conversation of [wide, narrow]) {
      const dock = dockPeek(frame, conversation, settings, MIN_W, PEEK_DOCK_GAP_PX);
      expect(peekSplitterBoundaryX(dock.region, settings)).toBe(dock.region.left);
    }
  });

  it("停靠时画常驻边线（边线 + 悬停短条）", () => {
    const { dock } = renderSplitter(wide, CASES[0].settings);
    expect(dock.overlay).toBe(false);
    expect(screen.getByRole("separator").querySelectorAll("span")).toHaveLength(2);
  });

  it("浮层时不画常驻边线（只有悬停短条）", () => {
    const { dock } = renderSplitter(narrow, CASES[2].settings);
    expect(dock.overlay).toBe(true);
    expect(screen.getByRole("separator").querySelectorAll("span")).toHaveLength(1);
  });
});
