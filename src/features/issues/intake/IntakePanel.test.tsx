import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { CMD } from "../../../platform/commands";

const invokeCmd = vi.hoisted(() => vi.fn());
vi.mock("../../../platform/invoke", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../platform/invoke")>()),
  invokeCmd,
}));
// 合并 41-4 后页面里还挂着同步冲突提示（IssueSyncConflictList），它会订阅宿主事件。
vi.mock("../../../platform/listen", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../platform/listen")>()),
  listenHostEvent: vi.fn(async () => () => undefined),
}));

import { assigneeChip, pickAndConfirm } from "../assignee/assigneePanelTestKit";
import { IssuesPage } from "../IssuesPage";
import { useChatStore } from "../../../stores/chatStore";
import { useIssuesStore } from "../issuesStore";
import { useIssuesLayoutStore } from "../board/layoutStore";
import { useIssuesPageRequestStore } from "../issuesPageRequestStore";
import { useIntakeStore } from "./intakeStore";
import { agentIntakeItem, intakeItem, intakeListing } from "./intakeTestFixtures";

const PENDING = intakeItem();
const BOT = intakeItem({
  id: "in-bot",
  actor: "deploy-bot",
  actorIsBot: true,
  title: "机器人来的",
  suggestion: "unknown",
  judgeState: "failed",
  evidence: [],
  rules: [],
  wouldAccept: false,
});
const FAILED_REPLY = intakeItem({
  id: "in-rej",
  title: "已拒绝的",
  state: "rejected",
  decidedBy: "self",
  decisionReason: "不在范围",
  replyState: "failed",
  replyAttempts: 5,
  replyEffectId: "fx-1",
});

function hostWith(items = [PENDING, BOT, FAILED_REPLY]) {
  invokeCmd.mockImplementation(async (cmd: string) => {
    if (cmd === CMD.ISSUE_INTAKE_LIST) return intakeListing(items, { lastPollError: "rate" });
    if (cmd === CMD.ISSUE_INTAKE_ACCEPT) return { ...PENDING, state: "accepted", issueId: "i-9" };
    if (cmd === CMD.ISSUE_INTAKE_REJECT) return { ...PENDING, state: "rejected" };
    if (cmd === CMD.ISSUE_INTAKE_REPLY_RETRY) return FAILED_REPLY;
    if (cmd === CMD.ISSUE_INTAKE_RECEIPTS) {
      return [{ id: "r1", effectId: "fx-1", at: 1, outcome: "failed", attempt: 5, detail: "403" }];
    }
    if (cmd === CMD.ISSUE_LIST) return [];
    if (cmd === CMD.ISSUE_INBOX) return { items: [], count: 0 };
    if (cmd === CMD.ISSUE_GET) return null;
    if (cmd === CMD.ISSUE_SYNC_CONFLICTS) return [];
    return null;
  });
}

async function openIntakeTab() {
  render(<IssuesPage />);
  fireEvent.click(
    screen.getByRole("tab", { name: /issues\.list\.view\.overview|总览 · 待我处理/ }),
  );
  await waitFor(() => expect(useIntakeStore.getState().listing).not.toBeNull());
}

describe("intake tab", () => {
  beforeEach(() => {
    useIssuesLayoutStore.setState({ layout: "list" });
    invokeCmd.mockReset();
    hostWith();
    useIssuesStore.setState({ ...useIssuesStore.getInitialState(), loaded: true }, true);
    useIntakeStore.setState(useIntakeStore.getInitialState(), true);
  });

  it("shows the offline notice, the poll error and the incoming items", async () => {
    await openIntakeTab();
    expect(screen.getByTestId("intake-group-bar")).toBeTruthy();
    // 说明从横幅挪到组名旁的 ⓘ：无障碍名称就是那句说明。
    expect(
      screen.getByRole("button", { name: /issues\.intake\.offlineHint|电脑关机期间/ }),
    ).toBeTruthy();
    expect(screen.getByText(/issues\.intake\.pollError|rate/)).toBeTruthy();
    expect(screen.getByText("登录页白屏")).toBeTruthy();
    expect(screen.getByText("机器人来的")).toBeTruthy();
  });

  it("shows sender, source, suggestion and evidence, then accepts within the tier cap", async () => {
    await openIntakeTab();
    fireEvent.click(screen.getByText("登录页白屏"));
    await screen.findByTestId("intake-detail");
    expect(screen.getByTestId("intake-list").textContent).toContain("octocat");
    const suggestion = screen.getByTestId("intake-suggestion").textContent ?? "";
    expect(suggestion).toContain("登录页白屏");
    expect(suggestion).toMatch(/issues\.intake\.wouldAccept|自动模式下会接收/);
    const tier = screen.getByRole("combobox", {
      name: /issues\.intake\.tier|授权档位/,
    }) as HTMLSelectElement;
    expect(Array.from(tier.options).map((option) => option.value)).toEqual([
      "read_only",
      "local_edit",
      "commit",
    ]);
    fireEvent.change(tier, { target: { value: "local_edit" } });
    fireEvent.click(screen.getByRole("button", { name: /issues\.intake\.accept$|^接受$/ }));
    await waitFor(() => expect(useIssuesStore.getState().openId).toBe("i-9"));
    const call = invokeCmd.mock.calls.find(([cmd]) => cmd === CMD.ISSUE_INTAKE_ACCEPT);
    expect(call?.[1]).toMatchObject({
      id: "in-1",
      input: { title: "修复登录页白屏", maxTier: "local_edit" },
    });
  });

  it("prefills the judged type next to the title and sends the changed type on accept", async () => {
    hostWith([intakeItem({ type: "code" })]);
    await openIntakeTab();
    fireEvent.click(screen.getByText("登录页白屏"));
    const row = await screen.findByTestId("intake-title-type");
    const select = row.querySelector('[data-testid="issue-type-select"]') as HTMLSelectElement;
    expect(select.value).toBe("code");
    fireEvent.change(select, { target: { value: "office" } });
    fireEvent.click(screen.getByRole("button", { name: /issues\.intake\.accept$|^接受$/ }));
    await waitFor(() =>
      expect(invokeCmd.mock.calls.some(([cmd]) => cmd === CMD.ISSUE_INTAKE_ACCEPT)).toBe(true),
    );
    const call = invokeCmd.mock.calls.find(([cmd]) => cmd === CMD.ISSUE_INTAKE_ACCEPT);
    expect(call?.[1]).toMatchObject({ input: { type: "office" } });
  });

  it("an unjudged item has no type and accepts with null", async () => {
    hostWith([intakeItem({ type: null })]);
    await openIntakeTab();
    fireEvent.click(screen.getByText("登录页白屏"));
    const row = await screen.findByTestId("intake-title-type");
    const select = row.querySelector('[data-testid="issue-type-select"]') as HTMLSelectElement;
    expect(select.value).toBe("");
    fireEvent.click(screen.getByRole("button", { name: /issues\.intake\.accept$|^接受$/ }));
    await waitFor(() =>
      expect(invokeCmd.mock.calls.some(([cmd]) => cmd === CMD.ISSUE_INTAKE_ACCEPT)).toBe(true),
    );
    const call = invokeCmd.mock.calls.find(([cmd]) => cmd === CMD.ISSUE_INTAKE_ACCEPT);
    expect(call?.[1]).toMatchObject({ input: { type: null } });
  });

  it("rejects with the typed reason", async () => {
    await openIntakeTab();
    fireEvent.click(screen.getByText("登录页白屏"));
    await screen.findByTestId("intake-detail");
    const reason = document.querySelector("textarea") as HTMLTextAreaElement;
    fireEvent.change(reason, { target: { value: "不在范围" } });
    fireEvent.click(screen.getByRole("button", { name: /issues\.intake\.reject|拒绝并回复/ }));
    await waitFor(() =>
      expect(invokeCmd.mock.calls.some(([cmd]) => cmd === CMD.ISSUE_INTAKE_REJECT)).toBe(true),
    );
    const call = invokeCmd.mock.calls.find(([cmd]) => cmd === CMD.ISSUE_INTAKE_REJECT);
    expect(call?.[1]).toMatchObject({ id: "in-1", reason: "不在范围" });
  });

  it("marks bots and shows no suggestion when assessment failed", async () => {
    await openIntakeTab();
    fireEvent.click(screen.getByText("机器人来的"));
    const detail = await screen.findByTestId("intake-detail");
    expect(detail.textContent).toMatch(/issues\.intake\.bot|机器人/);
    expect(detail.textContent).toMatch(/issues\.intake\.judge\.failed|研判失败/);
  });

  it("labels Feishu Project work items with their own source", async () => {
    const workItem = intakeItem({
      id: "in-fp",
      source: "feishu_project",
      title: "飞书项目里的工作项",
      link: "https://project.feishu.cn/space/story/detail/42",
      externalThreadId: "feishu_project:proj/story#42",
      capTier: "local_edit",
    });
    hostWith([workItem]);
    await openIntakeTab();
    fireEvent.click(screen.getByText("飞书项目里的工作项"));
    const detail = await screen.findByTestId("intake-detail");
    expect(detail.textContent).toMatch(/issues\.intake\.source\.feishu_project|飞书项目/);
    expect(screen.getByTestId("intake-list").textContent).toMatch(
      /issues\.intake\.source\.feishu_project|飞书项目/,
    );
  });

  it("labels agent todos with the agent source and the origin chat", async () => {
    useChatStore.setState({
      threads: [
        { id: "t-origin", title: "登录重构对话" },
        { id: "t-peer", title: "测试对话" },
      ],
    } as never);
    hostWith([agentIntakeItem()]);
    await openIntakeTab();
    const list = screen.getByTestId("intake-list").textContent ?? "";
    expect(list).toMatch(/issues\.list\.source\.agent|Agent/);
    expect(list).toContain("登录重构对话");
    fireEvent.click(screen.getByText("补登录页单测"));
    await screen.findByTestId("intake-detail");
    const origin = screen.getByTestId("intake-origin");
    expect(origin.textContent).toContain("登录重构对话");
    expect(screen.queryByTestId("intake-suggestion")).toBeNull();
  });

  it("prefills the agent's suggested assignee and accepts with the user's change", async () => {
    hostWith([agentIntakeItem()]);
    await openIntakeTab();
    fireEvent.click(screen.getByText("补登录页单测"));
    const picker = await screen.findByTestId("intake-assignee");
    const chip = assigneeChip(picker);
    expect(chip).toBeTruthy();
    pickAndConfirm("self", chip);
    fireEvent.click(screen.getByRole("button", { name: /issues\.intake\.accept$|^接受$/ }));
    await waitFor(() => expect(useIssuesStore.getState().openId).toBe("i-9"));
    const call = invokeCmd.mock.calls.find(([cmd]) => cmd === CMD.ISSUE_INTAKE_ACCEPT);
    expect(call?.[1]).toMatchObject({
      id: "agt-1",
      input: { assignee: "self", assigneeThreadId: null, reviewerKind: "human" },
    });
  });

  it("accepts an agent todo with the suggestion unchanged", async () => {
    hostWith([agentIntakeItem()]);
    await openIntakeTab();
    fireEvent.click(screen.getByText("补登录页单测"));
    await screen.findByTestId("intake-assignee");
    fireEvent.click(screen.getByRole("button", { name: /issues\.intake\.accept$|^接受$/ }));
    await waitFor(() =>
      expect(invokeCmd.mock.calls.some(([cmd]) => cmd === CMD.ISSUE_INTAKE_ACCEPT)).toBe(true),
    );
    const call = invokeCmd.mock.calls.find(([cmd]) => cmd === CMD.ISSUE_INTAKE_ACCEPT);
    expect(call?.[1]).toMatchObject({
      input: { assignee: "existingThread", assigneeThreadId: "t-peer" },
    });
  });

  it("hands an external item to my agent with the tier capped at local edits", async () => {
    await openIntakeTab();
    fireEvent.click(screen.getByText("登录页白屏"));
    const picker = await screen.findByTestId("intake-assignee");
    expect(screen.queryByTestId("intake-handoff-cap")).toBeNull();
    const tierBefore = screen.getByRole("combobox", {
      name: /issues\.intake\.tier|授权档位/,
    }) as HTMLSelectElement;
    expect(Array.from(tierBefore.options).map((option) => option.value)).toContain("commit");
    pickAndConfirm("newThread", assigneeChip(picker));
    expect(await screen.findByTestId("intake-handoff-cap")).toBeTruthy();
    const tier = screen.getByRole("combobox", {
      name: /issues\.intake\.tier|授权档位/,
    }) as HTMLSelectElement;
    expect(Array.from(tier.options).map((option) => option.value)).toEqual([
      "read_only",
      "local_edit",
    ]);
    fireEvent.click(screen.getByRole("button", { name: /issues\.intake\.accept$|^接受$/ }));
    await waitFor(() => expect(useIssuesStore.getState().openId).toBe("i-9"));
    const call = invokeCmd.mock.calls.find(([cmd]) => cmd === CMD.ISSUE_INTAKE_ACCEPT);
    expect(call?.[1]).toMatchObject({
      id: "in-1",
      input: { assignee: "newThread", maxTier: "local_edit", reviewerKind: "human" },
    });
  });

  it("offers allow-exec only when handing off to an agent and sends it when checked (Q315)", async () => {
    await openIntakeTab();
    fireEvent.click(screen.getByText("登录页白屏"));
    const picker = await screen.findByTestId("intake-assignee");
    expect(screen.queryByTestId("intake-allow-exec")).toBeNull();
    pickAndConfirm("newThread", assigneeChip(picker));
    const box = (await screen.findByTestId("intake-allow-exec")) as HTMLInputElement;
    expect(box.checked).toBe(false);
    fireEvent.click(box);
    fireEvent.click(screen.getByRole("button", { name: /issues\.intake\.accept$|^接受$/ }));
    await waitFor(() => expect(useIssuesStore.getState().openId).toBe("i-9"));
    const call = invokeCmd.mock.calls.find(([cmd]) => cmd === CMD.ISSUE_INTAKE_ACCEPT);
    expect(call?.[1]).toMatchObject({ input: { assignee: "newThread", allowExec: true } });
  });

  it("does not send allow-exec by default", async () => {
    await openIntakeTab();
    fireEvent.click(screen.getByText("登录页白屏"));
    const picker = await screen.findByTestId("intake-assignee");
    pickAndConfirm("newThread", assigneeChip(picker));
    await screen.findByTestId("intake-allow-exec");
    fireEvent.click(screen.getByRole("button", { name: /issues\.intake\.accept$|^接受$/ }));
    await waitFor(() => expect(useIssuesStore.getState().openId).toBe("i-9"));
    const call = invokeCmd.mock.calls.find(([cmd]) => cmd === CMD.ISSUE_INTAKE_ACCEPT);
    expect((call?.[1] as { input: Record<string, unknown> }).input).not.toHaveProperty("allowExec");
  });

  it("keeps items the host does not allow to hand off without an assignee picker", async () => {
    hostWith([intakeItem({ source: "team", handoffAllowed: false })]);
    await openIntakeTab();
    fireEvent.click(screen.getByText("登录页白屏"));
    await screen.findByTestId("intake-detail");
    expect(screen.queryByTestId("intake-assignee")).toBeNull();
  });

  it("puts incoming first in the overview and opens it from a quick-panel request", async () => {
    useIssuesPageRequestStore.getState().open({ tab: "overview", intakeId: "in-1" });
    render(<IssuesPage />);
    await waitFor(() => expect(useIntakeStore.getState().listing).not.toBeNull());
    const groups = Array.from(document.querySelectorAll("[data-group]"));
    expect(groups[0]?.getAttribute("data-group")).toBe("intake");
    expect(await screen.findByRole("dialog")).toBeTruthy();
    expect(screen.getByTestId("intake-detail")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /issues\.detail\.close|关闭/ }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(useIntakeStore.getState().selectedId).toBeNull();
  });

  it("shows receipts of a failed reply and retries it", async () => {
    await openIntakeTab();
    fireEvent.click(screen.getByText("已拒绝的"));
    expect(await screen.findByTestId("intake-receipts")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /issues\.intake\.retryReply|重试回复/ }));
    await waitFor(() =>
      expect(invokeCmd.mock.calls.some(([cmd]) => cmd === CMD.ISSUE_INTAKE_REPLY_RETRY)).toBe(true),
    );
  });
});
