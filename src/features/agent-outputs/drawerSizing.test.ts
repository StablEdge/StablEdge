import { describe, expect, it } from "vitest";
import { CONVERSATION_MIN_WIDTH } from "../chat-workspace/project-files/constants";
import {
  ARTIFACT_DRAWER_DEFAULT_WIDTH_PX,
  ARTIFACT_DRAWER_DOCK_MIN_CONTAINER_PX,
  ARTIFACT_DRAWER_GAP_PX,
  ARTIFACT_DRAWER_KEY_STEP_PX,
  ARTIFACT_DRAWER_MAX_WIDTH_CAP_PX,
  ARTIFACT_DRAWER_MIN_WIDTH_PX,
  artifactDrawerDockMaxPx,
  artifactDrawerDockWidthPx,
  artifactDrawerDragWidth,
  artifactDrawerFloatWidthPx,
  artifactDrawerGeometry,
  artifactDrawerKeyWidth,
  artifactDrawerWidthFromPref,
  artifactDrawerWidthPercent,
} from "./drawerSizing";

describe("drawerSizing", () => {
  it("偏好值：缺失或非法用默认，越界夹到 [最小, 绝对上限]，取整数", () => {
    expect(artifactDrawerWidthFromPref(undefined)).toBe(ARTIFACT_DRAWER_DEFAULT_WIDTH_PX);
    expect(artifactDrawerWidthFromPref("abc")).toBe(ARTIFACT_DRAWER_DEFAULT_WIDTH_PX);
    expect(artifactDrawerWidthFromPref("100")).toBe(ARTIFACT_DRAWER_MIN_WIDTH_PX);
    expect(artifactDrawerWidthFromPref("9999")).toBe(ARTIFACT_DRAWER_MAX_WIDTH_CAP_PX);
    expect(artifactDrawerWidthFromPref("480")).toBe(480);
  });

  it("常驻上限 = min(720, 对话区一半, 对话区 − 间隔 − 540)", () => {
    expect(artifactDrawerDockMaxPx(3072)).toBe(ARTIFACT_DRAWER_MAX_WIDTH_CAP_PX);
    expect(artifactDrawerDockMaxPx(1600)).toBe(ARTIFACT_DRAWER_MAX_WIDTH_CAP_PX);
    expect(artifactDrawerDockMaxPx(1200)).toBe(600);
    expect(artifactDrawerDockMaxPx(1000)).toBe(
      1000 - ARTIFACT_DRAWER_GAP_PX - CONVERSATION_MIN_WIDTH,
    );
  });

  it("能否常驻：放得下保存的宽度就用它；放不下先缩；缩到最小仍放不下退回浮层", () => {
    expect(artifactDrawerDockWidthPx(1920, 480)).toBe(480);
    // 1000 − 24 − 540 = 436：480 缩到 436。
    expect(artifactDrawerDockWidthPx(1000, 480)).toBe(436);
    expect(artifactDrawerDockWidthPx(ARTIFACT_DRAWER_DOCK_MIN_CONTAINER_PX, 480)).toBe(
      ARTIFACT_DRAWER_MIN_WIDTH_PX,
    );
    expect(artifactDrawerDockWidthPx(ARTIFACT_DRAWER_DOCK_MIN_CONTAINER_PX - 1, 480)).toBeNull();
    // 保存的宽度超过对话区一半：先夹到上限。
    expect(artifactDrawerDockWidthPx(1300, 720)).toBe(650);
  });

  it("常驻下限由公式算出，不再写死 820", () => {
    expect(ARTIFACT_DRAWER_DOCK_MIN_CONTAINER_PX).toBe(
      ARTIFACT_DRAWER_MIN_WIDTH_PX + ARTIFACT_DRAWER_GAP_PX + CONVERSATION_MIN_WIDTH,
    );
  });

  it("浮层宽度：沿用保存的宽度，不超过对话区一半、不小于最小；太窄时沿用 100% − 间隔", () => {
    expect(artifactDrawerFloatWidthPx(1920, 480)).toBe(480);
    expect(artifactDrawerFloatWidthPx(700, 480)).toBe(350);
    expect(artifactDrawerFloatWidthPx(400, 480)).toBe(ARTIFACT_DRAWER_MIN_WIDTH_PX);
    expect(
      artifactDrawerFloatWidthPx(ARTIFACT_DRAWER_MIN_WIDTH_PX + ARTIFACT_DRAWER_GAP_PX, 480),
    ).toBe(ARTIFACT_DRAWER_MIN_WIDTH_PX);
    expect(
      artifactDrawerFloatWidthPx(ARTIFACT_DRAWER_MIN_WIDTH_PX + ARTIFACT_DRAWER_GAP_PX - 1, 480),
    ).toBeNull();
  });

  it("几何汇总：未固定时浮层不让位以外的宽度；固定但放不下退回浮层", () => {
    const docked = artifactDrawerGeometry(1920, 480, true);
    expect(docked).toMatchObject({ canDock: true, docked: true, widthPx: 480 });
    expect(docked.reservePx).toBe(480 + ARTIFACT_DRAWER_GAP_PX);

    const floating = artifactDrawerGeometry(1920, 480, false);
    expect(floating).toMatchObject({ canDock: true, docked: false, widthPx: 480 });

    const fallback = artifactDrawerGeometry(800, 480, true);
    expect(fallback).toMatchObject({ canDock: false, docked: false, widthPx: 400 });

    const tiny = artifactDrawerGeometry(200, 480, true);
    expect(tiny.widthPx).toBeNull();
  });

  it("拖动：指针往左变宽，夹在 [最小, 上限]，到对话区下限就拖不动", () => {
    expect(artifactDrawerDragWidth(360, 1000, 880, 720)).toBe(480);
    expect(artifactDrawerDragWidth(360, 1000, 0, 500)).toBe(500);
    expect(artifactDrawerDragWidth(360, 1000, 2000, 720)).toBe(ARTIFACT_DRAWER_MIN_WIDTH_PX);
  });

  it("键盘：← 变宽、→ 变窄（按屏幕方向，RTL 下也一样），Home/End 到最小/最大，其它键不处理", () => {
    expect(artifactDrawerKeyWidth("ArrowLeft", 360, 720)).toBe(360 + ARTIFACT_DRAWER_KEY_STEP_PX);
    expect(artifactDrawerKeyWidth("ArrowRight", 360, 720)).toBe(360 - ARTIFACT_DRAWER_KEY_STEP_PX);
    expect(artifactDrawerKeyWidth("ArrowLeft", 715, 720)).toBe(720);
    expect(artifactDrawerKeyWidth("ArrowRight", 285, 720)).toBe(ARTIFACT_DRAWER_MIN_WIDTH_PX);
    expect(artifactDrawerKeyWidth("Home", 500, 720)).toBe(ARTIFACT_DRAWER_MIN_WIDTH_PX);
    expect(artifactDrawerKeyWidth("End", 500, 720)).toBe(720);
    expect(artifactDrawerKeyWidth("Enter", 500, 720)).toBeNull();
  });

  it("百分比角标：宽度占对话区的整数百分比", () => {
    expect(artifactDrawerWidthPercent(480, 1600)).toBe(30);
    expect(artifactDrawerWidthPercent(480, 0)).toBe(0);
  });
});
