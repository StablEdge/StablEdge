import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { CMD } from "../../../platform/commands";
import { EVENT } from "../../../platform/events";
import { CommandError } from "../../../platform/invoke";

const invokeCmd = vi.hoisted(() => vi.fn());
const hostListeners = vi.hoisted(
  () => new Map<string, (event: { payload: { thread_id: string } }) => void>(),
);
const sendToThread = vi.hoisted(() => vi.fn(() => "sent"));

vi.mock("../../../platform/invoke", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../platform/invoke")>()),
  invokeCmd,
}));
vi.mock("../../../platform/listen", () => ({
  listenHostEvent: (name: string, handler: (event: { payload: { thread_id: string } }) => void) => {
    hostListeners.set(name, handler);
    return Promise.resolve(() => hostListeners.delete(name));
  },
}));
vi.mock("../../../platform/accountScope", () => ({ requireAccountScopeToken: () => "scope-1" }));
vi.mock("../sendToThread", () => ({ sendToThread }));
vi.mock("../../../i18n/t", () => ({
  tChat: (key: string, options: Record<string, unknown>) =>
    `${key} ${String(options.id)} r${String(options.revision)} ${String(options.text)}`,
}));

import type { ThreadMemoryEntry } from "../../../generated/commands";
import { ChatThreadMemoryButton } from "./ChatThreadMemoryButton";
import { THREAD_MEMORY_ERROR } from "./constants";

const THREAD = "thread-1";

function entry(id: string, text: string, revision = 1): ThreadMemoryEntry {
  return { id, scope: "thread", text, revision, created_at: 1, updated_at: 1 };
}

let stored: ThreadMemoryEntry[] = [];

function host(overrides: Partial<Record<string, (args: Record<string, unknown>) => unknown>> = {}) {
  invokeCmd.mockImplementation((cmd: string, args: Record<string, unknown>) => {
    const override = overrides[cmd];
    if (override) return Promise.resolve().then(() => override(args));
    if (cmd === CMD.THREAD_MEMORY_LIST) return Promise.resolve(stored);
    return Promise.reject(new Error(cmd));
  });
}

async function openPanel() {
  render(<ChatThreadMemoryButton threadId={THREAD} />);
  const button = await screen.findByTestId("thread-memory-button");
  await waitFor(() => expect(button).toHaveTextContent(String(stored.length)));
  fireEvent.click(button);
  return screen.findByTestId("thread-memory-panel");
}

function rowOf(text: string) {
  return screen.getByText(text).closest("li") as HTMLElement;
}

describe("本对话记忆面板", () => {
  beforeEach(() => {
    invokeCmd.mockReset();
    sendToThread.mockClear();
    hostListeners.clear();
    stored = [entry("tm-a", "只在工作树里改"), entry("tm-b", "不刷新基线", 2)];
  });

  it("编辑后带修订号与 scope token 保存，列表换成宿主返回的新条目", async () => {
    host({
      [CMD.THREAD_MEMORY_UPDATE]: (args) => entry("tm-b", String(args.text), 3),
    });
    await openPanel();
    fireEvent.click(within(rowOf("不刷新基线")).getByRole("button", { name: "threadMemory.edit" }));
    fireEvent.change(screen.getByRole("textbox", { name: "threadMemory.editLabel" }), {
      target: { value: "loc 基线和主题基线都不刷新" },
    });
    fireEvent.click(screen.getByRole("button", { name: "threadMemory.save" }));

    // 受控 textarea 会把输入同步进文本节点，先等编辑框收起再找列表里的新正文。
    await waitFor(() => expect(screen.queryByRole("textbox")).not.toBeInTheDocument());
    expect(rowOf("loc 基线和主题基线都不刷新")).toHaveAttribute("data-testid", "thread-memory-row");
    expect(invokeCmd).toHaveBeenCalledWith(CMD.THREAD_MEMORY_UPDATE, {
      threadId: THREAD,
      id: "tm-b",
      expectedRevision: 2,
      text: "loc 基线和主题基线都不刷新",
      scopeToken: "scope-1",
    });
  });

  it("取消编辑或内容未变不调用宿主", async () => {
    host();
    await openPanel();
    fireEvent.click(
      within(rowOf("只在工作树里改")).getByRole("button", { name: "threadMemory.edit" }),
    );
    fireEvent.click(screen.getByRole("button", { name: "threadMemory.save" }));
    await waitFor(() => expect(screen.queryByRole("textbox")).not.toBeInTheDocument());
    fireEvent.click(
      within(rowOf("只在工作树里改")).getByRole("button", { name: "threadMemory.edit" }),
    );
    fireEvent.click(screen.getByRole("button", { name: "threadMemory.cancel" }));
    expect(invokeCmd).not.toHaveBeenCalledWith(CMD.THREAD_MEMORY_UPDATE, expect.anything());
  });

  it("修订号冲突时提示并重读，编辑框保留", async () => {
    host({
      [CMD.THREAD_MEMORY_UPDATE]: () => {
        stored = [stored[0], entry("tm-b", "Agent 刚改的内容", 3)];
        throw new CommandError({
          code: THREAD_MEMORY_ERROR.REVISION_CONFLICT,
          message: "changed",
          retryable: true,
        });
      },
    });
    await openPanel();
    fireEvent.click(within(rowOf("不刷新基线")).getByRole("button", { name: "threadMemory.edit" }));
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "我的改法" } });
    fireEvent.click(screen.getByRole("button", { name: "threadMemory.save" }));

    expect(await screen.findByText("threadMemory.error.conflict")).toBeInTheDocument();
    expect(screen.getByRole("textbox")).toHaveValue("我的改法");
    expect(invokeCmd.mock.calls.filter(([cmd]) => cmd === CMD.THREAD_MEMORY_LIST)).toHaveLength(2);
  });

  it("删除先确认，确认后带修订号删除并移出列表", async () => {
    host({ [CMD.THREAD_MEMORY_DELETE]: () => stored[0] });
    await openPanel();
    fireEvent.click(
      within(rowOf("只在工作树里改")).getByRole("button", { name: "threadMemory.delete" }),
    );
    expect(invokeCmd).not.toHaveBeenCalledWith(CMD.THREAD_MEMORY_DELETE, expect.anything());
    expect(screen.getByText("threadMemory.confirmDelete")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "threadMemory.confirmDeleteAction" }));
    await waitFor(() => expect(screen.queryByText("只在工作树里改")).not.toBeInTheDocument());
    expect(invokeCmd).toHaveBeenCalledWith(CMD.THREAD_MEMORY_DELETE, {
      threadId: THREAD,
      id: "tm-a",
      expectedRevision: 1,
      scopeToken: "scope-1",
    });
  });

  it("删除时条目已不在：提示并刷新列表", async () => {
    host({
      [CMD.THREAD_MEMORY_DELETE]: () => {
        stored = [stored[1]];
        throw new CommandError({
          code: THREAD_MEMORY_ERROR.NOT_FOUND,
          message: "gone",
          retryable: false,
        });
      },
    });
    await openPanel();
    fireEvent.click(
      within(rowOf("只在工作树里改")).getByRole("button", { name: "threadMemory.delete" }),
    );
    fireEvent.click(screen.getByRole("button", { name: "threadMemory.confirmDeleteAction" }));
    expect(await screen.findByText("threadMemory.error.notFound")).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByText("只在工作树里改")).not.toBeInTheDocument());
  });

  it("宿主广播本对话的变更时重读，别的对话的变更不理会", async () => {
    host();
    await openPanel();
    const listCalls = () =>
      invokeCmd.mock.calls.filter(([cmd]) => cmd === CMD.THREAD_MEMORY_LIST).length;
    const notify = hostListeners.get(EVENT.HOST.THREAD_MEMORY_CHANGED);
    expect(notify).toBeDefined();

    act(() => notify?.({ payload: { thread_id: "thread-other" } }));
    expect(listCalls()).toBe(1);
    stored = [...stored, entry("tm-c", "Agent 新记下的")];
    act(() => notify?.({ payload: { thread_id: THREAD } }));
    expect(await screen.findByText("Agent 新记下的")).toBeInTheDocument();
  });

  it("升级为项目记忆：交给 Agent 发一轮（走记忆审批卡），面板不直接写长期记忆", async () => {
    host();
    await openPanel();
    fireEvent.click(
      within(rowOf("不刷新基线")).getByRole("button", { name: "threadMemory.upgrade" }),
    );

    expect(sendToThread).toHaveBeenCalledTimes(1);
    expect(sendToThread).toHaveBeenCalledWith(
      THREAD,
      "threadMemory.upgradePrompt tm-b r2 不刷新基线",
    );
    const writes = invokeCmd.mock.calls.map(([cmd]) => cmd as string);
    expect(writes).not.toContain(CMD.MEMORY_CREATE);
    expect(writes).not.toContain(CMD.THREAD_MEMORY_DELETE);
  });
});
