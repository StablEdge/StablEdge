import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { initI18n } from "../../../../i18n";
import type {
  AgentBrowserLoginMode,
  AgentBrowserSettings,
} from "../../../../platform/agentBrowser";

const { getMock, setMock, clearMock, macMock } = vi.hoisted(() => ({
  getMock: vi.fn(),
  setMock: vi.fn(),
  clearMock: vi.fn(),
  macMock: vi.fn(() => false),
}));

// jsdom 的 UA 随宿主平台变化，平台分支必须显式固定。
vi.mock("../../../../platform/os", () => ({ isMacOS: () => macMock() }));

vi.mock("../../../../platform/agentBrowser", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../../platform/agentBrowser")>()),
  getAgentBrowserSettings: () => getMock(),
  setAgentBrowserLoginMode: (next: AgentBrowserLoginMode) => setMock(next),
  clearAgentBrowserLoginChoices: () => clearMock(),
}));

// 账号列表走 invokeCmd；此处只关心登录态设置，给一个空列表即可。
vi.mock("./AgentBrowserAccountsList", () => ({
  AgentBrowserAccountsList: () => null,
}));

import { AgentBrowserSection } from "./AgentBrowserSection";

const SNAPSHOT = {
  loginMode: "auto" as AgentBrowserLoginMode,
  rememberedSites: 0,
  backend: "edge_cdp" as AgentBrowserSettings["backend"],
  engineName: "Microsoft Edge" as string | null,
  cookieSyncSupported: true,
  systemEdgeImportSupported: true,
  isolatedIdentityPersistent: true,
  profileDir: "C:/u/agent-browser/edge-shared",
  activeSessions: 2,
};

describe("AgentBrowserSection", () => {
  beforeEach(async () => {
    await initI18n("zh-CN");
    macMock.mockReset().mockReturnValue(false);
    getMock.mockReset().mockResolvedValue(SNAPSHOT);
    setMock.mockReset().mockImplementation(async (next: AgentBrowserLoginMode) => ({
      ...SNAPSHOT,
      loginMode: next,
    }));
    clearMock.mockReset().mockResolvedValue({ ...SNAPSHOT, loginMode: "ask", rememberedSites: 0 });
  });

  it("展示引擎与活动会话数，并把档位切换提交给宿主", async () => {
    const user = userEvent.setup();
    render(<AgentBrowserSection />);

    expect(await screen.findByText("系统 Edge（无界面）")).toBeInTheDocument();
    expect(screen.getByText("2")).toBeInTheDocument();
    expect(screen.queryByText("已记住的网站")).not.toBeInTheDocument();

    const select = screen.getByRole("button", { name: "登录态" });
    expect(select).toHaveTextContent("自动共享");
    await user.click(select);
    await user.click(screen.getByRole("option", { name: "询问" }));

    await waitFor(() => expect(setMock).toHaveBeenCalledWith("ask"));
    expect(await screen.findByText("已记住的网站")).toBeInTheDocument();
    expect(select).toHaveTextContent("询问");
  });

  it("询问档展示已记住的网站数，确认后才清空", async () => {
    getMock.mockResolvedValue({ ...SNAPSHOT, loginMode: "ask", rememberedSites: 3 });
    const user = userEvent.setup();
    render(<AgentBrowserSection />);

    expect(await screen.findByText(/已为 3 个网站记住/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "清空" }));
    // L13：先弹不可恢复确认，还没清。
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText("清空已记住的网站？")).toBeInTheDocument();
    expect(clearMock).not.toHaveBeenCalled();
    await user.click(within(dialog).getByRole("button", { name: "清空" }));

    await waitFor(() => expect(clearMock).toHaveBeenCalledOnce());
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(await screen.findByText(/已为 0 个网站记住/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "清空" })).toBeDisabled();
  });

  it("宿主拒绝时显示错误且档位保持原值", async () => {
    setMock.mockReset().mockRejectedValue(new Error("keyring locked"));
    const user = userEvent.setup();
    render(<AgentBrowserSection />);

    const select = await screen.findByRole("button", { name: "登录态" });
    await waitFor(() => expect(select).toBeEnabled());
    await user.click(select);
    await user.click(screen.getByRole("option", { name: "不共享" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("keyring locked");
    expect(select).toHaveTextContent("自动共享");
  });

  it("X9：询问档说明只一句，细节收进「了解更多」弹窗", async () => {
    getMock.mockResolvedValue({ ...SNAPSHOT, loginMode: "ask" });
    const user = userEvent.setup();
    render(<AgentBrowserSection />);
    expect(await screen.findByText(/问你用哪个登录/)).toBeInTheDocument();
    expect(screen.queryByText(/应用绑定加密/)).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "了解更多" }));
    expect(await screen.findByText(/应用绑定加密/)).toBeInTheDocument();
  });

  it("回落到 WebView2 时如实标注引擎", async () => {
    getMock.mockResolvedValue({ ...SNAPSHOT, backend: "webview2", activeSessions: 0 });
    render(<AgentBrowserSection />);
    expect(await screen.findByText("内嵌 WebView2（回落）")).toBeInTheDocument();
  });

  it("macOS 上显示实际启动的浏览器，不出现「系统 Edge」，并标注暂不支持自动共享", async () => {
    macMock.mockReturnValue(true);
    getMock.mockResolvedValue({
      ...SNAPSHOT,
      engineName: "Google Chrome",
      cookieSyncSupported: false,
      systemEdgeImportSupported: false,
    });
    const { container } = render(<AgentBrowserSection />);

    expect(await screen.findByText("Google Chrome（无界面）")).toBeInTheDocument();
    expect(container.textContent).not.toContain("系统 Edge");
    expect(container.textContent).not.toContain("本机 Edge");
    expect(screen.getByText(/macOS 暂不支持自动共享/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "登录态" })).toHaveTextContent("暂不支持");
  });

  it("macOS 内置 WebKit：共享说明写共用数据，macOS 14 以下「不共享」给出提示", async () => {
    macMock.mockReturnValue(true);
    getMock.mockResolvedValue({
      ...SNAPSHOT,
      loginMode: "off",
      backend: "webkit_hidden",
      engineName: null,
      cookieSyncSupported: false,
      systemEdgeImportSupported: false,
      isolatedIdentityPersistent: false,
    });
    const { container } = render(<AgentBrowserSection />);

    expect(await screen.findByText("后台 WebKit（无界面）")).toBeInTheDocument();
    expect(screen.getByText(/内置 WebKit（Safari 内核）/)).toBeInTheDocument();
    expect(screen.getByText(/低于 14/)).toBeInTheDocument();
    expect(container.textContent).not.toContain("Edge");
  });

  it("part=main 有登录态，不带引擎与会话数两行", async () => {
    render(<AgentBrowserSection part="main" />);
    expect(await screen.findByRole("button", { name: "登录态" })).toBeInTheDocument();
    expect(screen.queryByText("浏览引擎")).toBeNull();
    expect(screen.queryByText("活动会话数")).toBeNull();
  });

  it("part=diagnostics 只有引擎与会话数两行只读状态", async () => {
    render(<AgentBrowserSection part="diagnostics" />);
    expect(await screen.findByText("系统 Edge（无界面）")).toBeInTheDocument();
    expect(screen.getByText("活动会话数")).toBeInTheDocument();
    expect(screen.queryByText("登录态")).toBeNull();
    expect(screen.getByText("Agent 浏览器运行状态")).toBeInTheDocument();
  });
});
