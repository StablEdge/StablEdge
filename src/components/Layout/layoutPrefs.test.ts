import { describe, expect, it } from "vitest";
import { isSidebarTab, SIDEBAR_TABS } from "./layoutPrefs";

describe("isSidebarTab", () => {
  it("接受合法的一级页面", () => {
    expect(isSidebarTab("chat")).toBe(true);
    expect(isSidebarTab("remote-control")).toBe(true);
  });

  it("CI/CD 一级页面已移除：偏好里残留的 cicd 视为非法，回退到默认页", () => {
    expect(SIDEBAR_TABS).not.toContain("cicd");
    expect(isSidebarTab("cicd")).toBe(false);
  });

  it("未定义或未知值不是一级页面", () => {
    expect(isSidebarTab(undefined)).toBe(false);
    expect(isSidebarTab("unknown")).toBe(false);
  });
});
