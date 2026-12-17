import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { CMD } from "../../../platform/commands";

const invokeCmd = vi.hoisted(() => vi.fn());

vi.mock("../../../platform/invoke", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../platform/invoke")>()),
  invokeCmd,
}));
vi.mock("../../../platform/listen", () => ({
  listenHostEvent: () => Promise.resolve(() => undefined),
}));
vi.mock("../../../platform/accountScope", () => ({ requireAccountScopeToken: () => "scope-1" }));
vi.mock("../sendToThread", () => ({ sendToThread: vi.fn() }));

import type { ThreadMemoryEntry } from "../../../generated/commands";
import { ChatThreadMemoryButton } from "./ChatThreadMemoryButton";
import { THREAD_MEMORY_PREVIEW_CLAMP_CLASS, THREAD_MEMORY_PREVIEW_LINES } from "./constants";

const THREAD = "thread-1";
const LONG_TEXT = "很长的一条记忆，".repeat(60);
/** 弹层打开时 antd 给触发按钮挂 aria-describedby，关上即摘掉，不受离场动画影响。 */
const OPEN_MARKER_ATTR = "aria-describedby";
const FULL_TEXT_WAIT_MS = 2000;

function entry(id: string, text: string, revision = 1): ThreadMemoryEntry {
  return { id, scope: "thread", text, revision, created_at: 1, updated_at: 1 };
}

let stored: ThreadMemoryEntry[] = [];

async function openPanel() {
  render(<ChatThreadMemoryButton threadId={THREAD} />);
  const button = await screen.findByTestId("thread-memory-button");
  await waitFor(() => expect(button).toHaveTextContent(String(stored.length)));
  fireEvent.click(button);
  return screen.findByTestId("thread-memory-panel");
}

function trigger() {
  return screen.getByTestId("thread-memory-button");
}

function editRow(text: string) {
  const row = screen.getByText(text).closest("li") as HTMLElement;
  fireEvent.click(within(row).getByRole("button", { name: "threadMemory.edit" }));
}

describe("本对话记忆面板：折叠、悬停全文与独占编辑", () => {
  beforeEach(() => {
    invokeCmd.mockReset();
    stored = [entry("tm-a", LONG_TEXT), entry("tm-b", "不刷新基线", 2), entry("tm-c", "短的")];
    invokeCmd.mockImplementation((cmd: string, args: Record<string, unknown>) => {
      if (cmd === CMD.THREAD_MEMORY_LIST) return Promise.resolve(stored);
      if (cmd === CMD.THREAD_MEMORY_UPDATE) {
        return Promise.resolve(entry(String(args.id), String(args.text), 9));
      }
      return Promise.reject(new Error(cmd));
    });
  });

  it("长文本默认折叠成两行，行数常量与类名一致", async () => {
    await openPanel();
    expect(THREAD_MEMORY_PREVIEW_CLAMP_CLASS).toBe(`line-clamp-${THREAD_MEMORY_PREVIEW_LINES}`);
    for (const text of [LONG_TEXT, "不刷新基线"]) {
      expect(screen.getByText(text)).toHaveClass(THREAD_MEMORY_PREVIEW_CLAMP_CLASS);
    }
  });

  it("被截断的条目悬停时在浮层里显示全文", async () => {
    await openPanel();
    const preview = screen.getByText(LONG_TEXT);
    Object.defineProperty(preview, "scrollHeight", { configurable: true, value: 200 });
    Object.defineProperty(preview, "clientHeight", { configurable: true, value: 40 });
    fireEvent.mouseEnter(preview);
    const full = await screen.findByTestId(
      "thread-memory-full",
      {},
      { timeout: FULL_TEXT_WAIT_MS },
    );
    expect(full).toHaveTextContent(LONG_TEXT.trim());
  });

  it("进入编辑后只渲染正在编辑的那一条", async () => {
    const panel = await openPanel();
    expect(within(panel).getAllByTestId("thread-memory-row")).toHaveLength(3);
    editRow("不刷新基线");
    expect(within(panel).queryAllByTestId("thread-memory-row")).toHaveLength(0);
    expect(within(panel).getByTestId("thread-memory-editor")).toBeInTheDocument();
    expect(within(panel).getByRole("textbox")).toHaveValue("不刷新基线");
    expect(within(panel).queryByText("短的")).not.toBeInTheDocument();
  });

  it("Esc 只退出编辑，弹层仍然打开；不在编辑时 Esc 照常关弹层", async () => {
    const panel = await openPanel();
    editRow("不刷新基线");
    fireEvent.keyDown(screen.getByRole("textbox"), { key: "Escape" });

    expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
    expect(within(panel).getAllByTestId("thread-memory-row")).toHaveLength(3);
    expect(trigger()).toHaveAttribute(OPEN_MARKER_ATTR);
    expect(invokeCmd).not.toHaveBeenCalledWith(CMD.THREAD_MEMORY_UPDATE, expect.anything());

    fireEvent.keyDown(screen.getByText("短的"), { key: "Escape" });
    await waitFor(() => expect(trigger()).not.toHaveAttribute(OPEN_MARKER_ATTR));
  });

  it("取消回到完整列表且不写宿主；保存后写宿主并回到列表", async () => {
    const panel = await openPanel();
    editRow("短的");
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "改了但不要" } });
    fireEvent.click(screen.getByRole("button", { name: "threadMemory.cancel" }));
    expect(within(panel).getAllByTestId("thread-memory-row")).toHaveLength(3);
    expect(screen.getByText("短的")).toBeInTheDocument();
    expect(invokeCmd).not.toHaveBeenCalledWith(CMD.THREAD_MEMORY_UPDATE, expect.anything());

    editRow("短的");
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "改成长一点的" } });
    fireEvent.click(screen.getByRole("button", { name: "threadMemory.save" }));
    await waitFor(() => expect(screen.queryByRole("textbox")).not.toBeInTheDocument());
    expect(within(panel).getAllByTestId("thread-memory-row")).toHaveLength(3);
    expect(screen.getByText("改成长一点的")).toBeInTheDocument();
    expect(trigger()).toHaveAttribute(OPEN_MARKER_ATTR);
    expect(invokeCmd).toHaveBeenCalledWith(
      CMD.THREAD_MEMORY_UPDATE,
      expect.objectContaining({ id: "tm-c", expectedRevision: 1, text: "改成长一点的" }),
    );
  });
});
