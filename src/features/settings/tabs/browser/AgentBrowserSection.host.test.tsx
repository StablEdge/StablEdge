/**
 * 「Agent 用浏览器」一节按宿主系统的差别：Linux 上后台浏览器是 Google Chrome，
 * 首版没有「询问」这一档，「已记住的网站」一行也跟着不画。
 */
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { initI18n } from "../../../../i18n";
import { agentBrowserLoginModes } from "../../../../platform/agentBrowser";

const host = vi.hoisted(() => ({ linux: false }));
const getMock = vi.hoisted(() => vi.fn());

vi.mock("../../../../platform/hostPlatform", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../../platform/hostPlatform")>()),
  isLinuxHost: () => host.linux,
}));
vi.mock("../../../../platform/agentBrowser", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../../platform/agentBrowser")>()),
  getAgentBrowserSettings: () => getMock(),
}));
vi.mock("./AgentBrowserAccountsList", () => ({
  AgentBrowserAccountsList: () => null,
}));

import { AgentBrowserSection } from "./AgentBrowserSection";

const SNAPSHOT = {
  loginMode: "auto" as const,
  rememberedSites: 3,
  backend: "chrome_cdp" as const,
  profileDir: "/home/u/.local/share/app/agent-browser/edge-shared",
  activeSessions: 0,
};

const NON_LINUX_DESC = "Agent 在后台浏览，不打扰你的标签页。";
// 非 Linux「自动共享」档的说明，domode 9979675f5 起缩成这一句（原先写双向同步 Cookie）。
const NON_LINUX_AUTO_DESC = "直接用内嵌浏览器里的登录。";

async function openLoginModes() {
  const user = userEvent.setup();
  render(<AgentBrowserSection />);
  const select = await screen.findByRole("button", { name: "登录态" });
  // 设置读回来之前下拉是禁用的。
  await waitFor(() => expect(select).toBeEnabled());
  await user.click(select);
}

describe("AgentBrowserSection 按宿主系统", () => {
  beforeEach(async () => {
    await initI18n("zh-CN");
    host.linux = false;
    getMock.mockReset().mockResolvedValue(SNAPSHOT);
  });

  it("档位清单：Linux 没有「询问」，其它系统三档都在", () => {
    expect(agentBrowserLoginModes(true)).toEqual(["auto", "off"]);
    expect(agentBrowserLoginModes(false)).toEqual(["auto", "ask", "off"]);
  });

  // 非 Linux 的说明 12-01 起是 domode 改短的那句（87f57f2ad），不再点名 Edge。
  it("非 Linux：三档都能选，说明是原来那句，记住过网站就画那一行", async () => {
    await openLoginModes();
    expect(screen.getByRole("option", { name: "询问" })).toBeInTheDocument();
    expect(screen.getByRole("option", { name: "不共享" })).toBeInTheDocument();
    expect(screen.getByText(NON_LINUX_DESC)).toBeInTheDocument();
    // 只核说明句：「浏览引擎」一行照宿主报的后端显示（这里的快照是 chrome_cdp），不归说明管。
    expect(screen.queryByText(/Google Chrome（没有时用 Chromium）的独立/)).toBeNull();
    expect(screen.getByText(/已为 3 个网站记住/)).toBeInTheDocument();
    // 「自动共享」档用通用那句，不写 Linux 那句「只有开着的网页标签带得上」。
    expect(screen.getByText(NON_LINUX_AUTO_DESC)).toBeInTheDocument();
    expect(screen.queryByText(/应用里没有开着的网页标签时带不上/)).toBeNull();
  });

  it("Linux：不给「询问」，说明写 Google Chrome 与 Chromium，不画「已记住的网站」", async () => {
    host.linux = true;
    await openLoginModes();
    expect(screen.queryByRole("option", { name: "询问" })).toBeNull();
    expect(screen.getByRole("option", { name: "自动共享" })).toBeInTheDocument();
    expect(screen.getByRole("option", { name: "不共享" })).toBeInTheDocument();
    expect(screen.getByText(/Google Chrome（没有时用 Chromium）的独立/)).toBeInTheDocument();
    expect(screen.queryByText(NON_LINUX_DESC)).toBeNull();
    expect(screen.queryByText("已记住的网站")).toBeNull();
    // 「自动共享」档：只有应用里开着的网页标签带得上登录。
    expect(screen.getByText(/应用里没有开着的网页标签时带不上/)).toBeInTheDocument();
    expect(screen.queryByText(NON_LINUX_AUTO_DESC)).toBeNull();
  });
});
