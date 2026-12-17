import { describe, expect, it } from "vitest";
import { MONACO_SCROLLBAR_SIZE } from "../../components/editor/constants";
import { ARTIFACT_DRAWER_INSET_PX } from "../../features/agent-outputs/drawerConstants";
import {
  PANE_SCROLLBAR_SIZE_PX,
  PANE_SCROLLBAR_THUMB_HOVER_PX,
  PANE_SCROLLBAR_THUMB_PX,
} from "./paneScrollbarMetrics";
import {
  SPLITTER_BAR_WIDTH_REM,
  SPLITTER_HIT_AFTER_REM,
  SPLITTER_HIT_TARGET_REM,
  SPLITTER_PLACEMENT,
  splitterHitSpanRem,
  splitterHitStartCss,
  splitterHitThicknessCss,
} from "./splitterMetrics";

/** CSS 默认根字号；常量层按它把 rem 换成 px 比较。 */
const REM_BASE_PX = 16;

describe("分隔条与贴边滚动条的常量（方案 C）", () => {
  it("贴分界线的热区：伸进前一块 0，伸进后一块大于 0", () => {
    const span = splitterHitSpanRem(SPLITTER_PLACEMENT.AFTER);
    expect(span.startRem).toBe(0);
    expect(span.endRem).toBeGreaterThan(0);
    expect(span.endRem).toBe(SPLITTER_HIT_AFTER_REM);
    expect(SPLITTER_HIT_AFTER_REM * REM_BASE_PX).toBe(5);
  });

  it("热区起点 / 厚度的 CSS 由同一区间算出", () => {
    expect(splitterHitStartCss("100%")).toBe("calc(100% + 0rem)");
    expect(splitterHitThicknessCss()).toBe(`${SPLITTER_HIT_AFTER_REM}rem`);
  });

  it("自己有缝的热区以缝的中线对称", () => {
    const span = splitterHitSpanRem(SPLITTER_PLACEMENT.GAP);
    expect(span.startRem).toBe(-span.endRem);
    expect(span.endRem - span.startRem).toBe(SPLITTER_HIT_TARGET_REM);
  });

  it("滑块：平时 < 悬停 ≤ 占位", () => {
    expect(PANE_SCROLLBAR_THUMB_PX).toBeLessThan(PANE_SCROLLBAR_THUMB_HOVER_PX);
    expect(PANE_SCROLLBAR_THUMB_HOVER_PX).toBeLessThanOrEqual(PANE_SCROLLBAR_SIZE_PX);
    // 透明边按 (占位 − 滑块) / 2 算，必须是整像素才不会糊边。
    expect((PANE_SCROLLBAR_SIZE_PX - PANE_SCROLLBAR_THUMB_PX) % 2).toBe(0);
    expect((PANE_SCROLLBAR_SIZE_PX - PANE_SCROLLBAR_THUMB_HOVER_PX) % 2).toBe(0);
  });

  it("Monaco 竖向轨道不小于贴边滚动条占位", () => {
    expect(MONACO_SCROLLBAR_SIZE).toBeGreaterThanOrEqual(PANE_SCROLLBAR_SIZE_PX);
  });

  it("产物窗口的缝不小于它的热区宽", () => {
    expect(ARTIFACT_DRAWER_INSET_PX).toBeGreaterThanOrEqual(SPLITTER_HIT_TARGET_REM * REM_BASE_PX);
  });

  it("悬停短条比热区细（压在分界线上，不当热区用）", () => {
    expect(SPLITTER_BAR_WIDTH_REM).toBeLessThan(SPLITTER_HIT_AFTER_REM);
  });
});
