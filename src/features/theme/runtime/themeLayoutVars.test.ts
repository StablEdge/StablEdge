import { describe, expect, it } from "vitest";
import { chatWorkspaceMinSize } from "../../chat-workspace/chatPaneLayout";
import { resolveEffectiveChatColumnMode } from "../store/useThemeLayoutMetrics";
import {
  EMPTY_THEME_LAYOUT_METRICS,
  buildThemeLayoutCss,
  normalizeThemeLayoutMetrics,
} from "./themeLayoutVars";

describe("theme layout metrics", () => {
  it("writes composer height and bubble width as :root vars", () => {
    expect(buildThemeLayoutCss({ composerMinHeight: 56, bubbleMaxWidth: 80 })).toBe(
      ":root {\n  --theme-composer-min-height: 56px;\n  --theme-bubble-max-width: 80%;\n}\n",
    );
    expect(buildThemeLayoutCss(null)).toBe("");
    expect(buildThemeLayoutCss({ sidebarWidth: 300 })).toBe("");
  });

  it("drops out-of-range or non-numeric sizes", () => {
    expect(buildThemeLayoutCss({ composerMinHeight: 10, bubbleMaxWidth: 120 })).toBe("");
    expect(
      buildThemeLayoutCss({ composerMinHeight: Number.NaN, bubbleMaxWidth: 60 }),
    ).not.toContain("composer");
    expect(normalizeThemeLayoutMetrics({ sidebarWidth: 500, chatColumn: "custom" })).toEqual(
      EMPTY_THEME_LAYOUT_METRICS,
    );
    expect(normalizeThemeLayoutMetrics({ sidebarWidth: 240.4, chatColumn: "wide" })).toEqual({
      sidebarWidth: 240,
      chatColumn: "wide",
    });
  });

  it("theme column mode only applies while the user keeps the default", () => {
    expect(resolveEffectiveChatColumnMode("auto", "fill")).toBe("fill");
    expect(resolveEffectiveChatColumnMode("standard", "fill")).toBe("standard");
    expect(resolveEffectiveChatColumnMode("auto", null)).toBe("auto");
  });

  it("expanded sidebar width feeds the dock min width", () => {
    const wider = chatWorkspaceMinSize(true, null, 340).width;
    expect(wider - chatWorkspaceMinSize(true, null).width).toBe(60);
    expect(chatWorkspaceMinSize(false, null, 340).width).toBe(
      chatWorkspaceMinSize(false, null).width,
    );
  });
});
