/**
 * 待办页的表格形态（页面级）：表头列顺序同常量、没有「发起时间」列、负责人列常驻；
 * 行内改负责人、行操作、点行打开详情在表格里照常可用；负责人面板打开期间浮层不收起。
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { initI18n } from "../../../i18n";
import { CMD } from "../../../platform/commands";

const invokeCmd = vi.hoisted(() => vi.fn());
vi.mock("../../../platform/invoke", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../platform/invoke")>()),
  invokeCmd,
}));
vi.mock("../../../platform/listen", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../platform/listen")>()),
  listenHostEvent: vi.fn(async () => () => undefined),
}));

import { useChatStore } from "../../../stores/chatStore";
import { assigneeChip, confirmPanel, openPanel, pickKind } from "../assignee/assigneePanelTestKit";
import { IssuesPage } from "../IssuesPage";
import { issueRecord } from "../issueTestFixtures";
import { useIssuesStore } from "../issuesStore";
import { useIssuesLayoutStore } from "../board/layoutStore";
import { ISSUE_TABLE_COLUMNS } from "./tableColumns";

const MINE = issueRecord({
  id: "me",
  title: "订会议室",
  status: "idle",
  activity: "idle",
  assigneeKind: "self",
  assigneeThreadId: null,
});
const RUNNING = issueRecord({ id: "run", title: "跑回归" });
const ALL = [MINE, RUNNING];

function rowOf(id: string): HTMLElement {
  const main = document.querySelector<HTMLElement>(`[data-issue-id='${id}']`);
  if (!main) throw new Error(`row ${id} missing`);
  return main.closest("li") as HTMLElement;
}

function overlayOf(id: string): HTMLElement {
  return rowOf(id).querySelector("[data-trailing='overlay']") as HTMLElement;
}

describe("待办页表格", () => {
  beforeAll(async () => {
    await initI18n("zh-CN");
  });

  beforeEach(() => {
    useIssuesLayoutStore.setState({ layout: "list" });
    invokeCmd.mockReset();
    invokeCmd.mockImplementation(async (cmd: string, args?: { id?: string }) => {
      if (cmd === CMD.ISSUE_LIST) return ALL;
      if (cmd === CMD.ISSUE_INBOX) return { items: [], count: 0 };
      if (cmd === CMD.ISSUE_SYNC_CONFLICTS) return [];
      if (cmd === CMD.ISSUE_GET) {
        const issue = ALL.find((item) => item.id === args?.id) ?? MINE;
        return { issue, links: [], history: [], mandate: null };
      }
      if (cmd === CMD.ISSUE_INTAKE_LIST) return null;
      return MINE;
    });
    useChatStore.setState({ threads: [{ id: "thread-exec", title: "执行会话 A" }] as never });
    useIssuesStore.setState(
      { ...useIssuesStore.getInitialState(), issues: ALL, loaded: true },
      true,
    );
  });

  it("表头一行，列顺序与常量一致；没有「发起时间」列", () => {
    render(<IssuesPage />);
    const header = screen.getByTestId("issue-list-header");
    expect(screen.getByTestId("issue-list").firstElementChild).toBe(header);
    const heads = Array.from(header.querySelectorAll("[data-col-head]"));
    expect(heads.map((head) => head.getAttribute("data-col-head"))).toEqual(
      ISSUE_TABLE_COLUMNS.map((column) => column.key),
    );
    expect(header.querySelector("[data-col-head='type']")?.textContent).toBe("类型");
    expect(header.querySelector("[data-col-head='updated']")?.textContent).toBe("更新时间");
    expect(header.textContent).not.toContain("发起时间");
  });

  it("负责人列常驻（不靠悬停浮层）", () => {
    render(<IssuesPage />);
    for (const id of ["me", "run"]) {
      const cell = rowOf(id).querySelector("[data-col='assignee']") as HTMLElement;
      expect(cell.closest("[data-trailing]")).toBeNull();
    }
    expect(rowOf("me").querySelector("[data-col='assignee']")?.textContent).toBe("我自己");
    expect(rowOf("run").querySelector("[data-col='assignee']")?.textContent).toBe("执行会话 A");
  });

  it("点行打开详情", async () => {
    render(<IssuesPage />);
    fireEvent.click(rowOf("run").querySelector("[data-issue-id='run']") as HTMLElement);
    expect(await screen.findByRole("dialog")).toBeTruthy();
    await waitFor(() => expect(useIssuesStore.getState().openId).toBe("run"));
  });

  it("行操作在浮层里，点「完成」走关闭命令且不打开详情", async () => {
    render(<IssuesPage />);
    const actions = within(overlayOf("me")).getByTestId("issue-row-actions");
    fireEvent.click(within(actions).getByRole("button", { name: "完成" }));
    await waitFor(() =>
      expect(invokeCmd).toHaveBeenCalledWith(
        CMD.ISSUE_CLOSE,
        expect.objectContaining({ id: "me", outcome: "completed" }),
      ),
    );
    expect(useIssuesStore.getState().openId).toBeNull();
  });

  it("行内改负责人：面板打开期间浮层钉住，选「我自己」确定后走 issue_reassign", async () => {
    render(<IssuesPage />);
    const overlay = overlayOf("run");
    expect(overlay).toHaveAttribute("data-pinned", "false");
    const panel = openPanel(assigneeChip(overlay));
    await waitFor(() => expect(overlay).toHaveAttribute("data-pinned", "true"));
    fireEvent.mouseLeave(rowOf("run"));
    expect(overlay).toHaveAttribute("data-pinned", "true");
    pickKind(panel, "self");
    confirmPanel(panel);
    await waitFor(() =>
      expect(invokeCmd.mock.calls.some(([cmd]) => cmd === CMD.ISSUE_REASSIGN)).toBe(true),
    );
    const call = invokeCmd.mock.calls.find(([cmd]) => cmd === CMD.ISSUE_REASSIGN)!;
    expect(call[1]).toMatchObject({ id: "run", input: { kind: "self" } });
    expect(useIssuesStore.getState().openId).toBeNull();
  });
});
