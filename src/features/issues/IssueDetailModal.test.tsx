import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { CMD } from "../../platform/commands";

const invokeCmd = vi.hoisted(() => vi.fn());
vi.mock("../../platform/invoke", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../platform/invoke")>()),
  invokeCmd,
}));
vi.mock("../../platform/listen", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../platform/listen")>()),
  listenHostEvent: vi.fn(async () => () => undefined),
}));

import type { IssueRecord } from "../../generated/commands";
import { initI18n } from "../../i18n";
import { DETAIL_ACTION } from "./detail/detailActionLogic";
import { IssuesPage } from "./IssuesPage";
import { issueRecord } from "./issueTestFixtures";
import { useIssuesStore } from "./issuesStore";
import { useIssuesLayoutStore } from "./board/layoutStore";

const DAY = 86_400_000;
const NOW = Date.now();
/** 三条「要我处理」：紧急（卡住）与低档在「等你回答」组，中档在「待你验收」组；组内按优先级降序。 */
const URGENT = issueRecord({
  id: "iss-a",
  title: "紧急任务",
  status: "stuck",
  priority: 3,
  createdAt: NOW,
  dueAt: NOW - 2 * DAY,
});
const MIDDLE = issueRecord({
  id: "iss-b",
  title: "中档任务",
  status: "awaiting_review",
  priority: 2,
  createdAt: NOW - 5 * DAY,
  dueAt: NOW + 3 * DAY,
});
const LOW = issueRecord({
  id: "iss-c",
  title: "低档任务",
  status: "awaiting_answer",
  priority: 1,
});
const ALL = [URGENT, MIDDLE, LOW];

function byId(id: string): IssueRecord {
  return ALL.find((issue) => issue.id === id) ?? URGENT;
}

function dialogTitle(): string {
  return screen.getByRole("dialog").querySelector("h3")?.textContent ?? "";
}

describe("IssueDetailModal", () => {
  beforeEach(() => {
    useIssuesLayoutStore.setState({ layout: "list" });
    invokeCmd.mockReset();
    invokeCmd.mockImplementation(async (cmd: string, args?: { id?: string }) => {
      if (cmd === CMD.ISSUE_GET) {
        return { issue: byId(args?.id ?? ""), links: [], history: [], mandate: null };
      }
      if (cmd === CMD.ISSUE_LIST) return ALL;
      if (cmd === CMD.ISSUE_INBOX) return { items: ALL, count: ALL.length };
      if (cmd === CMD.ISSUE_SYNC_CONFLICTS) return [];
      return URGENT;
    });
    useIssuesStore.setState(
      { ...useIssuesStore.getInitialState(), issues: ALL, loaded: true },
      true,
    );
  });

  it("列表显示紧急程度、发起时间与截止列，紧急与逾期标红", () => {
    render(<IssuesPage />);
    const row = screen.getByText("紧急任务").closest("button");
    expect(row?.textContent).toMatch(/issues\.priority\.3|高/);
    const due = row?.querySelector("[data-due-tone]");
    expect(due?.getAttribute("data-due-tone")).toBe("urgent");
    expect(due?.className).toContain("text-danger");
    const middleDue = screen
      .getByText("中档任务")
      .closest("button")
      ?.querySelector("[data-due-tone]");
    expect(middleDue?.getAttribute("data-due-tone")).toBe("normal");
  });

  it("点一行打开弹窗，Esc 关闭后焦点回到那一行", async () => {
    render(<IssuesPage />);
    const row = screen.getByText("中档任务").closest("button");
    expect(row).not.toBeNull();
    row?.focus();
    fireEvent.click(row as HTMLElement);
    await screen.findByRole("dialog");
    await waitFor(() => expect(dialogTitle()).toBe("中档任务"));
    expect(screen.getByTestId("issue-properties")).toBeTruthy();
    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(useIssuesStore.getState().openId).toBeNull();
    expect(document.activeElement).toBe(screen.getByText("中档任务").closest("button"));
  });

  it("↑ / ↓ 切换上一条 / 下一条，到头不再动", async () => {
    render(<IssuesPage />);
    fireEvent.click(screen.getByText("紧急任务"));
    await waitFor(() => expect(dialogTitle()).toBe("紧急任务"));

    fireEvent.keyDown(document, { key: "ArrowUp" });
    expect(useIssuesStore.getState().openId).toBe("iss-a");

    fireEvent.keyDown(document, { key: "ArrowDown" });
    await waitFor(() => expect(dialogTitle()).toBe("低档任务"));
    fireEvent.keyDown(document, { key: "ArrowDown" });
    await waitFor(() => expect(dialogTitle()).toBe("中档任务"));
    fireEvent.keyDown(document, { key: "ArrowDown" });
    expect(useIssuesStore.getState().openId).toBe("iss-b");

    fireEvent.keyDown(document, { key: "ArrowUp" });
    await waitFor(() => expect(dialogTitle()).toBe("低档任务"));
  });

  it("切换后关闭，焦点回到最后看的那一行", async () => {
    render(<IssuesPage />);
    fireEvent.click(screen.getByText("紧急任务"));
    await waitFor(() => expect(dialogTitle()).toBe("紧急任务"));
    fireEvent.keyDown(document, { key: "ArrowDown" });
    await waitFor(() => expect(dialogTitle()).toBe("低档任务"));
    fireEvent.click(screen.getByRole("button", { name: /issues\.detail\.close|关闭/ }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(document.activeElement).toBe(screen.getByText("低档任务").closest("button"));
  });

  it("在输入框里按方向键不切换任务", async () => {
    render(<IssuesPage />);
    fireEvent.click(screen.getByText("紧急任务"));
    await waitFor(() => expect(dialogTitle()).toBe("紧急任务"));
    // 输入框要先点一个要填内容的操作才展开（这里点「回复」）。
    const dialog = screen.getByRole("dialog");
    expect(dialog.querySelector("textarea")).toBeNull();
    const reply = dialog.querySelector(`[data-detail-action="${DETAIL_ACTION.reply}"]`);
    expect(reply).not.toBeNull();
    fireEvent.click(reply as HTMLElement);
    const textarea = dialog.querySelector("textarea");
    expect(textarea).not.toBeNull();
    act(() => textarea?.focus());
    fireEvent.keyDown(textarea as HTMLTextAreaElement, { key: "ArrowDown" });
    expect(useIssuesStore.getState().openId).toBe("iss-a");
  });

  it("时间线里结束事件显示结果名与备注，不显示原始枚举；标题栏没有变更历史按钮", async () => {
    const history = [
      { id: "h2", at: NOW, actor: "self", kind: "ended", text: "completed\n自测：标记完成" },
      { id: "h1", at: NOW - 1, actor: "self", kind: "ended", text: "dropped" },
    ];
    invokeCmd.mockImplementation(async (cmd: string, args?: { id?: string }) => {
      if (cmd === CMD.ISSUE_GET) {
        return { issue: byId(args?.id ?? ""), links: [], history, mandate: null };
      }
      if (cmd === CMD.ISSUE_LIST) return ALL;
      if (cmd === CMD.ISSUE_INBOX) return { items: ALL, count: ALL.length };
      if (cmd === CMD.ISSUE_SYNC_CONFLICTS) return [];
      return URGENT;
    });
    await initI18n("zh-CN");
    render(<IssuesPage />);
    fireEvent.click(screen.getByText("紧急任务"));
    // 时间线直接在正文里（待办历史 F2），标题栏不再有「变更历史」。
    const list = await screen.findByTestId("issue-history");
    expect(screen.queryByRole("button", { name: "变更历史" })).toBeNull();
    const [withNote, plain] = Array.from(list.querySelectorAll("li")).map((li) => li.textContent);
    // 每条是「谁 种类 · 结果名」、时间，备注另起一段排在最后。
    expect(withNote).toMatch(/^我 结束 · 已完成/);
    expect(withNote).toMatch(/自测：标记完成$/);
    expect(plain).toMatch(/^我 结束 · 不做了/);
    expect(list.querySelectorAll("li p")).toHaveLength(1);
    expect(list.textContent).not.toMatch(/· completed|· dropped/);
  });

  it("上一条 / 下一条按钮在两端禁用", async () => {
    render(<IssuesPage />);
    fireEvent.click(screen.getByText("紧急任务"));
    await waitFor(() => expect(dialogTitle()).toBe("紧急任务"));
    const prev = screen.getByRole("button", { name: /issues\.detail\.prev|上一条/ });
    const next = screen.getByRole("button", { name: /issues\.detail\.next|下一条/ });
    expect((prev as HTMLButtonElement).disabled).toBe(true);
    expect((next as HTMLButtonElement).disabled).toBe(false);
  });
});
