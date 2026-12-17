import { fireEvent, render, screen } from "@testing-library/react";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { initI18n } from "../../../i18n";
import { summary } from "./__fixtures__/mcpFixtures";
import { MCP_CARD_MENU } from "./constants";
import { TEST_ID_CARD_TOOLS_CONNECTING } from "./constantsList";
import { McpServerCard } from "./McpServerCard";

vi.mock("../../../stores/browserOverlaySuspend", () => ({
  useSuspendBrowserViewsForOverlay: vi.fn(),
}));

function renderCard(overrides: Parameters<typeof summary>[0] = {}, busy = false, warming = false) {
  const handlers = { onOpen: vi.fn(), onToggle: vi.fn(), onMenu: vi.fn() };
  render(<McpServerCard server={summary(overrides)} busy={busy} warming={warming} {...handlers} />);
  return handlers;
}

async function openMenu() {
  fireEvent.click(screen.getByRole("button", { name: "fs 的更多操作" }));
  return screen.findByRole("menu");
}

describe("McpServerCard", () => {
  beforeAll(async () => {
    await initI18n("zh-CN");
  });

  it("成功：显示名称、传输、档位、状态、工具数与描述；点卡片打开详情", () => {
    const { onOpen } = renderCard();
    const card = screen.getByTestId("mcp-server-card");
    expect(card).toHaveAttribute("data-server-id", "srv-fs");
    expect(screen.getByText("fs")).toBeTruthy();
    expect(screen.getByText("本机程序")).toBeTruthy();
    expect(screen.getByText("本电脑")).toBeTruthy();
    expect(screen.getByText("就绪").closest("[data-status-tone]")).toHaveAttribute(
      "data-status-tone",
      "ok",
    );
    expect(screen.getByText("3 个工具")).toBeTruthy();
    expect(screen.getByText("本地文件")).toBeTruthy();
    expect(screen.queryByText(/待确认/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "fs" }));
    expect(onOpen).toHaveBeenCalledTimes(1);
  });

  it("成功：开关与菜单项各自回调，都不冒泡到卡片", async () => {
    const { onOpen, onToggle, onMenu } = renderCard();
    const toggle = screen.getByRole("switch", { name: "启用或停用 fs" });
    expect(toggle).toHaveAttribute("aria-checked", "true");
    fireEvent.click(toggle);
    expect(onToggle).toHaveBeenCalledWith(false);
    await openMenu();
    const labels = screen.getAllByRole("menuitem").map((item) => item.textContent);
    expect(labels).toEqual(["编辑", "重启", "查看日志", "删除"]);
    fireEvent.click(screen.getByRole("menuitem", { name: "查看日志" }));
    expect(onMenu).toHaveBeenCalledWith(MCP_CARD_MENU.LOGS);
    expect(onOpen).not.toHaveBeenCalled();
  });

  it("失败：有 lastError 时用危险色显示错误、不显示描述，并显示待审批工具数", () => {
    renderCard({
      status: "faulted",
      newToolCount: 1,
      changedToolCount: 1,
      lastError: { code: "UNKNOWN_CODE", message: "进程退出" },
    });
    const error = screen.getByTestId("mcp-card-error");
    expect(error.textContent).toBe("进程退出");
    expect(error).toHaveClass("text-danger");
    expect(screen.queryByText("本地文件")).toBeNull();
    expect(screen.getByText("2 个工具待确认")).toBeTruthy();
    expect(screen.getByText("故障").closest("[data-status-tone]")).toHaveAttribute(
      "data-status-tone",
      "bad",
    );
  });

  it("边界：未信任时记录启用也按关闭显示；未启用显示已停用", () => {
    renderCard({ status: "untrusted", enabled: true });
    expect(screen.getByRole("switch")).toHaveAttribute("aria-checked", "false");
    expect(screen.getByText("待信任")).toBeTruthy();
  });

  it("边界：未启用、无描述时显示占位与策略规则", () => {
    renderCard({ status: "disabled", enabled: false, description: null, policyRule: "tier" });
    expect(screen.getByRole("switch")).toHaveAttribute("aria-checked", "false");
    expect(screen.getByText("已停用")).toBeTruthy();
    expect(screen.getByText("暂无描述")).toBeTruthy();
    expect(screen.getByText("档位不被允许")).toBeTruthy();
  });

  it("启动中：工具数一格显示正在连接，不显示 0 个工具", () => {
    renderCard({ status: "starting", toolCount: 0 });
    expect(screen.getByTestId(TEST_ID_CARD_TOOLS_CONNECTING).textContent).toBe(
      "正在连接 fs 并获取工具…",
    );
    expect(screen.queryByText("0 个工具")).toBeNull();
  });

  it("预热中：本页刚启用、预热未返回时显示正在连接", () => {
    renderCard({ status: "idle", toolCount: 0 }, false, true);
    expect(screen.getByTestId(TEST_ID_CARD_TOOLS_CONNECTING)).toBeTruthy();
    expect(screen.queryByText("0 个工具")).toBeNull();
  });

  it("空闲且从没同步过：显示尚未获取工具，不说成正在连接或 0 个工具", () => {
    renderCard({ status: "idle", toolCount: 0, protocolHint: null });
    expect(screen.getByText("尚未获取工具")).toBeTruthy();
    expect(screen.queryByTestId(TEST_ID_CARD_TOOLS_CONNECTING)).toBeNull();
    expect(screen.queryByText("0 个工具")).toBeNull();
  });

  it("边界：busy 时开关禁用，重启和删除菜单项禁用、点了不触发", async () => {
    const { onMenu } = renderCard({}, true);
    expect(screen.getByRole("switch")).toBeDisabled();
    await openMenu();
    const restart = screen.getByRole("menuitem", { name: "重启" });
    expect(restart).toBeDisabled();
    expect(screen.getByRole("menuitem", { name: "删除" })).toBeDisabled();
    fireEvent.click(restart);
    expect(onMenu).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("menuitem", { name: "编辑" }));
    expect(onMenu).toHaveBeenCalledWith(MCP_CARD_MENU.EDIT);
  });
});
