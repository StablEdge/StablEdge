/**
 * 新建任务弹窗的三种负责人（F13②④，Q175-D6）：self 不派、agent 照旧、colleague 先建成 self 再派。
 * 同事开关在源码里是 false，这里用可变替身分别测开 / 关。
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";

const invokeCmd = vi.hoisted(() => vi.fn());
vi.mock("../../platform/invoke", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../platform/invoke")>()),
  invokeCmd,
}));
const flag = vi.hoisted(() => ({ enabled: true }));
vi.mock("./assignee/constants", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./assignee/constants")>();
  return {
    ...actual,
    get COLLEAGUE_ASSIGN_ENABLED() {
      return flag.enabled;
    },
  };
});
const loadColleagueRoster = vi.hoisted(() => vi.fn());
vi.mock("../../components/Chat/colleagueDirectory", () => ({ loadColleagueRoster }));

import { installAccountScopeToken, resetAccountScopeForTest } from "../../platform/accountScope";
import { CMD } from "../../platform/commands";
import { CommandError } from "../../platform/invoke";
import { initI18n } from "../../i18n";
import { useChatStore } from "../../stores/chatStore";
import * as kit from "./assignee/assigneePanelTestKit";
import { IssueCreateDialog } from "./IssueCreateDialog";
import type { IssueDraft } from "./issueDraft";
import { issueRecord } from "./issueTestFixtures";
import { useIssuesStore } from "./issuesStore";

const POLICY = {
  dispatchTiers: ["read_only", "local_edit", "commit"],
  defaultTier: "commit",
  defaultReviewer: "human",
  policyVersion: "v",
  titleMaxChars: 120,
  descriptionMaxChars: 8000,
  acceptanceMaxChars: 4000,
  priorityMax: 3,
};
const COLLEAGUE = {
  user_uuid: "u-wang",
  company_user_uuid: "cu-wang",
  username: "wangwu",
  real_name: "王五",
};
const TOKEN = {
  authTenantId: "t",
  principalKey: "p",
  storageTenantKey: "st",
  storageUserKey: "su",
  generation: 1,
};
const NOTE = /同事收到后自己决定怎么做。如果他交给他的 Agent，这个 Agent 最多只能改本机代码/;
const SUBMIT = { name: /创建并派发/ };

function callsOf(cmd: string) {
  return invokeCmd.mock.calls.filter(([name]) => name === cmd);
}

function createInput() {
  return (callsOf(CMD.ISSUE_CREATE)[0]?.[1] as { input: Record<string, unknown> }).input;
}

async function renderDialog(initial: IssueDraft | null = null) {
  const onCreated = vi.fn();
  render(<IssueCreateDialog onClose={vi.fn()} onCreated={onCreated} initial={initial} />);
  await waitFor(() => expect(useIssuesStore.getState().policy).not.toBeNull());
  fireEvent.change(screen.getByLabelText("标题"), { target: { value: "写周报" } });
  return onCreated;
}

/** 负责人面板里选「同事」→ 等同事目录拉到这位 → 确定。 */
const pickColleague = (name: RegExp) => kit.chooseOption(kit.openPanel(), "colleague", name);

describe("IssueCreateDialog：三种负责人", () => {
  beforeAll(async () => {
    await initI18n("zh-CN");
  });

  beforeEach(() => {
    flag.enabled = true;
    resetAccountScopeForTest();
    installAccountScopeToken(TOKEN);
    loadColleagueRoster.mockReset();
    loadColleagueRoster.mockResolvedValue([COLLEAGUE]);
    invokeCmd.mockReset();
    invokeCmd.mockImplementation(async (cmd: string) => {
      if (cmd === CMD.ISSUE_POLICY_GET) return POLICY;
      if (cmd === CMD.ISSUE_CREATE) return issueRecord({ id: "iss-new", assigneeKind: "self" });
      if (cmd === CMD.ISSUE_REASSIGN) return issueRecord({ id: "iss-new" });
      return [];
    });
    useIssuesStore.setState({ ...useIssuesStore.getInitialState(), loaded: true }, true);
    useChatStore.setState({ threads: [{ id: "t-a", title: "文档助手" }] } as never);
  });

  it("self：按自己建，不调派任务", async () => {
    const onCreated = await renderDialog();
    kit.pickAndConfirm("self");
    expect(screen.queryByText("授权上限")).toBeNull();
    fireEvent.click(screen.getByRole("button", SUBMIT));
    await waitFor(() => expect(onCreated).toHaveBeenCalledWith("iss-new"));
    expect(createInput().assigneeKind).toBe("self");
    expect(callsOf(CMD.ISSUE_REASSIGN)).toHaveLength(0);
  });

  it("agent：照旧带授权上限与合并开关，不调派任务", async () => {
    const onCreated = await renderDialog();
    expect(screen.getByText("授权上限")).toBeTruthy();
    expect(screen.getByText("验收通过后允许合并")).toBeTruthy();
    expect(screen.queryByText(NOTE)).toBeNull();
    fireEvent.click(screen.getByRole("button", SUBMIT));
    await waitFor(() => expect(onCreated).toHaveBeenCalledWith("iss-new"));
    expect(createInput()).toMatchObject({ assigneeKind: "agent", maxTier: "commit" });
    expect(callsOf(CMD.ISSUE_REASSIGN)).toHaveLength(0);
  });

  it("colleague：隐藏授权上限与合并开关，出灰字；先建成 self，再派给同事（截止带偏移）", async () => {
    const onCreated = await renderDialog();
    await pickColleague(/王五/);
    expect(screen.queryByText("授权上限")).toBeNull();
    expect(screen.queryByText("验收通过后允许合并")).toBeNull();
    const note = screen.getByTestId("issue-create-colleague-note");
    expect(note.textContent).toMatch(NOTE);
    expect(note.className).toContain("text-fg-subtle");
    expect(screen.queryByTestId("reviewer-chip")).toBeNull();
    fireEvent.click(screen.getByRole("button", SUBMIT));
    await waitFor(() => expect(onCreated).toHaveBeenCalledWith("iss-new"));
    expect(createInput()).toMatchObject({
      assigneeKind: "self",
      assigneeThreadId: null,
      reviewerKind: "human",
      maxTier: null,
      mergeOnAccept: false,
    });
    const order = invokeCmd.mock.calls.map(([cmd]) => cmd);
    expect(order.indexOf(CMD.ISSUE_CREATE)).toBeLessThan(order.indexOf(CMD.ISSUE_REASSIGN));
    expect(callsOf(CMD.ISSUE_REASSIGN)[0][1]).toEqual({
      id: "iss-new",
      input: {
        kind: "colleague",
        colleagueUserUuid: "u-wang",
        colleagueDisplay: "王五",
        dueWire: null,
        note: null,
      },
      scopeToken: TOKEN,
    });
  });

  // 派出遇到同事分享错误码 5628 的两个用例见 IssueCreateDialog.colleague.share.test.tsx。

  it("colleague 派出失败（5626 等）：统一提示「请点重试」，不露技术原因；点重试只再派、不重建", async () => {
    let failOnce = true;
    invokeCmd.mockImplementation(async (cmd: string) => {
      if (cmd === CMD.ISSUE_POLICY_GET) return POLICY;
      if (cmd === CMD.ISSUE_CREATE) return issueRecord({ id: "iss-new", assigneeKind: "self" });
      if (cmd === CMD.ISSUE_REASSIGN && failOnce) {
        failOnce = false;
        throw new CommandError({
          code: "SHARE_CONTENT_INVALID",
          message: "request_id req_legacy invalid",
          retryable: false,
        });
      }
      if (cmd === CMD.ISSUE_REASSIGN) return issueRecord({ id: "iss-new" });
      return [];
    });
    const onCreated = await renderDialog();
    await pickColleague(/王五/);
    fireEvent.click(screen.getByRole("button", SUBMIT));
    const alert = await screen.findByTestId("issue-create-dispatch-failed");
    expect(alert.textContent).toMatch(/^没能派给同事，任务仍在你名下，请点重试/);
    expect(alert.textContent).not.toMatch(/派发编号|req_legacy|SHARE_|请重新选择同事/);
    fireEvent.click(screen.getByRole("button", { name: "重试" }));
    await waitFor(() => expect(onCreated).toHaveBeenCalledWith("iss-new"));
    expect(callsOf(CMD.ISSUE_CREATE)).toHaveLength(1);
    expect(callsOf(CMD.ISSUE_REASSIGN)).toHaveLength(2);
    expect(callsOf(CMD.ISSUE_REASSIGN)[1][1]).toMatchObject({
      id: "iss-new",
      input: { kind: "colleague", colleagueUserUuid: "u-wang" },
    });
  });

  it("可重试的失败不出「转给其他同事」", async () => {
    invokeCmd.mockImplementation(async (cmd: string) => {
      if (cmd === CMD.ISSUE_POLICY_GET) return POLICY;
      if (cmd === CMD.ISSUE_CREATE) return issueRecord({ id: "iss-new", assigneeKind: "self" });
      if (cmd === CMD.ISSUE_REASSIGN) {
        throw new CommandError({ code: "SHARE_CLIENT_UNAVAILABLE", message: "x", retryable: true });
      }
      return [];
    });
    await renderDialog();
    await pickColleague(/王五/);
    fireEvent.click(screen.getByRole("button", SUBMIT));
    await screen.findByTestId("issue-create-dispatch-failed");
    expect(screen.getByRole("button", { name: "重试" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "转给其他同事" })).toBeNull();
  });

  it("colleague：只外发 https 的 url 链接，超过 20 条拦下提示，不建任务", async () => {
    const urls = Array.from({ length: 21 }, (_, i) => ({
      kind: "url",
      value: `https://example.com/${i}`,
      deleted: false,
    }));
    const draft = {
      title: "",
      description: "",
      source: "selection",
      links: [{ kind: "thread", value: "t-a", deleted: false }, ...urls],
    } as unknown as IssueDraft;
    await renderDialog(draft);
    await pickColleague(/王五/);
    const error = screen.getByTestId("issue-create-link-error");
    expect(error.textContent).toBe("派给同事最多带 20 条链接，请先删掉一些再派");
    expect(screen.getByRole("button", SUBMIT)).toBeDisabled();
    expect(callsOf(CMD.ISSUE_CREATE)).toHaveLength(0);
  });

  it("开关关闭：负责人面板没有「同事」，也不出灰字、不拉同事目录", async () => {
    flag.enabled = false;
    await renderDialog();
    const root = kit.openPanel();
    expect(within(root).queryByRole("radio", { name: kit.KIND_NAME.colleague })).toBeNull();
    expect(root.textContent).not.toMatch(/同事|王五/);
    expect(loadColleagueRoster).not.toHaveBeenCalled();
    expect(screen.queryByTestId("issue-create-colleague-note")).toBeNull();
    expect(screen.queryByTestId("issue-create-link-error")).toBeNull();
  });
});
