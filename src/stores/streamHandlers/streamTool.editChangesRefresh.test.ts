/**
 * 工具结果触发改动栏刷新的口径（Q446 ②）。
 *
 * 终端命令结果不再刷新改动栏（宿主每次都要整读整段对话的全部改动），但文件树 /
 * 编辑器 / git 的刷新照旧；写文件类工具（text_file / file_* / office 改写）照常立即触发。
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatState } from "../chatState";
import { useEditChangesStore } from "../editChangesStore";
import {
  isEditChangesRefreshTool,
  isWorkspaceMutationTool,
  scheduleFileMutationRefresh,
} from "./fileRefresh";
import { createStreamLocalState, type StreamContext } from "./streamSegments";
import { handleToolResult, handleToolStart } from "./streamTool";

/** 替换真实 store 的节流入口：只看是否被触发，不真的去拉列表。 */
const editChanges = { scheduleRefresh: vi.fn() };

vi.mock("../editorStore", () => ({
  useEditorStore: { getState: () => ({ openFile: vi.fn(), revealRange: vi.fn() }) },
}));
vi.mock("./fileRefresh", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./fileRefresh")>()),
  scheduleFileMutationRefresh: vi.fn(),
}));
vi.mock("./streamNotifications", () => ({ notifyPendingApproval: vi.fn() }));

const TID = "thread-1";
const TERMINAL = "terminal";

function createCtx() {
  const state = { segmentsByThread: { [TID]: [] } } as unknown as ChatState;
  const ctx = {
    threadId: TID,
    assistantTurnId: "turn-assistant-1",
    set: (partial: Partial<ChatState> | ((s: ChatState) => Partial<ChatState>)) => {
      Object.assign(state, typeof partial === "function" ? partial(state) : partial);
    },
    get: () => state,
  } as unknown as StreamContext;
  return { ctx, local: createStreamLocalState() };
}

function runTool(tool: string, args: Record<string, unknown>, callId: string): void {
  const { ctx, local } = createCtx();
  const input = JSON.stringify(args);
  handleToolStart({ tool, call_id: callId, input }, ctx, local);
  handleToolResult({ tool, call_id: callId, output: "ok" }, ctx, local);
}

describe("工具结果 → 改动栏刷新", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useEditChangesStore.setState({ scheduleRefresh: editChanges.scheduleRefresh });
  });

  it.each([
    ["execute", true],
    ["wait", true],
    ["kill", true],
    ["write", false],
  ])("terminal %s 结果不刷新改动栏，文件树 / git 刷新保持原样", (action, refreshesFiles) => {
    runTool(TERMINAL, { action, command: "npm test", shell_id: "s1" }, `call-${action}`);

    expect(editChanges.scheduleRefresh).not.toHaveBeenCalled();
    if (refreshesFiles) {
      // 原有行为：无法得知命令改了哪些文件，整树刷新（路径 null）。
      expect(scheduleFileMutationRefresh).toHaveBeenCalledTimes(1);
      expect(scheduleFileMutationRefresh).toHaveBeenCalledWith(null);
    } else {
      expect(scheduleFileMutationRefresh).not.toHaveBeenCalled();
    }
  });

  it.each([
    ["text_file create", "text_file", { action: "create", path: "/ws/a.ts", content: "x" }],
    [
      "text_file modify",
      "text_file",
      { action: "modify", path: "/ws/a.ts", old_text: "x", new_text: "y" },
    ],
    ["file_create", "file_create", { path: "/ws/a.ts", content: "x" }],
    ["office apply_changes", "office", { action: "apply_changes", path: "/ws/a.docx" }],
  ])("%s 结果立即刷新改动栏与文件树", (_label, tool, args) => {
    runTool(tool, args, "call-write");

    expect(editChanges.scheduleRefresh).toHaveBeenCalledTimes(1);
    expect(editChanges.scheduleRefresh).toHaveBeenCalledWith(TID);
    expect(scheduleFileMutationRefresh).toHaveBeenCalledWith(args.path);
  });

  it("只读工具两边都不刷新", () => {
    runTool("text_file", { action: "read", path: "/ws/a.ts" }, "call-read");
    runTool(TERMINAL, { action: "read", shell_id: "s1" }, "call-term-read");

    expect(editChanges.scheduleRefresh).not.toHaveBeenCalled();
    expect(scheduleFileMutationRefresh).not.toHaveBeenCalled();
  });

  it("isEditChangesRefreshTool 只去掉终端，isWorkspaceMutationTool 判定不变", () => {
    expect(isWorkspaceMutationTool(TERMINAL, { action: "execute" })).toBe(true);
    expect(isEditChangesRefreshTool(TERMINAL, { action: "execute" })).toBe(false);
    expect(isEditChangesRefreshTool("Terminal", { action: "wait" })).toBe(false);
    expect(isEditChangesRefreshTool("text_file", { action: "modify" })).toBe(true);
    expect(isEditChangesRefreshTool("office", { action: "restore_version" })).toBe(true);
    expect(isEditChangesRefreshTool("file_read")).toBe(false);
  });
});
