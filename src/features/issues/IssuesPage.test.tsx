import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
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
// 同事开关源码里默认打开（Q227）；可变替身让「关着」的路径仍有覆盖。
const flag = vi.hoisted(() => ({ colleagueEnabled: true }));
vi.mock("./assignee/constants", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./assignee/constants")>()),
  get COLLEAGUE_ASSIGN_ENABLED() {
    return flag.colleagueEnabled;
  },
}));
const loadColleagueRoster = vi.hoisted(() => vi.fn(async () => []));
vi.mock("../../components/Chat/colleagueDirectory", () => ({ loadColleagueRoster }));

import { CommandError } from "../../platform/invoke";
import { ISSUE_ERROR } from "../../platform/issueErrorCodes";
import {
  KIND_NAME,
  confirmButton,
  confirmPanel,
  openPanel,
  pickKind,
} from "./assignee/assigneePanelTestKit";
import { draftFromReminder } from "./issueDraft";
import { useIssueDraftRequestStore } from "./issueDraftRequestStore";
import { IssuesPage } from "./IssuesPage";
import { issueRecord } from "./issueTestFixtures";
import { useIssuesStore } from "./issuesStore";
import { useIssuesLayoutStore } from "./board/layoutStore";

const ESCALATED = issueRecord({
  id: "iss-esc",
  title: "推送修复",
  status: "awaiting_review",
  escalationTier: "push_pr",
  escalationDetail: "git push",
});
const RUNNING = issueRecord({ id: "iss-run", title: "跑着的任务" });
const POLICY = {
  dispatchTiers: ["read_only", "local_edit", "commit", "push_pr", "merge", "external_message"],
  defaultTier: "commit",
  defaultReviewer: "human",
  policyVersion: "v",
  titleMaxChars: 120,
  descriptionMaxChars: 8000,
  acceptanceMaxChars: 4000,
  priorityMax: 3,
};

describe("IssuesPage", () => {
  beforeEach(() => {
    // 这一组测列表；没选过显示方式时的选择卡片见 board/IssueBoardView.test.tsx。
    useIssuesLayoutStore.setState({ layout: "list" });
    flag.colleagueEnabled = true;
    invokeCmd.mockReset();
    invokeCmd.mockImplementation(async (cmd: string) => {
      if (cmd === CMD.ISSUE_GET) {
        return { issue: ESCALATED, links: [], history: [], mandate: null };
      }
      if (cmd === CMD.ISSUE_POLICY_GET) return POLICY;
      if (cmd === CMD.ISSUE_LIST) return [ESCALATED, RUNNING];
      if (cmd === CMD.ISSUE_INBOX) return { items: [ESCALATED], count: 1 };
      if (cmd === CMD.ISSUE_SYNC_CONFLICTS) return [];
      return ESCALATED;
    });
    useIssuesStore.setState(
      { ...useIssuesStore.getInitialState(), issues: [ESCALATED, RUNNING], loaded: true },
      true,
    );
  });

  it("groups the overview by who it waits for and switches views", () => {
    render(<IssuesPage />);
    expect(screen.getByTestId("issue-group-approve").textContent).toContain("推送修复");
    expect(screen.getByTestId("issue-group-doing").textContent).toContain("跑着的任务");
    expect(screen.getByTestId("issue-group-approve").textContent).not.toContain("跑着的任务");
    fireEvent.click(screen.getByRole("tab", { name: /issues\.list\.view\.sent|我派出去的/ }));
    expect(screen.getByText("跑着的任务")).toBeTruthy();
    fireEvent.click(screen.getByRole("tab", { name: /issues\.list\.view\.done|已结束/ }));
    expect(screen.queryByText("跑着的任务")).toBeNull();
    // 团队版空态仍放蓝色「新建任务」；只在 Me 形态下去掉（meTaskLanes.test.ts）。
    const empty = screen.getByTestId("issue-list-empty");
    expect(
      within(empty).getByRole("button", { name: /issues\.list\.empty\.create|新建任务/ }),
    ).toBeTruthy();
  });

  it("shows one error line with retry instead of the empty state when the first read failed (P-027)", async () => {
    useIssuesStore.setState({ issues: [], loaded: true, loadError: new Error("boom") });
    render(<IssuesPage />);
    const failed = screen.getByTestId("issue-list-failed");
    expect(screen.queryByTestId("issue-list-empty")).toBeNull();
    invokeCmd.mockClear();
    fireEvent.click(within(failed).getByRole("button"));
    await waitFor(() =>
      expect(invokeCmd.mock.calls.some(([cmd]) => cmd === CMD.ISSUE_LIST)).toBe(true),
    );
    await waitFor(() => expect(screen.queryByTestId("issue-list-failed")).toBeNull());
  });

  it("lays out the header as view tabs → search icon → filter → create in one row, no back button", () => {
    render(<IssuesPage />);
    const header = screen.getByTestId("issues-page-header");
    expect(screen.queryByRole("button", { name: /issues\.list\.back|返回对话/ })).toBeNull();
    const tabs = screen.getAllByRole("tab");
    // 平时只有放大镜，没有常驻输入框（F5）。
    expect(screen.queryByRole("textbox")).toBeNull();
    const search = screen.getByRole("button", { name: /issues\.list\.filter\.search|搜索任务/ });
    const filter = screen.getByTestId("issue-filter-button");
    const create = screen.getByRole("button", { name: /issues\.create\.open|新建任务/ });
    expect(tabs).toHaveLength(3);
    const ordered = [...tabs, search, filter, create];
    for (const element of ordered) expect(header.contains(element)).toBe(true);
    for (let i = 1; i < ordered.length; i += 1) {
      const relation = ordered[i - 1]!.compareDocumentPosition(ordered[i]!);
      expect(relation & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    }
    expect(screen.getByRole("region", { name: /issues\.title|待办任务/ })).toBeTruthy();
  });

  it("expands the search capsule on click, filters, and Esc clears and folds it back", () => {
    render(<IssuesPage />);
    fireEvent.click(screen.getByRole("button", { name: /issues\.list\.filter\.search|搜索任务/ }));
    const input = screen.getByRole("textbox", { name: /issues\.list\.filter\.search|搜索任务/ });
    expect(document.activeElement).toBe(input);
    fireEvent.change(input, { target: { value: "推送" } });
    expect(screen.queryByText("跑着的任务")).toBeNull();
    expect(screen.getByText("推送修复")).toBeTruthy();
    fireEvent.keyDown(input, { key: "Escape" });
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(screen.getByText("跑着的任务")).toBeTruthy();
  });

  it("keeps the intake settings link below the list", () => {
    render(<IssuesPage />);
    const link = screen.getByTestId("intake-settings-link");
    const lastRow = screen.getByText("跑着的任务");
    expect(lastRow.compareDocumentPosition(link) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("approves a blocked push from the detail modal", async () => {
    render(<IssuesPage />);
    fireEvent.click(screen.getByText("推送修复"));
    expect(await screen.findByRole("dialog")).toBeTruthy();
    const approve = await screen.findByRole("button", { name: /issues\.action\.approve|批准/ });
    fireEvent.click(approve);
    await waitFor(() =>
      expect(invokeCmd.mock.calls.some(([cmd]) => cmd === CMD.ISSUE_ESCALATION_DECIDE)).toBe(true),
    );
    const call = invokeCmd.mock.calls.find(([cmd]) => cmd === CMD.ISSUE_ESCALATION_DECIDE);
    expect(call?.[1]).toMatchObject({ id: "iss-esc", approve: true });
  });

  it("defaults the create dialog to the local-commit tier and never offers production", async () => {
    render(<IssuesPage />);
    fireEvent.click(screen.getByRole("button", { name: /issues\.create\.open|新建任务/ }));
    await waitFor(() => expect(useIssuesStore.getState().policy).not.toBeNull());
    const selects = screen.getAllByRole("combobox") as HTMLSelectElement[];
    const tierSelect = selects.find((select) =>
      Array.from(select.options).some((option) => option.value === "push_pr"),
    );
    expect(tierSelect?.value).toBe("commit");
    expect(Array.from(tierSelect?.options ?? []).map((option) => option.value)).not.toContain(
      "production",
    );
  });

  it("opens a prefilled create dialog from a draft request and sends source and links", async () => {
    const draft = draftFromReminder({ id: "turn-withdraw-failed:t", title: "撤回失败" });
    useIssueDraftRequestStore.getState().request(draft);
    render(<IssuesPage />);
    expect(useIssueDraftRequestStore.getState().draft).toBeNull();
    expect(await screen.findByDisplayValue("撤回失败")).toBeTruthy();
    await waitFor(() => expect(useIssuesStore.getState().policy).not.toBeNull());
    fireEvent.click(screen.getByRole("button", { name: /issues\.create\.submit|创建并派发/ }));
    await waitFor(() =>
      expect(invokeCmd.mock.calls.some(([cmd]) => cmd === CMD.ISSUE_CREATE)).toBe(true),
    );
    const call = invokeCmd.mock.calls.find(([cmd]) => cmd === CMD.ISSUE_CREATE);
    expect(JSON.stringify(call?.[1])).toContain('"source":"system_reminder"');
    expect(JSON.stringify(call?.[1])).toContain(draft.links[0]!.value);
  });

  it("jumps to the existing task when the reminder was already converted", async () => {
    invokeCmd.mockImplementation(async (cmd: string) => {
      if (cmd === CMD.ISSUE_CREATE) {
        throw new CommandError({
          code: ISSUE_ERROR.ISSUE_ALREADY_CONVERTED,
          message: "dup",
          retryable: false,
          details: { key: "iss-run" },
        });
      }
      if (cmd === CMD.ISSUE_POLICY_GET) return POLICY;
      if (cmd === CMD.ISSUE_GET) return { issue: RUNNING, links: [], history: [], mandate: null };
      if (cmd === CMD.ISSUE_LIST) return [ESCALATED, RUNNING];
      if (cmd === CMD.ISSUE_INBOX) return { items: [ESCALATED], count: 1 };
      if (cmd === CMD.ISSUE_SYNC_CONFLICTS) return [];
      return RUNNING;
    });
    useIssueDraftRequestStore
      .getState()
      .request(draftFromReminder({ id: "turn-withdraw-failed:t", title: "撤回失败" }));
    render(<IssuesPage />);
    await waitFor(() => expect(useIssuesStore.getState().policy).not.toBeNull());
    fireEvent.click(screen.getByRole("button", { name: /issues\.create\.submit|创建并派发/ }));
    const open = await screen.findByRole("button", {
      name: /issues\.create\.openExisting|打开那个任务/,
    });
    fireEvent.click(open);
    await waitFor(() => expect(useIssuesStore.getState().openId).toBe("iss-run"));
    expect(await screen.findByRole("dialog")).toBeTruthy();
    expect(screen.getAllByText("跑着的任务").length).toBeGreaterThan(0);
    expect(screen.queryByRole("button", { name: /issues\.create\.submit|创建并派发/ })).toBeNull();
  });

  // Q175-D6：行内负责人插槽接 issue_reassign；开关关着时负责人面板不出「同事」。
  it("reassigns a row to myself through issue_reassign", async () => {
    flag.colleagueEnabled = false;
    render(<IssuesPage />);
    const chips = screen.getAllByTestId("assignee-chip");
    expect(chips.length).toBeGreaterThan(0);
    const panel = openPanel(chips[chips.length - 1]!);
    expect(within(panel).queryByRole("radio", { name: KIND_NAME.colleague })).toBeNull();
    expect(panel.textContent).not.toMatch(/issues\.assigneePop\.group\.colleague|同事/);
    pickKind(panel, "self");
    confirmPanel(panel);
    await waitFor(() =>
      expect(invokeCmd.mock.calls.some(([cmd]) => cmd === CMD.ISSUE_REASSIGN)).toBe(true),
    );
    const call = invokeCmd.mock.calls.find(([cmd]) => cmd === CMD.ISSUE_REASSIGN)!;
    expect(call[1]).toMatchObject({ input: { kind: "self" } });
  });

  it("confirming the row panel without changing the assignee does not reassign", async () => {
    render(<IssuesPage />);
    const chips = screen.getAllByTestId("assignee-chip");
    const panel = openPanel(chips[chips.length - 1]!);
    expect(confirmButton(panel).disabled).toBe(false);
    confirmPanel(panel);
    await Promise.resolve();
    expect(invokeCmd.mock.calls.some(([cmd]) => cmd === CMD.ISSUE_REASSIGN)).toBe(false);
  });

  it("offers the colleague kind in the row assignee panel while the switch is on", () => {
    render(<IssuesPage />);
    const chips = screen.getAllByTestId("assignee-chip");
    const panel = openPanel(chips[chips.length - 1]!);
    expect(within(panel).getByRole("radio", { name: KIND_NAME.colleague })).toBeTruthy();
  });
});
