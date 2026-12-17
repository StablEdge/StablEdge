import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { CMD } from "../../../platform/commands";

const invokeCommand = vi.hoisted(() => vi.fn());
vi.mock("../../../platform/invoke", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../platform/invoke")>()),
  invokeCommand,
}));
vi.mock("../../../platform/accountScope", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../platform/accountScope")>()),
  requireAccountScopeToken: () => "scope-1",
}));

import type { IssueWritebackView, WritebackState } from "../../../platform/issueWritebackCommands";
import { issueRecord } from "../issueTestFixtures";
import { WritebackAttentionTag } from "./WritebackAttentionTag";
import { WritebackStatus } from "./WritebackStatus";
import { useWritebackStore } from "./writebackStore";

const ISSUE = issueRecord({ intakeId: "intake-1", source: "github", phase: "ended" });
const DRAFT_BODY = "已完成：修好了登录";
const EDITED_BODY = "改过的回写：登录已修好，见 PR";

function view(state: WritebackState | null, overrides: Partial<IssueWritebackView> = {}) {
  return {
    issueId: ISSUE.id,
    source: "github",
    sourceLink: "https://github.com/acme/app/issues/7",
    target: "acme/app#7",
    supported: true,
    identity: "octocat",
    effectId: state === null ? null : "eff-1",
    state,
    body: state === null ? null : DRAFT_BODY,
    attempts: state === "failed" ? 3 : 0,
    lastError: state === "failed" ? "502 Bad Gateway" : null,
    updatedAt: 1,
    maxChars: 2000,
    receipts: [],
    ...overrides,
  } satisfies IssueWritebackView;
}

/** 按命令回不同结果：读取回 `current`，写命令回 `afterWrite`。 */
function serve(current: IssueWritebackView, afterWrite: IssueWritebackView = current) {
  invokeCommand.mockImplementation(async (cmd: string) => {
    if (cmd === CMD.ISSUE_WRITEBACK_GET) return current;
    if (cmd === CMD.ISSUE_WRITEBACK_ATTENTION) return [];
    return afterWrite;
  });
}

function calls(cmd: string) {
  return invokeCommand.mock.calls.filter(([name]) => name === cmd);
}

describe("WritebackStatus（Q175-D4 回写确认）", () => {
  beforeEach(() => {
    invokeCommand.mockReset();
    useWritebackStore.setState(useWritebackStore.getInitialState(), true);
  });

  it("不是从待接入来的任务不读也不画", async () => {
    serve(view(null));
    const { container } = render(<WritebackStatus issue={issueRecord()} />);
    await Promise.resolve();
    expect(container.innerHTML).toBe("");
    expect(calls(CMD.ISSUE_WRITEBACK_GET)).toHaveLength(0);
  });

  it("草稿自动弹出确认框，发送的是改过的正文", async () => {
    serve(view("draft"), view("pending"));
    render(<WritebackStatus issue={ISSUE} />);
    const body = await screen.findByTestId("writeback-dialog-body");
    expect((body as HTMLTextAreaElement).value).toBe(DRAFT_BODY);
    expect(screen.getByTestId("writeback-dialog-target").textContent).toContain("acme/app#7");
    fireEvent.change(body, { target: { value: EDITED_BODY } });
    fireEvent.click(screen.getByTestId("writeback-dialog-send"));
    await waitFor(() => expect(calls(CMD.ISSUE_WRITEBACK_SEND)).toHaveLength(1));
    expect(calls(CMD.ISSUE_WRITEBACK_SEND)[0][1]).toEqual({
      effectId: "eff-1",
      body: EDITED_BODY,
      scopeToken: "scope-1",
    });
    await waitFor(() => expect(screen.queryByTestId("writeback-dialog-body")).toBeNull());
  });

  it("同一条草稿只自动弹一次；关掉后点「确认回写」再打开", async () => {
    serve(view("draft"));
    const { unmount } = render(<WritebackStatus issue={ISSUE} />);
    await screen.findByTestId("writeback-dialog-body");
    act(() => useWritebackStore.getState().closeDialog());
    unmount();
    render(<WritebackStatus issue={ISSUE} />);
    await screen.findByTestId("writeback-confirm");
    expect(screen.queryByTestId("writeback-dialog-body")).toBeNull();
    fireEvent.click(screen.getByTestId("writeback-confirm"));
    expect(await screen.findByTestId("writeback-dialog-body")).toBeTruthy();
  });

  it("正文清空或超过上限时不能发送", async () => {
    serve(view("draft", { maxChars: 5 }));
    render(<WritebackStatus issue={ISSUE} />);
    const body = await screen.findByTestId("writeback-dialog-body");
    const send = screen.getByTestId("writeback-dialog-send") as HTMLButtonElement;
    expect(send.disabled).toBe(true);
    fireEvent.change(body, { target: { value: "   " } });
    expect(send.disabled).toBe(true);
    fireEvent.change(body, { target: { value: "好了" } });
    expect(send.disabled).toBe(false);
  });

  it("点「不回写」调 skip", async () => {
    serve(view("draft"), view("skipped"));
    render(<WritebackStatus issue={ISSUE} />);
    fireEvent.click(await screen.findByTestId("writeback-dialog-skip"));
    await waitFor(() => expect(calls(CMD.ISSUE_WRITEBACK_SKIP)).toHaveLength(1));
    expect(calls(CMD.ISSUE_WRITEBACK_SKIP)[0][1]).toEqual({
      effectId: "eff-1",
      scopeToken: "scope-1",
    });
  });

  it("发送失败时显示原因并可以重试", async () => {
    serve(view("failed"), view("pending"));
    render(<WritebackStatus issue={ISSUE} />);
    expect(await screen.findByText("502 Bad Gateway")).toBeTruthy();
    expect(screen.queryByTestId("writeback-dialog-body")).toBeNull();
    fireEvent.click(screen.getByTestId("writeback-retry"));
    await waitFor(() => expect(calls(CMD.ISSUE_WRITEBACK_RETRY)).toHaveLength(1));
    expect(calls(CMD.ISSUE_WRITEBACK_RETRY)[0][1]).toEqual({
      effectId: "eff-1",
      scopeToken: "scope-1",
    });
    await waitFor(() => expect(screen.queryByTestId("writeback-retry")).toBeNull());
  });

  it("还没有回写时「回复来源」建草稿并打开确认框", async () => {
    serve(view("sent"), view("draft", { effectId: "eff-2" }));
    render(<WritebackStatus issue={ISSUE} />);
    fireEvent.click(await screen.findByTestId("writeback-open"));
    await waitFor(() => expect(calls(CMD.ISSUE_WRITEBACK_OPEN)).toHaveLength(1));
    expect(calls(CMD.ISSUE_WRITEBACK_OPEN)[0][1]).toEqual({
      issueId: ISSUE.id,
      scopeToken: "scope-1",
    });
    expect(await screen.findByTestId("writeback-dialog-body")).toBeTruthy();
  });

  it("来源不支持回写时不给操作", async () => {
    serve(view(null, { supported: false, source: "team", target: null }));
    render(<WritebackStatus issue={ISSUE} />);
    await screen.findByTestId("writeback-status");
    expect(screen.queryByTestId("writeback-open")).toBeNull();
  });
});

describe("WritebackAttentionTag", () => {
  beforeEach(() => {
    useWritebackStore.setState(useWritebackStore.getInitialState(), true);
  });

  it("只在回写发送失败时显示", () => {
    useWritebackStore.setState({ attention: { "iss-1": "failed", "iss-2": "draft" } });
    const failed = render(<WritebackAttentionTag issueId="iss-1" />);
    expect(failed.container.textContent).not.toBe("");
    failed.unmount();
    const draft = render(<WritebackAttentionTag issueId="iss-2" />);
    expect(draft.container.textContent).toBe("");
  });
});
