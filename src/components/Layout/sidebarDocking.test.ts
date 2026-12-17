import { describe, expect, it } from "vitest";

import { SIDEBAR_DOCK, resolveSidebarPresentation } from "./sidebarDocking";

describe("resolveSidebarPresentation", () => {
  it("宽度够时按用户意图停靠展开", () => {
    expect(resolveSidebarPresentation({ sidebarOpen: true, canDockExpanded: true })).toEqual({
      dock: SIDEBAR_DOCK.EXPANDED,
      floatingPinned: false,
    });
  });

  it("宽度不够时降级为图标栏，但不让悬浮层常驻", () => {
    expect(resolveSidebarPresentation({ sidebarOpen: true, canDockExpanded: false })).toEqual({
      dock: SIDEBAR_DOCK.RAIL,
      floatingPinned: false,
    });
  });

  it("用户收起时不因为宽度充裕就替他展开", () => {
    expect(resolveSidebarPresentation({ sidebarOpen: false, canDockExpanded: true })).toEqual({
      dock: SIDEBAR_DOCK.RAIL,
      floatingPinned: false,
    });
  });

  it("用户收起时也不会因为宽度不够就把悬浮层钉住", () => {
    expect(resolveSidebarPresentation({ sidebarOpen: false, canDockExpanded: false })).toEqual({
      dock: SIDEBAR_DOCK.RAIL,
      floatingPinned: false,
    });
  });
});
