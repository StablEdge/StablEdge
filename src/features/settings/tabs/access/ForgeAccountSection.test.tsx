/** 代码托管账号页（L8）：页内不再有平台 / 地址 / 令牌表单，「添加账号…」打开总览同一个连接向导。 */
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { ForgeAccountInfo } from "../../../../generated/commands";
import { initI18n } from "../../../../i18n";
import { CMD } from "../../../../platform/commands";

const invokeCmd = vi.hoisted(() => vi.fn());
vi.mock("../../../../platform/invoke", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../../platform/invoke")>()),
  invokeCmd,
}));

import { useConnectWizardStore } from "../../../connect-hub/wizard/connectWizardStore";
import { ForgeAccountSection } from "./ForgeAccountSection";

const ACCOUNT = {
  key: "github:github.com:octocat",
  platform: "github",
  host: "github.com",
  login: "octocat",
  tokenMask: "ghp_****1234",
  allowInsecureHttp: false,
  origin: "manual",
  reauthRequired: false,
  cliCheckIssue: null,
  missingScopes: [],
  addedAt: "2026-11-01T00:00:00Z",
} as unknown as ForgeAccountInfo;

describe("ForgeAccountSection", () => {
  beforeAll(async () => {
    await initI18n("zh-CN");
  });
  beforeEach(() => {
    invokeCmd.mockReset();
    invokeCmd.mockImplementation(async (cmd: string) =>
      cmd === CMD.FORGE_ACCOUNTS_LIST ? [ACCOUNT] : null,
    );
    useConnectWizardStore.setState({ request: null });
  });

  it("L8：没有页内表单，只有一行「添加账号」说明和「添加账号…」按钮", async () => {
    render(<ForgeAccountSection />);
    expect(await screen.findByText("octocat")).toBeInTheDocument();
    expect(screen.getByText("添加账号")).toBeInTheDocument();
    // 12-01：「添加账号」行不再复述向导步骤；页名已是「代码托管账号」，不挂同名小节标题。
    expect(screen.queryByText(/打开连接向导：/)).not.toBeInTheDocument();
    expect(screen.queryByRole("heading")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "添加账号…" })).toBeInTheDocument();
    expect(screen.queryByTestId("forge-account-form")).not.toBeInTheDocument();
    expect(screen.queryByTestId("forge-account-token")).not.toBeInTheDocument();
  });

  it("L8：点「添加账号…」打开连接向导，从选代码托管平台开始", async () => {
    render(<ForgeAccountSection />);
    await screen.findByText("octocat");
    await userEvent.click(screen.getByRole("button", { name: "添加账号…" }));
    expect(useConnectWizardStore.getState().request).toEqual({ capability: "repository" });
    expect(screen.queryByTestId("forge-account-form")).not.toBeInTheDocument();
  });

  it("已连接账号的列表和删除照旧", async () => {
    render(<ForgeAccountSection />);
    const row = await screen.findByTestId("forge-account-row");
    expect(within(row).getByText("octocat")).toBeInTheDocument();
    await userEvent.click(within(row).getByTestId("forge-account-remove"));
    expect(screen.getByText("删除账号")).toBeInTheDocument();
  });
});
