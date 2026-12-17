import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
// 「连接与账号 › 远端控制」页 0.4.6 删掉了（只有一行摘要，和总览重复），它的 D8 摘要用例跟着删。
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { initI18n } from "../../../../i18n";

const mocks = vi.hoisted(() => ({
  getChannelConfig: vi.fn(),
  hasChannelSecret: vi.fn(),
  getConnectorStatus: vi.fn(),
  getIntakeLastReport: vi.fn(),
  getAccountInboundStatus: vi.fn(),
  getMobileStatus: vi.fn(),
}));
vi.mock("../../../../api/channel", () => ({
  getChannelConfig: mocks.getChannelConfig,
  hasChannelSecret: mocks.hasChannelSecret,
  getConnectorStatus: mocks.getConnectorStatus,
  setChannelConfig: vi.fn(),
  restartConnector: vi.fn(),
  getAccountInboundStatus: mocks.getAccountInboundStatus,
}));
vi.mock("../../../../platform/issueIntakeReportCommands", () => ({
  getIntakeLastReport: mocks.getIntakeLastReport,
}));
vi.mock("./IssueIntakeSection", () => ({ IssueIntakeSection: () => <div>intake-stub</div> }));
vi.mock("./ForgeAccountSection", () => ({ ForgeAccountSection: () => <div>forge-stub</div> }));
vi.mock("../../../../api/mobile", () => ({ getMobileStatus: mocks.getMobileStatus }));
vi.mock("../files/LlmCaptureSection", () => ({ LlmCaptureSection: () => <div>capture-stub</div> }));
vi.mock("../files/ConversationExportSection", () => ({
  ConversationExportSection: () => <div>export-stub</div>,
}));
vi.mock("../browser/AgentBrowserSection", () => ({
  AgentBrowserSection: () => <div>agent-browser-stub</div>,
}));
vi.mock("../../../issues/sync/IssueSyncSection", () => ({
  IssueSyncSection: () => <div>sync-stub</div>,
}));

import { DiagnosticsPage } from "../diagnostics/DiagnosticsTab";
import { ForgeAccountsPage, IssueIntakePage, IssueSyncPage } from "./AccessTab";
import { AccessDiagnosticsCopy } from "./AccessOverviewSection";
import { IntakeLastReportSection } from "./IntakeLastReportSection";

/**
 * 原「接入」tab 的内容现在分在「连接与账号」几页 + 「高级与诊断 › 诊断」的
 * 复制诊断与最近研判；这里把它们拼回一起渲染，断言原有的内容一块没丢。
 */
function AccessTab() {
  return (
    <>
      <IssueIntakePage />
      <AccessDiagnosticsCopy />
      <IntakeLastReportSection />
      <ForgeAccountsPage />
      <IssueSyncPage />
    </>
  );
}

const REPORT = {
  at: Date.UTC(2026, 10, 3, 9, 0),
  queued: 3,
  duplicates: 1,
  judged: 2,
  judgeFailed: 1,
  judgeDeferred: 0,
  autoAccepted: 0,
  replied: 0,
  errorCount: 1,
  errors: ["github: 502"],
};

describe("AccessTab", () => {
  beforeAll(async () => {
    await initI18n("zh-CN");
  });
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getChannelConfig.mockResolvedValue({ enabled: true, accounts: [] });
    mocks.hasChannelSecret.mockResolvedValue(true);
    mocks.getConnectorStatus.mockResolvedValue(null);
    mocks.getIntakeLastReport.mockResolvedValue(REPORT);
    mocks.getAccountInboundStatus.mockResolvedValue([]);
    mocks.getMobileStatus.mockResolvedValue({
      beta_enabled: false,
      enabled: false,
      listening: false,
      port: null,
      fingerprint: null,
      devices: [],
    });
  });

  it("接入 tab 收齐：收进待办、最近研判、代码托管、任务同步；不重复列账号", async () => {
    render(<AccessTab />);
    expect(await screen.findByRole("button", { name: /复制诊断信息/ })).toBeTruthy();
    expect(screen.queryByRole("switch", { name: "启用接入" })).toBeNull();
    expect(screen.queryByRole("button", { name: "去远端控制" })).toBeNull();
    for (const stub of ["intake-stub", "forge-stub", "sync-stub"]) {
      expect(screen.getByText(stub)).toBeTruthy();
    }
    expect(await screen.findByText(/新进待接受 3 条/)).toBeTruthy();
    expect(screen.getByText(/研判失败 1 条/)).toBeTruthy();
    expect(screen.getByText("github: 502")).toBeTruthy();
  });

  it("Q118 合入前不渲染「渠道账号」来源占位，没有点了没反应的按钮", async () => {
    render(<AccessTab />);
    await screen.findByRole("button", { name: /复制诊断信息/ });
    expect(screen.queryByText("渠道账号")).toBeNull();
  });

  it("D9：设置里不再出现「手机连接（Beta）」；复制诊断直接可点且不带凭据", async () => {
    const writeText = vi.fn(async (_text: string) => {});
    Object.assign(navigator, { clipboard: { writeText } });
    render(<AccessTab />);
    expect(screen.queryByText("手机连接（Beta）")).toBeNull();
    expect(screen.queryByRole("button", { name: /更多/ })).toBeNull();
    const copy = await screen.findByRole("button", { name: /复制诊断信息/ });
    await waitFor(() => expect((copy as HTMLButtonElement).disabled).toBe(false));
    await act(async () => {
      fireEvent.click(copy);
    });
    expect(writeText).toHaveBeenCalledTimes(1);
    expect(String(writeText.mock.calls[0]?.[0])).toContain('"accounts"');
  });

  it("复制诊断在「高级与诊断 › 诊断」", async () => {
    render(<DiagnosticsPage />);
    expect(await screen.findByRole("button", { name: /复制诊断信息/ })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "去远端控制" })).toBeNull();
  });

  it("导出对话数据紧跟在记录模型请求后面", () => {
    render(<DiagnosticsPage />);
    const capture = screen.getByText("capture-stub");
    expect(capture.nextElementSibling).toBe(screen.getByText("export-stub"));
  });

  it("还没跑过一轮时说明，而不是显示 0", async () => {
    mocks.getIntakeLastReport.mockResolvedValue(null);
    render(<AccessTab />);
    expect(await screen.findByText(/还没有检查记录/)).toBeTruthy();
  });
});
