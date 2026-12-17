import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { initI18n } from "../../../../i18n";

const { invokeCmd, storeState, loadStorageOverview } = vi.hoisted(() => ({
  invokeCmd: vi.fn(),
  loadStorageOverview: vi.fn(),
  storeState: {
    config: { outputRetentionDays: 30, aiRuntimeBudgetBytes: 1024 },
    storageOverview: {
      conversationsCount: 1,
      totalBytes: 1000,
      fileCount: 1,
      conversationsDir: "D:/user/conversations",
      userRoot: "D:/user",
      conversationsBytes: 100,
      worktreesBytes: 500,
      worktreesGitBytes: 400,
      databaseBytes: 100,
      cacheBytes: 100,
      pluginBytes: 100,
      aiRuntimeBytes: 50,
      otherBytes: 50,
      skippedEntries: 0,
      knowledgeBaseBytes: 0,
      knowledgeBasePath: "D:/kb",
      fetchedAtMs: 1,
    },
    storageOverviewLoading: false,
  },
}));

vi.mock("../../../../platform/invoke", () => ({ invokeCmd }));
vi.mock("../../../../platform/accountScope", () => ({ requireAccountScopeToken: () => "scope" }));
vi.mock("../../../../stores/configStore", () => ({
  useConfigStore: (selector: (s: unknown) => unknown) =>
    selector({
      ...storeState,
      loadStorageOverview,
      cleanupOldOutputs: vi.fn(),
      saveConfig: vi.fn(),
    }),
}));

import { StorageOverviewSection } from "./StorageOverviewSection";
import { transientSuccess } from "../../ui/useTransientMessage";

const SCAN = "subagent_shadow_orphans_scan";
const CLEAN = "subagent_shadow_orphans_clean";
const KIB = 1024;

function orphans(failedCount: number, goneCount: number) {
  return {
    failedCount,
    failedBytes: failedCount * 2 * KIB,
    goneCount,
    goneBytes: goneCount * 3 * KIB,
    items: [],
  };
}

function mockHost(scanned: ReturnType<typeof orphans>) {
  invokeCmd.mockImplementation((cmd: string) => {
    if (cmd === SCAN) return Promise.resolve(scanned);
    if (cmd === CLEAN) return Promise.resolve({ removed: 2, freedBytes: 5 * KIB, failed: 0 });
    return Promise.reject(new Error(`unexpected ${cmd}`));
  });
}

describe("ShadowOrphansCleanup（子代理工作区一项下的可回收与清理）", () => {
  beforeEach(async () => {
    await initI18n("zh-CN");
    invokeCmd.mockReset();
    loadStorageOverview.mockReset();
  });

  it("有可回收时显示数量与清理按钮", async () => {
    mockHost(orphans(1, 1));
    render(<StorageOverviewSection onResult={vi.fn()} />);
    expect(await screen.findByText("可回收 5.0 KB")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "清理" })).toBeInTheDocument();
  });

  it("可回收为 0 时不显示", async () => {
    mockHost(orphans(0, 0));
    render(<StorageOverviewSection onResult={vi.fn()} />);
    await waitFor(() => expect(invokeCmd).toHaveBeenCalledWith(SCAN, {}));
    expect(screen.queryByText(/可回收/)).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "清理" })).not.toBeInTheDocument();
  });

  it("确认后调用清理命令、回报释放空间并刷新统计", async () => {
    mockHost(orphans(1, 1));
    const onResult = vi.fn();
    render(<StorageOverviewSection onResult={onResult} />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "清理" }));

    // 弹窗分别写出两类的大小。
    const dialog = await screen.findByRole("dialog");
    expect(dialog).toHaveTextContent("建工作区失败遗留：1 个，2.0 KB");
    expect(dialog).toHaveTextContent("所属项目已不存在：1 个，3.0 KB");
    expect(invokeCmd).not.toHaveBeenCalledWith(CLEAN, expect.anything());

    loadStorageOverview.mockClear();
    const scansBefore = invokeCmd.mock.calls.filter(([cmd]) => cmd === SCAN).length;
    const buttons = screen.getAllByRole("button", { name: "清理" });
    await user.click(buttons[buttons.length - 1]);

    await waitFor(() => expect(invokeCmd).toHaveBeenCalledWith(CLEAN, { scopeToken: "scope" }));
    await waitFor(() =>
      expect(onResult).toHaveBeenCalledWith(transientSuccess("已清理 2 个影子仓库，释放 5.0 KB")),
    );
    expect(loadStorageOverview).toHaveBeenCalledWith({ force: true });
    await waitFor(() =>
      expect(invokeCmd.mock.calls.filter(([cmd]) => cmd === SCAN).length).toBeGreaterThan(
        scansBefore,
      ),
    );
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("取消不调用清理命令", async () => {
    mockHost(orphans(2, 0));
    render(<StorageOverviewSection onResult={vi.fn()} />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "清理" }));
    await user.click(await screen.findByRole("button", { name: "取消" }));

    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(invokeCmd).not.toHaveBeenCalledWith(CLEAN, expect.anything());
  });
});
