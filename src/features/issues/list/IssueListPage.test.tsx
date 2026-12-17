/**
 * 待办页统一列表的页面级核对（Q175 D1b 返工）：新增的类型 / 负责列与一句提示、筛选后仍按
 * 「在等谁」分组且空组不显示、只有三个视图加底部「接入与研判设置」、完成 → 已完成 → 恢复。
 */
import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { IssueRecord } from "../../../generated/commands";
import { CMD } from "../../../platform/commands";
import { EVENT } from "../../../platform/events";

const mocks = vi.hoisted(() => ({ invokeCmd: vi.fn(), emitUiEvent: vi.fn() }));
vi.mock("../../../platform/invoke", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../platform/invoke")>()),
  invokeCmd: mocks.invokeCmd,
}));
vi.mock("../../../platform/emit", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../platform/emit")>()),
  emitUiEvent: mocks.emitUiEvent,
}));
vi.mock("../../../platform/listen", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../platform/listen")>()),
  listenHostEvent: vi.fn(async () => () => undefined),
}));

import { initI18n } from "../../../i18n";
import { useChatStore } from "../../../stores/chatStore";
import { intakeItem, intakeListing } from "../intake/intakeTestFixtures";
import { IssuesPage } from "../IssuesPage";
import { issueRecord } from "../issueTestFixtures";
import { useIssuesStore } from "../issuesStore";
import { useIssuesLayoutStore } from "../board/layoutStore";
import { DETAIL_TEST_ID } from "../detail/detailConstants";
import { ISSUE_LIST_GROUPS } from "./constants";

const NOW = Date.now();
const MINE = issueRecord({
  id: "me",
  title: "订会议室",
  status: "idle",
  activity: "idle",
  assigneeKind: "self",
  assigneeThreadId: null,
});
const ASKED = issueRecord({
  id: "ask",
  title: "选发布分支",
  status: "awaiting_answer",
  question: "发 release 还是 main？",
  source: "github",
});
const RUNNING = issueRecord({ id: "run", title: "跑回归", source: "github" });
const FINISHED = issueRecord({
  id: "fin",
  title: "整理周报",
  status: "ended",
  phase: "ended",
  activity: "idle",
  outcome: "completed",
  endedBy: "self",
  endedAt: NOW,
});
const INCOMING = intakeItem({ id: "in-1", title: "登录页白屏" });

let db: IssueRecord[] = [];

function upsert(record: IssueRecord): IssueRecord {
  db = db.map((issue) => (issue.id === record.id ? record : issue));
  return record;
}

function groupOf(id: string): string | null {
  const row = document.querySelector(`[data-issue-id='${id}']`);
  return row?.closest("section[data-group]")?.getAttribute("data-group") ?? null;
}

function shownGroupKeys(): string[] {
  return Array.from(document.querySelectorAll("section[data-group]")).map(
    (section) => section.getAttribute("data-group") ?? "",
  );
}

function rowOf(id: string): HTMLElement {
  const row = document.querySelector<HTMLElement>(`[data-issue-id='${id}']`);
  if (!row) throw new Error(`row ${id} not rendered`);
  return row;
}

function cell(id: string, col: string): string {
  return rowOf(id).querySelector(`[data-col='${col}']`)?.textContent ?? "";
}

function tab(name: RegExp): HTMLElement {
  return screen.getByRole("tab", { name });
}

/** 详情里的「恢复」先在原位展开选填的说明框（详情稿 v13），点框里的「恢复」才发给宿主。 */
const DETAIL_RESUME = /^(issues\.action\.resume|恢复)$/;
async function resumeInDetail(): Promise<void> {
  const dialog = await screen.findByRole("dialog");
  fireEvent.click(await within(dialog).findByRole("button", { name: DETAIL_RESUME }));
  const form = await within(dialog).findByTestId(DETAIL_TEST_ID.form);
  fireEvent.click(within(form).getByRole("button", { name: DETAIL_RESUME }));
}

describe("统一列表页（返工核对）", () => {
  beforeEach(() => {
    useIssuesLayoutStore.setState({ layout: "list" });
    db = [MINE, ASKED, RUNNING, FINISHED];
    mocks.emitUiEvent.mockReset();
    mocks.emitUiEvent.mockResolvedValue(undefined);
    mocks.invokeCmd.mockReset();
    mocks.invokeCmd.mockImplementation(
      async (cmd: string, args?: { id?: string; outcome?: IssueRecord["outcome"] }) => {
        const found = db.find((issue) => issue.id === args?.id) ?? MINE;
        switch (cmd) {
          case CMD.ISSUE_LIST:
            return db;
          case CMD.ISSUE_INBOX:
            return { items: [], count: 0 };
          case CMD.ISSUE_INTAKE_LIST:
            return intakeListing([INCOMING]);
          case CMD.ISSUE_SYNC_CONFLICTS:
            return [];
          case CMD.ISSUE_GET:
            return { issue: found, links: [], history: [], mandate: null };
          case CMD.ISSUE_CLOSE:
            return upsert({
              ...found,
              status: "ended",
              phase: "ended",
              outcome: args?.outcome ?? null,
              endedBy: "self",
              endedAt: NOW,
            });
          case CMD.ISSUE_RESUME: {
            // 宿主 `lifecycle::resume`：回到 open、清掉结局；本人任务（无负责对话）回到 Idle，
            // 其余排队重新投递（`IssueRecord::resumed_as`）。
            const selfOnly = found.assigneeKind === "self" && found.assigneeThreadId === null;
            const resumedAs = selfOnly ? "idle" : "queued";
            return upsert({
              ...found,
              status: resumedAs,
              phase: "open",
              activity: resumedAs,
              outcome: null,
              endedBy: null,
              endedAt: null,
            });
          }
          default:
            return null;
        }
      },
    );
    useChatStore.setState({
      threads: [{ id: "thread-exec", title: "执行会话 A" }] as never,
    });
    useIssuesStore.setState(
      { ...useIssuesStore.getInitialState(), issues: db, loaded: true },
      true,
    );
  });

  it("表头有类型、负责两列；行里有类型「—」、负责人和一句提示", async () => {
    render(<IssuesPage />);
    await waitFor(() => expect(screen.getByText("登录页白屏")).toBeTruthy());
    const header = screen.getByTestId("issue-list").firstElementChild as HTMLElement;
    expect(header.textContent).toMatch(/issues\.list\.column\.type|类型/);
    expect(header.textContent).toMatch(/issues\.list\.column\.assignee|负责/);
    expect(header.textContent).toMatch(/issues\.list\.column\.updated|更新时间/);
    expect(header.textContent).toMatch(/issues\.column\.due|截止/);

    expect(cell("me", "type")).toBe("—");
    expect(cell("me", "assignee")).toMatch(/issues\.list\.assignee\.self|我自己/);
    expect(cell("run", "assignee")).toBe("执行会话 A");
    expect(cell("in-1", "assignee")).toMatch(/issues\.list\.assignee\.none|未指派/);
    expect(cell("ask", "hint")).toBe("发 release 还是 main？");
    expect(cell("run", "hint")).toMatch(/issues\.statusHint\.running|执行者正在处理/);
    expect(cell("in-1", "hint")).toBe("前端登录页");
  });

  it("负责对话标题为空时，负责人列显示「新对话」", async () => {
    await initI18n("zh-CN");
    useChatStore.setState({ threads: [{ id: "thread-exec", title: "" }] as never });
    render(<IssuesPage />);
    await waitFor(() => expect(screen.getByText("跑回归")).toBeTruthy());
    expect(cell("run", "assignee")).toBe("新对话");
  });

  it("筛选后仍按「在等谁」的顺序分组，空组不显示", async () => {
    render(<IssuesPage />);
    await waitFor(() => expect(screen.getByText("登录页白屏")).toBeTruthy());
    expect(shownGroupKeys()).toEqual(["intake", "answer", "doing", "todo"]);

    fireEvent.click(screen.getByTestId("issue-filter-button"));
    const group = await screen.findByRole("group", { name: /issues\.list\.filter\.source|来源/ });
    const github = Array.from(group.querySelectorAll("button")).find((button) =>
      /issues\.list\.source\.github|GitHub/.test(button.textContent ?? ""),
    );
    fireEvent.click(github as HTMLElement);
    // 「待接入」组头挂着拉取入口，总览里空了也保留（D1a 的 ALWAYS_SHOWN_GROUPS）；其余空组都不画。
    expect(shownGroupKeys()).toEqual(["intake", "answer", "doing"]);
    const order = shownGroupKeys().map((key) =>
      ISSUE_LIST_GROUPS.indexOf(key as (typeof ISSUE_LIST_GROUPS)[number]),
    );
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(groupOf("todo")).toBeNull();
    expect(document.querySelector("[data-issue-id='me']")).toBeNull();
  });

  it("只有总览 / 我派出去的 / 已结束三个视图，底部「接入与研判设置」复用设置深链", async () => {
    render(<IssuesPage />);
    const tabs = screen.getAllByRole("tab").map((item) => item.textContent ?? "");
    expect(tabs).toHaveLength(3);
    expect(tabs[0]).toMatch(/issues\.list\.view\.overview|总览 · 待我处理/);
    expect(tabs[1]).toMatch(/issues\.list\.view\.sent|我派出去的/);
    expect(tabs[2]).toMatch(/issues\.list\.view\.done|已结束/);
    fireEvent.click(screen.getByTestId("intake-settings-link"));
    expect(screen.getByTestId("intake-settings-link").textContent).toMatch(
      /issues\.list\.settings|接收与研判设置/,
    );
    expect(mocks.emitUiEvent).toHaveBeenCalledWith(EVENT.UI.OPEN_SETTINGS, {
      tab: "connect.intake",
    });
  });

  it("本人任务点「完成」后出现在「已完成」分组", async () => {
    render(<IssuesPage />);
    expect(groupOf("me")).toBe("todo");
    fireEvent.click(
      within(rowOf("me").closest("li") as HTMLElement).getByRole("button", {
        name: /issues\.list\.action\.complete|完成/,
      }),
    );
    await waitFor(() => expect(document.querySelector("[data-issue-id='me']")).toBeNull());
    expect(mocks.invokeCmd).toHaveBeenCalledWith(
      CMD.ISSUE_CLOSE,
      expect.objectContaining({ id: "me", outcome: "completed" }),
    );
    fireEvent.click(tab(/issues\.list\.view\.done|已结束/));
    expect(groupOf("me")).toBe("done");
  });

  it("已完成的 Agent 任务在详情里点「恢复」，回到原来的分组", async () => {
    render(<IssuesPage />);
    fireEvent.click(tab(/issues\.list\.view\.done|已结束/));
    expect(groupOf("fin")).toBe("done");
    fireEvent.click(rowOf("fin"));
    await resumeInDetail();
    await waitFor(() =>
      expect(mocks.invokeCmd).toHaveBeenCalledWith(
        CMD.ISSUE_RESUME,
        expect.objectContaining({ id: "fin" }),
      ),
    );
    await waitFor(() => expect(groupOf("fin")).toBeNull());
    fireEvent.click(tab(/issues\.list\.view\.overview|总览/));
    // 结束前它在「进行中」；恢复后宿主把它排回队列，同样落在「进行中」。
    await waitFor(() => expect(groupOf("fin")).toBe("doing"));
  });

  // 原断言：本人任务结束后详情里没有「恢复」（issueActions.resume 只给 Agent 任务）；
  // Q175 D2 补项 b 放开本人任务恢复，改为断言有入口。
  it("本人任务结束后详情里有恢复入口", async () => {
    db = [{ ...MINE, status: "ended", phase: "ended", outcome: "completed", endedAt: NOW }];
    useIssuesStore.setState({ issues: db });
    render(<IssuesPage />);
    fireEvent.click(tab(/issues\.list\.view\.done|已结束/));
    fireEvent.click(rowOf("me"));
    const dialog = await screen.findByRole("dialog");
    await within(dialog).findByTestId(DETAIL_TEST_ID.side);
    expect(within(dialog).queryByRole("button", { name: DETAIL_RESUME })).not.toBeNull();
  });

  it("本人任务未结束时，详情和行内都没有恢复入口", async () => {
    render(<IssuesPage />);
    expect(groupOf("me")).toBe("todo");
    expect(
      within(rowOf("me").closest("li") as HTMLElement).queryByRole("button", {
        name: /issues\.list\.action\.resume|恢复/,
      }),
    ).toBeNull();
    fireEvent.click(rowOf("me"));
    const dialog = await screen.findByRole("dialog");
    await within(dialog).findByTestId(DETAIL_TEST_ID.side);
    expect(within(dialog).queryByRole("button", { name: DETAIL_RESUME })).toBeNull();
  });

  it("本人任务完成 → 已完成 → 行内「恢复」→ 回到「未开始」", async () => {
    render(<IssuesPage />);
    expect(groupOf("me")).toBe("todo");
    fireEvent.click(
      within(rowOf("me").closest("li") as HTMLElement).getByRole("button", {
        name: /issues\.list\.action\.complete|完成/,
      }),
    );
    await waitFor(() => expect(document.querySelector("[data-issue-id='me']")).toBeNull());
    fireEvent.click(tab(/issues\.list\.view\.done|已结束/));
    expect(groupOf("me")).toBe("done");
    fireEvent.click(
      within(rowOf("me").closest("li") as HTMLElement).getByRole("button", {
        name: /issues\.list\.action\.resume|恢复/,
      }),
    );
    await waitFor(() =>
      expect(mocks.invokeCmd).toHaveBeenCalledWith(
        CMD.ISSUE_RESUME,
        expect.objectContaining({ id: "me" }),
      ),
    );
    await waitFor(() => expect(groupOf("me")).toBeNull());
    fireEvent.click(tab(/issues\.list\.view\.overview|总览/));
    await waitFor(() => expect(groupOf("me")).toBe("todo"));
  });

  it("本人任务在详情里点「恢复」，同样回到「未开始」", async () => {
    db = [{ ...MINE, status: "ended", phase: "ended", outcome: "completed", endedAt: NOW }];
    useIssuesStore.setState({ issues: db });
    render(<IssuesPage />);
    fireEvent.click(tab(/issues\.list\.view\.done|已结束/));
    fireEvent.click(rowOf("me"));
    await resumeInDetail();
    await waitFor(() => expect(groupOf("me")).toBeNull());
    fireEvent.click(tab(/issues\.list\.view\.overview|总览/));
    await waitFor(() => expect(groupOf("me")).toBe("todo"));
  });
});

describe("左栏来源分组 0.4.5 不做：不留残余", () => {
  const LIST_DIR = resolve(process.cwd(), "src/features/issues/list");
  const RESIDUE = /sourceGroup|SOURCE_GROUP|sourceNav|SourceNav|SourceRail|sidebarSource|leftRail/;

  it("list/ 下没有左栏 / 来源导航的组件、常量", () => {
    const files = readdirSync(LIST_DIR).filter((name) => !name.endsWith(".test.tsx"));
    expect(files.filter((name) => /Sidebar|Rail|SourceNav|LeftNav/i.test(name))).toEqual([]);
    for (const name of files) {
      expect(readFileSync(join(LIST_DIR, name), "utf8")).not.toMatch(RESIDUE);
    }
  });

  it("zh-CN / en-US 文案里没有左栏来源块的 key", () => {
    for (const locale of ["zh-CN", "en-US"]) {
      const file = resolve(process.cwd(), `src/i18n/locales/${locale}/pages.json`);
      const keys = Object.keys(JSON.parse(readFileSync(file, "utf8")) as Record<string, string>);
      const residue = keys.filter(
        (key) => key.startsWith("issues.") && /sidebar|rail|sourceGroup|nav\.source/i.test(key),
      );
      expect(residue).toEqual([]);
    }
  });
});
