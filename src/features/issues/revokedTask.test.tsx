import { describe, expect, it, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";

const invokeCmd = vi.hoisted(() => vi.fn(async () => null));
vi.mock("../../platform/invoke", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../platform/invoke")>()),
  invokeCmd,
}));
// 详情里「运行命令」那一行会订阅宿主事件（useExecCapState）；测试环境没有宿主，订阅换成空实现。
vi.mock("../../platform/listen", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../platform/listen")>()),
  listenHostEvent: vi.fn(async () => () => undefined),
}));

import type { IssueDetail } from "../../generated/commands";
import { DetailTimeline } from "./detail/DetailTimeline";
import { IssueDetailPanel } from "./IssueDetailPanel";
import { issueRecord } from "./issueTestFixtures";
import {
  displayIssueTitle,
  isRevokedIssue,
  isRevokedTitle,
  REVOKED_EMPTY_KEY,
  REVOKED_TITLE_KEY,
  REVOKED_TITLE_PLACEHOLDER,
} from "./revokedTask";
import { REVOKED_HISTORY_TEXT_KEY, revokedHistoryHidesText } from "./revokedHistory";

const ORIGINAL_TITLE = "修登录页白屏的私密细节";
const ORIGINAL_NOTE = "客户 A 的合同号 12345";
const HISTORY_PLACEHOLDER = new RegExp(`${REVOKED_HISTORY_TEXT_KEY}|内容已随撤回隐藏`);

function historyEntry(id: string, kind: string, text: string) {
  return { id, at: 1, actor: "self", kind, text };
}

const echo = (key: string) => key;

/** 时间线直接在详情正文里（待办历史 F2）：渲染时间线，返回历史列表。 */
async function openHistory(detail: IssueDetail) {
  const view = render(<DetailTimeline detail={detail} />);
  return { list: await screen.findByTestId("issue-history"), unmount: view.unmount };
}

describe("revokedTask", () => {
  it("占位标题换成本地化文案，普通标题原样", () => {
    expect(isRevokedTitle(REVOKED_TITLE_PLACEHOLDER)).toBe(true);
    expect(displayIssueTitle(REVOKED_TITLE_PLACEHOLDER, echo)).toBe(REVOKED_TITLE_KEY);
    expect(isRevokedTitle("修一下登录")).toBe(false);
    expect(displayIssueTitle("修一下登录", echo)).toBe("修一下登录");
  });

  it("撤回的任务详情显示空态，普通任务不显示", () => {
    const revoked = issueRecord({ title: REVOKED_TITLE_PLACEHOLDER, acceptance: "" });
    const { unmount } = render(
      <IssueDetailPanel detail={{ issue: revoked, links: [], history: [], mandate: null }} />,
    );
    const empty = screen.getByTestId("issue-revoked-empty");
    expect(empty.textContent).toMatch(new RegExp(`${REVOKED_EMPTY_KEY}|已撤回`));
    unmount();
    render(
      <IssueDetailPanel detail={{ issue: issueRecord(), links: [], history: [], mandate: null }} />,
    );
    expect(screen.queryByTestId("issue-revoked-empty")).toBeNull();
  });

  it("撤回后详情历史里看不到原标题与正文，只看到占位", async () => {
    const history = [
      historyEntry("h1", "created", ORIGINAL_TITLE),
      historyEntry("h2", "note", ORIGINAL_NOTE),
      historyEntry("h3", "external_edited", "title,description"),
    ];
    const revoked = issueRecord({ title: REVOKED_TITLE_PLACEHOLDER, acceptance: "" });
    const { list, unmount } = await openHistory({
      issue: revoked,
      links: [],
      history,
      mandate: null,
    });
    expect(list.textContent).not.toContain(ORIGINAL_TITLE);
    expect(list.textContent).not.toContain(ORIGINAL_NOTE);
    const items = within(list).getAllByRole("listitem");
    expect(items[0].textContent).toMatch(HISTORY_PLACEHOLDER);
    expect(items[1].textContent).toMatch(HISTORY_PLACEHOLDER);
    // 只写字段名的条目照常显示。
    expect(items[2].textContent).toContain("title,description");
    unmount();
    // 对照：没撤回的任务照常显示原文。
    const { list: live } = await openHistory({
      issue: issueRecord(),
      links: [],
      history,
      mandate: null,
    });
    expect(live.textContent).toContain(ORIGINAL_TITLE);
    expect(live.textContent).not.toMatch(HISTORY_PLACEHOLDER);
  });

  it("撤回后哪些历史正文要隐藏：空正文、只写字段名、不带备注的结束照常显示", () => {
    expect(revokedHistoryHidesText({ kind: "created", text: ORIGINAL_TITLE })).toBe(true);
    expect(revokedHistoryHidesText({ kind: "some_future_kind", text: "x" })).toBe(true);
    expect(revokedHistoryHidesText({ kind: "created", text: "" })).toBe(false);
    expect(revokedHistoryHidesText({ kind: "external_overridden", text: "title" })).toBe(false);
    expect(revokedHistoryHidesText({ kind: "ended", text: "completed" })).toBe(false);
    expect(revokedHistoryHidesText({ kind: "ended", text: "dropped\n原因" })).toBe(true);
  });

  it("有宿主 todo 时看 todo.revoked，没有时才用占位标题兜底", () => {
    expect(isRevokedIssue("修一下登录", { revoked: true })).toBe(true);
    expect(isRevokedIssue(REVOKED_TITLE_PLACEHOLDER, { revoked: false })).toBe(false);
    expect(isRevokedIssue(REVOKED_TITLE_PLACEHOLDER, null)).toBe(true);
    expect(isRevokedIssue("修一下登录", null)).toBe(false);
    const todo = {
      deleted: false,
      private: false,
      unsynced: false,
      deletable: false,
      restorable: false,
      revoked: true,
      readOnly: true,
    };
    const detail = { issue: issueRecord(), links: [], history: [], mandate: null, todo };
    const labels = [
      /issues\.action\.reply|回复/,
      /issues\.action\.close|^结束$/,
      /issues\.action\.stop|停止/,
    ];
    const writable = { ...detail, todo: { ...todo, readOnly: false } };
    const { unmount } = render(<IssueDetailPanel detail={writable} />);
    // 对照：不只读时这几个按钮都在。
    for (const label of labels) expect(screen.getByRole("button", { name: label })).toBeTruthy();
    unmount();
    render(<IssueDetailPanel detail={detail} />);
    expect(screen.getByTestId("issue-revoked-empty")).toBeTruthy();
    for (const label of labels) expect(screen.queryByRole("button", { name: label })).toBeNull();
  });
});
