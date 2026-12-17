/**
 * 宿主拖拽会话：高亮与预览跟随指针、松手投递，以及宿主自己的取消（Esc、失焦、隐藏、超时、
 * 来源卸载、被新会话顶替）和主窗口原生指针。登记表用真实实现，elementFromPoint 模拟。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  hoverPluginChipTargetAt,
  LOCAL_FILE_DROPZONE_ATTR,
  registerChatDropTarget,
  type ChatDropTarget,
} from "../../../platform/chatDropTargets";
import {
  PLUGIN_CHIP_DRAG_CANCEL_REASON,
  PLUGIN_CHIP_DRAG_LIVENESS_POLL_MS,
  PLUGIN_CHIP_DRAG_MAX_MS,
  PLUGIN_CHIP_DRAG_PREVIEW_ATTR,
  PLUGIN_CHIP_DRAG_PREVIEW_OFFSET_X_PX,
  PLUGIN_CHIP_DRAG_PREVIEW_OFFSET_Y_PX,
} from "./constants";
import {
  beginPluginChipDrag,
  cancelPluginChipDrag,
  endPluginChipDrag,
  isPluginChipDragActive,
  movePluginChipDrag,
  type BeginPluginChipDragInput,
  type PluginChipDragOutcome,
} from "./pluginChipDragSession";
import type { PluginChatChipDecl } from "./pluginChipPort";

const IN_ZONE = { x: 20, y: 20 };
const OUTSIDE = { x: 900, y: 900 };
const DECL: PluginChatChipDecl = {
  chipId: "card",
  title: "示例卡",
  description: null,
  iconDataUrl: null,
  publisher: null,
  open: { kind: "none", id: null },
  pluginId: "dev.demo",
  pluginName: "演示插件",
  verified: true,
};
const originalElementFromPoint = document.elementFromPoint;

let pane: ChatDropTarget & { onDropPluginChip: ReturnType<typeof vi.fn> };
let unregister: () => void;
let sequence = 0;

beforeEach(() => {
  const zone = document.createElement("div");
  zone.setAttribute(LOCAL_FILE_DROPZONE_ATTR, "");
  const elsewhere = document.createElement("div");
  document.body.append(zone, elsewhere);
  document.elementFromPoint = vi.fn((x: number) => (x === IN_ZONE.x ? zone : elsewhere));
  pane = { onDrop: vi.fn(), setActive: vi.fn(), onDropPluginChip: vi.fn(() => true) };
  unregister = registerChatDropTarget(pane);
});

afterEach(() => {
  unregister();
  vi.useRealTimers();
  vi.restoreAllMocks();
  document.elementFromPoint = originalElementFromPoint;
  document.body.innerHTML = "";
});

function begin(extra: Partial<BeginPluginChipDragInput> = {}) {
  sequence += 1;
  const dragId = `drag-${sequence}`;
  const outcomes: PluginChipDragOutcome[] = [];
  beginPluginChipDrag({
    dragId,
    draft: { pluginId: DECL.pluginId, chipId: DECL.chipId },
    source: "window",
    decl: DECL,
    onSettled: (outcome) => outcomes.push(outcome),
    ...extra,
  });
  return { dragId, outcomes };
}

function preview(): HTMLElement | null {
  return document.querySelector<HTMLElement>(`[${PLUGIN_CHIP_DRAG_PREVIEW_ATTR}]`);
}

function pointer(type: string, point: { x: number; y: number }, buttons: number) {
  window.dispatchEvent(new MouseEvent(type, { clientX: point.x, clientY: point.y, buttons }));
}

describe("拖拽会话：跟随与松手", () => {
  it("move 点亮目标、预览跟随指针；松手投递并收尾", () => {
    const { dragId, outcomes } = begin();
    movePluginChipDrag(dragId, IN_ZONE);
    expect(pane.setActive).toHaveBeenLastCalledWith(true);
    const node = preview();
    expect(node?.style.visibility).toBe("visible");
    expect(node?.style.transform).toBe(
      `translate(${IN_ZONE.x + PLUGIN_CHIP_DRAG_PREVIEW_OFFSET_X_PX}px, ${IN_ZONE.y + PLUGIN_CHIP_DRAG_PREVIEW_OFFSET_Y_PX}px)`,
    );
    expect(node?.textContent).toContain(DECL.title);

    expect(endPluginChipDrag(dragId, IN_ZONE)).toEqual({ inserted: true });
    expect(pane.onDropPluginChip).toHaveBeenCalledWith(
      { pluginId: DECL.pluginId, chipId: DECL.chipId },
      IN_ZONE,
    );
    expect(outcomes).toEqual([{ inserted: true }]);
    expect(preview()).toBeNull();
    expect(isPluginChipDragActive(dragId)).toBe(false);
  });

  it("指针离开主窗口（point=null）：撤高亮、藏预览", () => {
    const { dragId } = begin();
    movePluginChipDrag(dragId, IN_ZONE);
    movePluginChipDrag(dragId, null);
    expect(pane.setActive).toHaveBeenLastCalledWith(false);
    expect(preview()?.style.visibility).toBe("hidden");
    cancelPluginChipDrag(dragId, PLUGIN_CHIP_DRAG_CANCEL_REASON.PLUGIN);
  });

  it("松手没命中：inserted=false、原因 no_target", () => {
    const { dragId, outcomes } = begin();
    expect(endPluginChipDrag(dragId, OUTSIDE)).toEqual({ inserted: false });
    expect(outcomes).toEqual([
      { inserted: false, reason: PLUGIN_CHIP_DRAG_CANCEL_REASON.NO_TARGET },
    ]);
    expect(pane.onDropPluginChip).not.toHaveBeenCalled();
  });

  it("drag_id 不匹配的 move / end 不生效", () => {
    const { dragId, outcomes } = begin();
    expect(endPluginChipDrag("other", IN_ZONE)).toEqual({ inserted: false });
    expect(isPluginChipDragActive(dragId)).toBe(true);
    expect(outcomes).toEqual([]);
    cancelPluginChipDrag(dragId, PLUGIN_CHIP_DRAG_CANCEL_REASON.PLUGIN);
  });
});

describe("拖拽会话：宿主取消", () => {
  it("Esc", () => {
    const { dragId, outcomes } = begin();
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    expect(outcomes).toEqual([{ inserted: false, reason: PLUGIN_CHIP_DRAG_CANCEL_REASON.ESCAPE }]);
    expect(isPluginChipDragActive(dragId)).toBe(false);
  });

  it("Esc 取消、松在 iframe 上（主窗口没有 pointerup）：再开一次能正常命中", () => {
    vi.useFakeTimers();
    const first = begin();
    movePluginChipDrag(first.dragId, IN_ZONE);
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    vi.runAllTimers();
    expect(first.outcomes).toEqual([
      { inserted: false, reason: PLUGIN_CHIP_DRAG_CANCEL_REASON.ESCAPE },
    ]);

    const second = begin();
    movePluginChipDrag(second.dragId, IN_ZONE);
    expect(pane.setActive).toHaveBeenLastCalledWith(true);
    expect(endPluginChipDrag(second.dragId, IN_ZONE)).toEqual({ inserted: true });
    expect(second.outcomes).toEqual([{ inserted: true }]);
  });

  it("底座停在「已取消」（上一次拖拽 Esc 后没等到 pointerup）：begin 先复位，松手能命中", () => {
    vi.useFakeTimers();
    hoverPluginChipTargetAt(IN_ZONE.x, IN_ZONE.y);
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    vi.runAllTimers();
    expect(hoverPluginChipTargetAt(IN_ZONE.x, IN_ZONE.y)).toBe(false);

    const { dragId, outcomes } = begin();
    movePluginChipDrag(dragId, IN_ZONE);
    expect(endPluginChipDrag(dragId, IN_ZONE)).toEqual({ inserted: true });
    expect(outcomes).toEqual([{ inserted: true }]);
  });

  it("会话结束后不留取消状态：拖拽中底座被 Esc 置为已取消，会话一结束就能再命中", () => {
    vi.useFakeTimers();
    // 先点亮：底座的 Esc 监听先于会话登记，Esc 时它先把底座置为已取消，会话收尾要把它清掉。
    hoverPluginChipTargetAt(IN_ZONE.x, IN_ZONE.y);
    const { dragId } = begin();
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    vi.runAllTimers();
    expect(isPluginChipDragActive(dragId)).toBe(false);
    expect(hoverPluginChipTargetAt(IN_ZONE.x, IN_ZONE.y)).toBe(true);
  });

  it("失焦：整个文档没焦点才取消，焦点进了 iframe 不算", () => {
    vi.useFakeTimers();
    const hasFocus = vi.spyOn(document, "hasFocus").mockReturnValue(true);
    const { dragId, outcomes } = begin();
    window.dispatchEvent(new Event("blur"));
    vi.advanceTimersByTime(0);
    expect(isPluginChipDragActive(dragId)).toBe(true);

    hasFocus.mockReturnValue(false);
    window.dispatchEvent(new Event("blur"));
    vi.advanceTimersByTime(0);
    expect(outcomes).toEqual([{ inserted: false, reason: PLUGIN_CHIP_DRAG_CANCEL_REASON.BLUR }]);
  });

  it("页面隐藏", () => {
    vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    const { outcomes } = begin();
    document.dispatchEvent(new Event("visibilitychange"));
    expect(outcomes).toEqual([{ inserted: false, reason: PLUGIN_CHIP_DRAG_CANCEL_REASON.HIDDEN }]);
  });

  it("超时：超过总时长即取消，之后的 end 不再投递", () => {
    vi.useFakeTimers();
    const { dragId, outcomes } = begin();
    vi.advanceTimersByTime(PLUGIN_CHIP_DRAG_MAX_MS - 1);
    expect(isPluginChipDragActive(dragId)).toBe(true);
    vi.advanceTimersByTime(1);
    expect(outcomes).toEqual([{ inserted: false, reason: PLUGIN_CHIP_DRAG_CANCEL_REASON.TIMEOUT }]);
    expect(endPluginChipDrag(dragId, IN_ZONE)).toEqual({ inserted: false });
    expect(pane.onDropPluginChip).not.toHaveBeenCalled();
  });

  it("来源界面卸载", () => {
    vi.useFakeTimers();
    let alive = true;
    const { outcomes } = begin({ isSourceAlive: () => alive });
    vi.advanceTimersByTime(PLUGIN_CHIP_DRAG_LIVENESS_POLL_MS);
    expect(outcomes).toEqual([]);
    alive = false;
    vi.advanceTimersByTime(PLUGIN_CHIP_DRAG_LIVENESS_POLL_MS);
    expect(outcomes).toEqual([
      { inserted: false, reason: PLUGIN_CHIP_DRAG_CANCEL_REASON.UNMOUNTED },
    ]);
  });

  it("新会话顶替旧会话", () => {
    const first = begin();
    const second = begin();
    expect(first.outcomes).toEqual([
      { inserted: false, reason: PLUGIN_CHIP_DRAG_CANCEL_REASON.SUPERSEDED },
    ]);
    expect(isPluginChipDragActive(second.dragId)).toBe(true);
    expect(document.querySelectorAll(`[${PLUGIN_CHIP_DRAG_PREVIEW_ATTR}]`)).toHaveLength(1);
    cancelPluginChipDrag(second.dragId, PLUGIN_CHIP_DRAG_CANCEL_REASON.PLUGIN);
  });
});

describe("拖拽会话：主窗口原生指针（source=surface）", () => {
  it("指针出了 iframe：会话自己读主窗口的 move / up", () => {
    const { outcomes } = begin({ source: "surface" });
    pointer("pointermove", IN_ZONE, 1);
    expect(pane.setActive).toHaveBeenLastCalledWith(true);
    pointer("pointerup", IN_ZONE, 0);
    expect(outcomes).toEqual([{ inserted: true }]);
  });

  it("move 时按键已松开（松在窗口外）：按 released 取消", () => {
    const { outcomes } = begin({ source: "surface" });
    pointer("pointermove", IN_ZONE, 0);
    expect(outcomes).toEqual([
      { inserted: false, reason: PLUGIN_CHIP_DRAG_CANCEL_REASON.RELEASED },
    ]);
  });

  it("独立窗口来源不听主窗口指针", () => {
    const { dragId, outcomes } = begin({ source: "window" });
    pointer("pointerup", IN_ZONE, 0);
    expect(outcomes).toEqual([]);
    cancelPluginChipDrag(dragId, PLUGIN_CHIP_DRAG_CANCEL_REASON.PLUGIN);
  });
});
