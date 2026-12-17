import { describe, expect, it } from "vitest";
import { TASK_BUILDER_FLOATING, TASK_BUILDER_PANEL } from "../constants";
import {
  defaultTaskBuilderFloatingPosition,
  resolveTaskBuilderFloatingRect,
  restoreTaskBuilderFloating,
  TASK_BUILDER_FLOATING_DEFAULT_SIZE,
} from "./taskBuilderFloating";

const VIEWPORT = { width: 1440, height: 900 };
const SIZE = { width: 420, height: 560 };
const TOP = TASK_BUILDER_FLOATING.titlebarInset;

function fullyVisible(
  rect: { position: { x: number; y: number }; size: { width: number; height: number } },
  viewport: { width: number; height: number },
) {
  return (
    rect.position.x >= 0 &&
    rect.position.y >= TOP &&
    rect.position.x + rect.size.width <= viewport.width &&
    rect.position.y + rect.size.height <= viewport.height
  );
}

describe("taskBuilderFloating", () => {
  it("首次浮出放在视口右上角、标题栏下方", () => {
    const position = defaultTaskBuilderFloatingPosition(VIEWPORT, SIZE);
    expect(position).toEqual({
      x: VIEWPORT.width - SIZE.width - TASK_BUILDER_FLOATING.edgeMargin,
      y: TOP + TASK_BUILDER_FLOATING.edgeMargin,
    });
  });

  it("没摆过（null）时显示矩形取默认位", () => {
    const rect = resolveTaskBuilderFloatingRect(null, SIZE, VIEWPORT);
    expect(rect.position).toEqual(defaultTaskBuilderFloatingPosition(VIEWPORT, SIZE));
    expect(rect.size).toEqual(SIZE);
  });

  it("位置在视口外时夹回视口内，且不压进标题栏", () => {
    const rect = resolveTaskBuilderFloatingRect({ x: 5000, y: -200 }, SIZE, VIEWPORT);
    expect(rect.position).toEqual({ x: VIEWPORT.width - SIZE.width, y: TOP });
    expect(fullyVisible(rect, VIEWPORT)).toBe(true);
  });

  it("视口变小（如右侧栏出现、窗口缩小）后仍完整可见", () => {
    const placed = resolveTaskBuilderFloatingRect({ x: 1000, y: 300 }, SIZE, VIEWPORT);
    const narrow = { width: 1024, height: 700 };
    const rect = resolveTaskBuilderFloatingRect(placed.position, placed.size, narrow);
    expect(fullyVisible(rect, narrow)).toBe(true);
    expect(rect.size).toEqual(SIZE);
  });

  it("恢复持久化：合法值按视口夹紧位置，尺寸保留", () => {
    const restored = restoreTaskBuilderFloating(
      { floatingPosition: { x: 3000, y: 3000 }, floatingSize: { width: 600, height: 700 } },
      VIEWPORT,
    );
    expect(restored.floatingSize).toEqual({ width: 600, height: 700 });
    expect(restored.floatingPosition).toEqual({
      x: VIEWPORT.width - 600,
      y: VIEWPORT.height - 700,
    });
  });

  it("恢复持久化：没有位置保持 null，尺寸缺失回默认", () => {
    expect(restoreTaskBuilderFloating({ panelMode: "floating" }, VIEWPORT)).toEqual({
      floatingPosition: null,
      floatingSize: TASK_BUILDER_FLOATING_DEFAULT_SIZE,
    });
    expect(restoreTaskBuilderFloating(undefined, VIEWPORT).floatingPosition).toBeNull();
  });

  it("恢复持久化：坏值丢弃，过小尺寸抬到最小值", () => {
    const restored = restoreTaskBuilderFloating(
      {
        floatingPosition: { x: "12", y: Number.NaN },
        floatingSize: { width: 10, height: 20 },
      },
      VIEWPORT,
    );
    expect(restored.floatingPosition).toBeNull();
    expect(restored.floatingSize).toEqual({
      width: TASK_BUILDER_PANEL.minWidth,
      height: TASK_BUILDER_PANEL.minHeight,
    });
    expect(
      restoreTaskBuilderFloating({ floatingSize: { width: -1, height: 400 } }, VIEWPORT)
        .floatingSize,
    ).toEqual(TASK_BUILDER_FLOATING_DEFAULT_SIZE);
  });

  it("恢复持久化不按小视口缩小用户调好的尺寸", () => {
    const small = { width: 800, height: 500 };
    const restored = restoreTaskBuilderFloating(
      { floatingPosition: { x: 0, y: 0 }, floatingSize: { width: 700, height: 800 } },
      small,
    );
    expect(restored.floatingSize).toEqual({ width: 700, height: 800 });
  });
});
