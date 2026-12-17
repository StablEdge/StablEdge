import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  CHAT_COLUMN_CUSTOM_MAX_PX,
  CHAT_COLUMN_CUSTOM_MIN_PX,
  CHAT_COLUMN_WIDTH_CUSTOM,
  CHAT_COLUMN_WIDTH_MODES,
  CHAT_COLUMN_WIDTHS,
  DEFAULT_CHAT_COLUMN_CUSTOM_WIDTH_PX,
  DEFAULT_CHAT_COLUMN_WIDTH,
  DEFAULT_CHAT_COLUMN_WIDTH_STATE,
  clampChatColumnCustomWidth,
  customChatColumnWidthState,
  resolveChatColumnCustomWidth,
  resolveChatColumnWidth,
} from "../../../shared/theme/chatLayout";
import { chatColumnLayoutKey, effectiveChatColumnWidth } from "./chatColumnTier";
import {
  CHAT_COLUMN_RESIZE_KEY_STEP_PX,
  FALLBACK_ROOT_FONT_PX,
  WHEEL_LINE_PX,
  chatColumnAvailPx,
  chatColumnDragWidth,
  chatColumnKeyWidth,
  wheelDeltaScale,
} from "./columnResize";
import {
  CHAT_COLUMN_CAP_VAR,
  CHAT_COLUMN_CONTAINER_CLASS,
  CHAT_COLUMN_CUSTOM_VAR,
  CHAT_COLUMN_INLINE_PAD_REM,
  CHAT_COLUMN_MAX_REM,
  CHAT_NAV_GUTTER_PX,
  CHAT_TIER_ATTR,
} from "./constants";

describe("自定义列宽的取值", () => {
  it("上下限与默认值：下限 560（输入框操作栏不切紧凑）、默认 768（= 标准档 48rem）", () => {
    expect(CHAT_COLUMN_CUSTOM_MIN_PX).toBe(560);
    expect(CHAT_COLUMN_CUSTOM_MAX_PX).toBe(3840);
    expect(DEFAULT_CHAT_COLUMN_CUSTOM_WIDTH_PX).toBe(CHAT_COLUMN_MAX_REM.standard * 16);
  });

  it("夹取到 [下限, min(上限, 可用宽度)] 并取整；可用宽度比下限还窄时取下限", () => {
    expect(clampChatColumnCustomWidth(100)).toBe(CHAT_COLUMN_CUSTOM_MIN_PX);
    expect(clampChatColumnCustomWidth(99999)).toBe(CHAT_COLUMN_CUSTOM_MAX_PX);
    expect(clampChatColumnCustomWidth(900.6)).toBe(901);
    expect(clampChatColumnCustomWidth(2000, 1200)).toBe(1200);
    expect(clampChatColumnCustomWidth(900, 400)).toBe(CHAT_COLUMN_CUSTOM_MIN_PX);
  });

  it("持久化值：非数字 / 非有限数回到默认，越界夹取", () => {
    expect(resolveChatColumnCustomWidth(undefined)).toBe(DEFAULT_CHAT_COLUMN_CUSTOM_WIDTH_PX);
    expect(resolveChatColumnCustomWidth("900")).toBe(DEFAULT_CHAT_COLUMN_CUSTOM_WIDTH_PX);
    expect(resolveChatColumnCustomWidth(Number.NaN)).toBe(DEFAULT_CHAT_COLUMN_CUSTOM_WIDTH_PX);
    expect(resolveChatColumnCustomWidth(Infinity)).toBe(DEFAULT_CHAT_COLUMN_CUSTOM_WIDTH_PX);
    expect(resolveChatColumnCustomWidth(10)).toBe(CHAT_COLUMN_CUSTOM_MIN_PX);
    expect(resolveChatColumnCustomWidth(1234)).toBe(1234);
  });

  it("「自定义」是一个宽度模式，固定档列表不变；持久化里的 custom 能读回", () => {
    expect(CHAT_COLUMN_WIDTHS).toEqual(["standard", "wide", "fill"]);
    expect(CHAT_COLUMN_WIDTH_MODES).toEqual(["auto", "standard", "wide", "fill", "custom"]);
    expect(resolveChatColumnWidth(CHAT_COLUMN_WIDTH_CUSTOM)).toBe("custom");
    expect(effectiveChatColumnWidth("custom", "wide")).toBe("custom");
  });

  it("设成自定义：模式切到 custom 并夹取；恢复默认：自动 + 默认像素", () => {
    expect(customChatColumnWidthState(100)).toEqual({
      chatColumnWidth: "custom",
      chatColumnCustomWidthPx: CHAT_COLUMN_CUSTOM_MIN_PX,
    });
    expect(DEFAULT_CHAT_COLUMN_WIDTH_STATE).toEqual({
      chatColumnWidth: DEFAULT_CHAT_COLUMN_WIDTH,
      chatColumnCustomWidthPx: DEFAULT_CHAT_COLUMN_CUSTOM_WIDTH_PX,
    });
  });

  it("高度缓存 key：自定义档带像素分桶，换宽度 key 就变", () => {
    expect(chatColumnLayoutKey("custom", 100, false, "md")).toContain("custom@100");
    expect(chatColumnLayoutKey("custom", 100, false, "md")).not.toBe(
      chatColumnLayoutKey("custom", 120, false, "md"),
    );
    expect(chatColumnLayoutKey("wide", 100, false, "md")).toBe(
      chatColumnLayoutKey("wide", null, false, "md"),
    );
  });
});

describe("拖动 / 键盘调宽", () => {
  it("可用宽度 = 容器宽 − 两侧内边距（rem）− 导航让位；读不到根字号按 16px", () => {
    const pad = 2 * CHAT_COLUMN_INLINE_PAD_REM * 16;
    expect(chatColumnAvailPx(1600, 16, false)).toBe(1600 - pad);
    expect(chatColumnAvailPx(1600, 16, true)).toBe(1600 - pad - 2 * CHAT_NAV_GUTTER_PX);
    expect(chatColumnAvailPx(1600, Number.NaN, false)).toBe(
      1600 - 2 * CHAT_COLUMN_INLINE_PAD_REM * FALLBACK_ROOT_FONT_PX,
    );
    expect(chatColumnAvailPx(1600, 20, false)).toBe(1600 - 2 * CHAT_COLUMN_INLINE_PAD_REM * 20);
  });

  it("两侧对称：右手柄右移 dx、左手柄左移 dx，列宽都 +2dx", () => {
    expect(chatColumnDragWidth(800, 1000, 1050, "right", 2000)).toBe(900);
    expect(chatColumnDragWidth(800, 500, 450, "left", 2000)).toBe(900);
    expect(chatColumnDragWidth(800, 1000, 950, "right", 2000)).toBe(700);
    expect(chatColumnDragWidth(800, 500, 550, "left", 2000)).toBe(700);
  });

  it("拖动结果夹到下限与可用宽度", () => {
    expect(chatColumnDragWidth(800, 1000, 0, "right", 2000)).toBe(CHAT_COLUMN_CUSTOM_MIN_PX);
    expect(chatColumnDragWidth(800, 1000, 5000, "right", 1500)).toBe(1500);
    expect(chatColumnDragWidth(800, 500, -5000, "left", 1500)).toBe(1500);
  });

  it("键盘：←/→ 按手柄方向调一步，Home 到下限、End 到可用宽度，其它键忽略", () => {
    const step = CHAT_COLUMN_RESIZE_KEY_STEP_PX;
    expect(chatColumnKeyWidth("ArrowRight", "right", 800, 2000)).toBe(800 + step);
    expect(chatColumnKeyWidth("ArrowLeft", "right", 800, 2000)).toBe(800 - step);
    expect(chatColumnKeyWidth("ArrowLeft", "left", 800, 2000)).toBe(800 + step);
    expect(chatColumnKeyWidth("ArrowRight", "left", 800, 2000)).toBe(800 - step);
    expect(chatColumnKeyWidth("Home", "right", 800, 2000)).toBe(CHAT_COLUMN_CUSTOM_MIN_PX);
    expect(chatColumnKeyWidth("End", "left", 800, 1400)).toBe(1400);
    expect(chatColumnKeyWidth("Enter", "left", 800, 1400)).toBeNull();
  });

  it("滚轮增量折算：像素 1、按行 WHEEL_LINE_PX、按页取可视高度", () => {
    expect(WHEEL_LINE_PX).toBe(16);
    expect(wheelDeltaScale(0, 600)).toBe(1);
    expect(wheelDeltaScale(1, 600)).toBe(WHEEL_LINE_PX);
    expect(wheelDeltaScale(2, 600)).toBe(600);
  });
});

describe("index.css 的自定义档", () => {
  const css = readFileSync(resolve(process.cwd(), "src/index.css"), "utf8");

  it("自定义档把根节点上的像素变量当上限，仍与可用宽度取小（规则挂在对话列容器上）", () => {
    const selector = `[${CHAT_TIER_ATTR}="${CHAT_COLUMN_WIDTH_CUSTOM}"] > .${CHAT_COLUMN_CONTAINER_CLASS}`;
    const start = css.indexOf(`${selector} {`);
    expect(start).toBeGreaterThan(-1);
    const rule = css.slice(start, css.indexOf("\n}", start));
    expect(rule).toContain(`${CHAT_COLUMN_CAP_VAR}: var(${CHAT_COLUMN_CUSTOM_VAR}, 48rem);`);
    expect(rule).not.toContain("font-size");
  });
});
