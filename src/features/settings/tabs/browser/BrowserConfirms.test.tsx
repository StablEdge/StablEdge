import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { initI18n } from "../../../../i18n";
import { CMD } from "../../../../platform/commands";

const invokeCmdMock = vi.hoisted(() => vi.fn());
vi.mock("../../../../platform/invoke", () => ({ invokeCmd: invokeCmdMock }));
vi.mock("../../../../platform/accountScope", () => ({
  requireAccountScopeToken: () => "scope-token",
}));

import { useBrowserCredentialStore } from "../../../../stores/browserCredentialStore";
import { useBrowserHistoryStore } from "../../../../stores/browserHistoryStore";
import { useBrowserIdentityStore } from "../../../../stores/browserIdentityStore";
import { AgentBrowserAccountsList } from "./AgentBrowserAccountsList";
import { BrowserClearDataSection } from "./BrowserClearDataSection";
import { BrowserCredentialSection } from "./BrowserCredentialSection";
import { BrowserIdentitySection } from "./BrowserIdentitySection";

/** 弹窗底部的「取消」（标题栏的关闭按钮同名，取最后一个）。 */
async function cancelDialog() {
  const cancels = within(screen.getByRole("dialog")).getAllByRole("button", { name: "取消" });
  await userEvent.click(cancels[cancels.length - 1]);
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
}

async function confirmDialog(label: string) {
  await userEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: label }));
}

beforeAll(async () => {
  await initI18n("zh-CN");
});

beforeEach(() => {
  invokeCmdMock.mockReset();
  invokeCmdMock.mockResolvedValue(null);
});

describe("X3：清除浏览数据", () => {
  it("选项是开关；点清除先确认，取消不清除", async () => {
    const clear = vi.fn();
    useBrowserHistoryStore.setState({ clear });
    render(<BrowserClearDataSection />);
    expect(screen.getAllByRole("switch")).toHaveLength(3);
    expect(document.querySelector("input[type=checkbox]")).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "立即清除" }));
    expect(screen.getByText("清除浏览数据？")).toBeInTheDocument();
    await cancelDialog();
    expect(invokeCmdMock).not.toHaveBeenCalled();
    expect(clear).not.toHaveBeenCalled();
  });

  it("确认后才清除；勾了 Cookie 时说明要重新登录", async () => {
    const clear = vi.fn();
    useBrowserHistoryStore.setState({ clear });
    render(<BrowserClearDataSection />);
    await userEvent.click(screen.getByRole("switch", { name: "Cookie 与登录状态" }));
    await userEvent.click(screen.getByRole("switch", { name: "浏览历史" }));
    await userEvent.click(screen.getByRole("button", { name: "立即清除" }));
    expect(screen.getByText(/各网站都需要重新登录/)).toBeInTheDocument();
    expect(invokeCmdMock).not.toHaveBeenCalled();
    await confirmDialog("清除");
    await waitFor(() =>
      expect(invokeCmdMock).toHaveBeenCalledWith(CMD.BROWSER_DATA_CLEAR, {
        kinds: { cache: true, cookies: true },
        scopeToken: "scope-token",
      }),
    );
    expect(clear).toHaveBeenCalledTimes(1);
  });
});

describe("X3：删除浏览器身份", () => {
  const IDENTITIES = [
    { id: "default", name: "默认身份", colorTag: "#888" },
    { id: "work", name: "工作", colorTag: "#0af" },
  ];

  it("取消不删、确认才删", async () => {
    const remove = vi.fn(async () => true);
    useBrowserIdentityStore.setState({
      identities: IDENTITIES as never,
      loading: false,
      legacyProfile: null,
      load: vi.fn(async () => {}),
      loadLegacyProfile: vi.fn(async () => {}),
      remove,
    });
    render(<BrowserIdentitySection />);
    await userEvent.click(screen.getByRole("button", { name: "删除" }));
    expect(screen.getByText("删除浏览器身份「工作」？")).toBeInTheDocument();
    await cancelDialog();
    expect(remove).not.toHaveBeenCalled();

    await userEvent.click(screen.getByRole("button", { name: "删除" }));
    await confirmDialog("删除");
    await waitFor(() => expect(remove).toHaveBeenCalledWith("work"));
  });
});

describe("X3：删除保存的密码", () => {
  it("取消不删、确认才删", async () => {
    const remove = vi.fn(async () => true);
    useBrowserCredentialStore.setState({
      credentials: [{ id: "c1", domain: "example.com", username: "me" }] as never,
      loading: false,
      load: vi.fn(async () => {}),
      remove,
    });
    render(<BrowserCredentialSection />);
    await userEvent.click(screen.getByRole("button", { name: "删除" }));
    expect(screen.getByText("删除这条保存的密码？")).toBeInTheDocument();
    await cancelDialog();
    expect(remove).not.toHaveBeenCalled();

    await userEvent.click(screen.getByRole("button", { name: "删除" }));
    await confirmDialog("删除");
    await waitFor(() => expect(remove).toHaveBeenCalledWith("c1"));
  });
});

describe("X3：删除 Agent 自有账号", () => {
  it("取消不删、确认才删", async () => {
    invokeCmdMock.mockImplementation(async (cmd: string) =>
      cmd === CMD.BROWSER_CREDENTIAL_LIST
        ? [{ id: "a1", domain: "site.com", username: "bot", verified: true }]
        : null,
    );
    render(<AgentBrowserAccountsList />);
    await screen.findByText("site.com");
    await userEvent.click(screen.getByRole("button", { name: "删除" }));
    expect(screen.getByText("删除 Agent 的这个账号？")).toBeInTheDocument();
    await cancelDialog();
    expect(invokeCmdMock).not.toHaveBeenCalledWith(
      CMD.BROWSER_CREDENTIAL_DELETE,
      expect.anything(),
    );

    await userEvent.click(screen.getByRole("button", { name: "删除" }));
    await confirmDialog("删除");
    await waitFor(() =>
      expect(invokeCmdMock).toHaveBeenCalledWith(
        CMD.BROWSER_CREDENTIAL_DELETE,
        expect.objectContaining({ id: "a1" }),
      ),
    );
    await waitFor(() => expect(screen.queryByText("site.com")).not.toBeInTheDocument());
  });
});
