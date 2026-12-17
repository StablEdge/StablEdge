/**
 * 数据找回 section：扫描 → 列出候选目录 → 确认弹窗 → 合并 → 报告 + 前端 store 重拉。
 *
 * IPC 全部 mock 在 `invokeCmd` 层；i18n 返回 key（带参数时拼成 `key|json`，便于断言插值）。
 */
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type {
  RecoveryMergeReport,
  RecoverySession,
  RecoverySource,
} from "../../../../generated/commands";
import { CMD } from "../../../../platform/commands";

const invokeCmd = vi.fn();
const refreshThreadList = vi.fn(async () => {});
const loadWorkspaces = vi.fn(async () => {});
const loadTasks = vi.fn(async () => {});

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, opts?: Record<string, unknown>) =>
      opts ? `${key}|${JSON.stringify(opts)}` : key,
    i18n: { language: "zh-CN" },
  }),
}));
vi.mock("../../../../platform/invoke", () => ({
  invokeCmd: (...args: unknown[]) => invokeCmd(...args),
}));
vi.mock("../../../../stores/chatStore", () => ({
  useChatStore: (selector: (s: { refreshThreadList: typeof refreshThreadList }) => unknown) =>
    selector({ refreshThreadList }),
}));
vi.mock("../../../../stores/workspaceStore", () => ({
  useWorkspaceStore: (selector: (s: { load: typeof loadWorkspaces }) => unknown) =>
    selector({ load: loadWorkspaces }),
}));
vi.mock("../../../task/taskStore", () => ({
  useTaskStore: (selector: (s: { loadTasks: typeof loadTasks }) => unknown) =>
    selector({ loadTasks }),
}));
vi.mock("../../../../stores/browserOverlaySuspend", () => ({
  useSuspendBrowserViewsForOverlay: vi.fn(),
}));

import { DataRecoverySection } from "./DataRecoverySection";
import { transientSuccess } from "../../ui/useTransientMessage";

const SOURCE: RecoverySource = {
  root: "C:\\Users\\me\\AppData\\Roaming\\StablEdge\\tenants\\default\\users\\bbbbbbbbbbbbbbbb",
  tenantId: "default",
  userHash: "bbbbbbbbbbbbbbbb",
  ownerUsername: "alice",
  backendUserId: null,
  matchesCurrentAccount: true,
  legacyFlat: false,
  conversationCount: 12,
  skillCount: 0,
  taskCount: 3,
  lastActivityAt: 1_700_000_000_000,
  schemaVersion: 40,
  schemaTooNew: false,
};

const REPORT: RecoveryMergeReport = {
  conversations: { imported: 10, updated: 1, skipped: 1, conflicted: 0, failed: 0 },
  skills: { imported: 0, updated: 0, skipped: 0, conflicted: 0, failed: 0 },
  tasks: { imported: 3, updated: 0, skipped: 0, conflicted: 0, failed: 0 },
  skillsResynced: false,
  warnings: ["thread thread-9 attachments: denied"],
};

const SESSION: RecoverySession = {
  schemaVersion: 1,
  sessionId: "11111111-1111-4111-8111-111111111111",
  sourceRoot: SOURCE.root,
  sourceInputs: ["user.db", "tasks"],
  sourceFingerprint: "source-fingerprint",
  targetScope: {
    authTenantId: "test",
    principalKey: "test",
    storageTenantKey: "test",
    storageUserKey: "test",
    generation: 0,
  },
  targetTokenGeneration: 0,
  planHash: "plan-hash",
  state: "completed",
  snapshotRoot: "snapshot",
  snapshotFingerprint: "snapshot-fingerprint",
  checkpoints: [
    { domain: "conversations", completed: true, counter: REPORT.conversations, error: null },
    { domain: "skills", completed: true, counter: REPORT.skills, error: null },
    { domain: "tasks", completed: true, counter: REPORT.tasks, error: null },
    {
      domain: "finalize",
      completed: true,
      counter: { imported: 0, updated: 0, skipped: 0, conflicted: 0, failed: 0 },
      error: REPORT.warnings[0],
    },
  ],
  createdAt: "2026-09-23T00:00:00Z",
  updatedAt: "2026-09-23T00:00:01Z",
};

describe("DataRecoverySection", () => {
  beforeEach(() => {
    invokeCmd.mockReset();
    refreshThreadList.mockClear();
    loadWorkspaces.mockClear();
    loadTasks.mockClear();
  });

  it("does not scan on mount; scan lists sources with owner and counts", async () => {
    invokeCmd.mockResolvedValueOnce([SOURCE]);
    render(<DataRecoverySection onResult={vi.fn()} />);
    expect(invokeCmd).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "dataRecovery.scan.action" }));
    expect(invokeCmd).toHaveBeenCalledWith(CMD.DATA_RECOVERY_SCAN);

    expect(await screen.findByText("alice")).toBeInTheDocument();
    expect(
      screen.getByText(/dataRecovery\.source\.stats\|.*"conversations":12,"skills":0,"tasks":3/),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "dataRecovery.scan.rescan" })).toBeInTheDocument();
  });

  it("X10：平时只有扫描一行，长说明收进「了解更多」", () => {
    render(<DataRecoverySection onResult={vi.fn()} />);
    expect(screen.getByText("dataRecovery.scan.title")).toBeInTheDocument();
    expect(screen.queryByText("dataRecovery.desc")).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "page.learnMore" }));
    expect(screen.getByText("dataRecovery.desc")).toBeInTheDocument();
  });

  it("shows the empty hint when nothing is found", async () => {
    invokeCmd.mockResolvedValueOnce([]);
    render(<DataRecoverySection onResult={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "dataRecovery.scan.action" }));
    expect(await screen.findByText("dataRecovery.scan.empty")).toBeInTheDocument();
  });

  it("never renders other accounts' directories and has no 'other accounts' entry", async () => {
    const stranger: RecoverySource = {
      ...SOURCE,
      root: "C:\\Users\\me\\AppData\\Roaming\\StablEdge\\tenants\\default\\users\\cccccccccccccccc",
      userHash: "cccccccccccccccc",
      ownerUsername: "bob",
      backendUserId: "backend-bob",
      matchesCurrentAccount: false,
    };
    invokeCmd.mockResolvedValueOnce([SOURCE, stranger]);
    render(<DataRecoverySection onResult={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "dataRecovery.scan.action" }));

    expect(await screen.findByText("alice")).toBeInTheDocument();
    expect(screen.queryByText("dataRecovery.source.currentAccount")).toBeNull();
    expect(screen.getAllByRole("button", { name: "dataRecovery.source.merge" })).toHaveLength(1);
    expect(screen.queryByText("bob")).not.toBeInTheDocument();
    expect(screen.queryByText("backend-bob")).not.toBeInTheDocument();
    expect(screen.queryByText(stranger.root)).not.toBeInTheDocument();
  });

  it("shows the empty hint when only non-owned directories come back", async () => {
    invokeCmd.mockResolvedValueOnce([{ ...SOURCE, matchesCurrentAccount: false }]);
    render(<DataRecoverySection onResult={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "dataRecovery.scan.action" }));

    expect(await screen.findByText("dataRecovery.scan.empty")).toBeInTheDocument();
    expect(screen.queryByText("alice")).not.toBeInTheDocument();
  });

  it("merges with the dialog selection, renders the report and refreshes stores", async () => {
    const onResult = vi.fn();
    invokeCmd.mockImplementation(async (cmd: string) => {
      if (cmd === CMD.DATA_RECOVERY_SCAN) return [SOURCE];
      if (cmd === CMD.DATA_RECOVERY_SESSION_INSPECT) return { ...SESSION, state: "inspect" };
      if (cmd === CMD.DATA_RECOVERY_SESSION_APPROVE) return { ...SESSION, state: "approved" };
      if (cmd === CMD.DATA_RECOVERY_SESSION_APPLY) return SESSION;
      throw new Error(`unexpected ${cmd}`);
    });
    render(<DataRecoverySection onResult={onResult} />);
    fireEvent.click(screen.getByRole("button", { name: "dataRecovery.scan.action" }));
    fireEvent.click(await screen.findByRole("button", { name: "dataRecovery.source.merge" }));

    // 弹窗：空域（skills=0）默认不勾选。
    const dialog = screen.getByRole("dialog", { name: "dataRecovery.dialog.title" });
    expect(dialog).toBeInTheDocument();
    const checkboxes = screen.getAllByRole("checkbox") as HTMLInputElement[];
    expect(checkboxes.map((box) => box.checked)).toEqual([true, false, true, true]);

    fireEvent.click(screen.getByRole("button", { name: "dataRecovery.dialog.confirm" }));

    await waitFor(() =>
      expect(invokeCmd).toHaveBeenCalledWith(CMD.DATA_RECOVERY_SESSION_INSPECT, {
        sourceRoot: SOURCE.root,
        options: { conversations: true, skills: false, tasks: true, comprehensive: true },
        scopeToken: SESSION.targetScope,
      }),
    );
    expect(
      await screen.findByRole("dialog", { name: "dataRecovery.approval.title" }),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "dataRecovery.approval.confirm" }));
    expect(
      await screen.findByText(
        /dataRecovery\.report\.counter\|.*"imported":10,"updated":1,"skipped":1,"conflicted":0,"failed":0/,
      ),
    ).toBeInTheDocument();
    expect(screen.getByText(/dataRecovery\.report\.warnings\|/)).toBeInTheDocument();
    expect(onResult).toHaveBeenCalledWith(transientSuccess("dataRecovery.merge.done"));
    expect(refreshThreadList).toHaveBeenCalledTimes(1);
    expect(loadWorkspaces).toHaveBeenCalledTimes(1);
    expect(loadTasks).toHaveBeenCalledTimes(1);
    // 合并后自动重扫。
    expect(invokeCmd.mock.calls.filter(([cmd]) => cmd === CMD.DATA_RECOVERY_SCAN)).toHaveLength(2);
  });

  it("disables merge for sources written by a newer schema", async () => {
    invokeCmd.mockResolvedValueOnce([{ ...SOURCE, schemaTooNew: true }]);
    render(<DataRecoverySection onResult={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "dataRecovery.scan.action" }));
    expect(await screen.findByRole("button", { name: "dataRecovery.source.merge" })).toBeDisabled();
    expect(screen.getByText("dataRecovery.source.schemaTooNew")).toBeInTheDocument();
  });

  it("allows inspecting a source that only has comprehensive domains", async () => {
    const source = {
      ...SOURCE,
      conversationCount: 0,
      skillCount: 0,
      taskCount: 0,
    };
    invokeCmd.mockImplementation(async (cmd: string) => {
      if (cmd === CMD.DATA_RECOVERY_SCAN) return [source];
      if (cmd === CMD.DATA_RECOVERY_SESSION_INSPECT) return { ...SESSION, state: "inspect" };
      throw new Error(`unexpected ${cmd}`);
    });
    render(<DataRecoverySection onResult={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "dataRecovery.scan.action" }));
    fireEvent.click(await screen.findByRole("button", { name: "dataRecovery.source.merge" }));

    const checkboxes = screen.getAllByRole("checkbox") as HTMLInputElement[];
    expect(checkboxes.map((box) => box.checked)).toEqual([false, false, false, true]);
    fireEvent.click(screen.getByRole("button", { name: "dataRecovery.dialog.confirm" }));
    await waitFor(() =>
      expect(invokeCmd).toHaveBeenCalledWith(CMD.DATA_RECOVERY_SESSION_INSPECT, {
        sourceRoot: source.root,
        options: { conversations: false, skills: false, tasks: false, comprehensive: true },
        scopeToken: SESSION.targetScope,
      }),
    );
  });
});
