/**
 * 「浏览器 › Agent 用浏览器」页按宿主系统少画一块：Linux 上不画「岛里可用的浏览器」
 * （登记在 `settings/hostPages.ts`）。两块面板换成占位，只查画不画。
 */
import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const host = vi.hoisted(() => ({ linux: false }));
vi.mock("../../../../platform/hostPlatform", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../../platform/hostPlatform")>()),
  isLinuxHost: () => host.linux,
}));
vi.mock("./AgentBrowserSection", () => ({
  AgentBrowserSection: () => <div data-testid="agent-browser" />,
}));
vi.mock("../island/IslandTab", () => ({
  IslandBrowserSection: () => <div data-testid="island-browser" />,
}));

import { BrowserAgentPage } from "./BrowserTab";

beforeEach(() => {
  host.linux = false;
});

describe("BrowserAgentPage", () => {
  it("非 Linux：登录态策略和「岛里可用的浏览器」两块都画", () => {
    render(<BrowserAgentPage />);
    expect(screen.getByTestId("agent-browser")).toBeInTheDocument();
    expect(screen.getByTestId("island-browser")).toBeInTheDocument();
  });

  it("Linux：只画登录态策略，不画「岛里可用的浏览器」", () => {
    host.linux = true;
    render(<BrowserAgentPage />);
    expect(screen.getByTestId("agent-browser")).toBeInTheDocument();
    expect(screen.queryByTestId("island-browser")).toBeNull();
  });
});
