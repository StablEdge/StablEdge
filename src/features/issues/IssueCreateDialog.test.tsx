import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { CMD } from "../../platform/commands";

const invokeCmd = vi.hoisted(() => vi.fn());
vi.mock("../../platform/invoke", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../platform/invoke")>()),
  invokeCmd,
}));
const openPeerThread = vi.hoisted(() => vi.fn(async () => undefined));
vi.mock("../peer-inbox/peerMessages", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../peer-inbox/peerMessages")>()),
  openPeerThread,
}));
const openExternal = vi.hoisted(() => vi.fn(async () => undefined));
vi.mock("../../platform/shell", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../platform/shell")>()),
  openExternal,
}));

import { initI18n } from "../../i18n";
import { useChatStore } from "../../stores/chatStore";
import { dateInputValue, dueAtFromDateInput } from "./assignee/dueOptions";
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
const DRAFT: IssueDraft = {
  title: "准备客户拜访材料",
  description: "",
  source: "selection",
  links: [
    { kind: "thread", value: "t-src", deleted: false },
    { kind: "external", value: "https://example.com/doc", deleted: false },
  ],
};
/** 负责 / 验收 / 截止三个 chip 的 testid 与点开后浮层的无障碍名（负责人是 v13 的负责人面板）。 */
const CHIPS = [
  { testId: "assignee-chip", panelName: "负责人" },
  { testId: "reviewer-chip", panelName: "验收" },
  { testId: "due-chip", panelName: "截止" },
] as const;
/** 只有真正 disabled 时才允许出现的灰 / 禁用样式；带状态前缀（hover: / disabled:）的变体不算。 */
const GREY_UTILITIES = [
  "opacity-50",
  "opacity-60",
  "cursor-not-allowed",
  "text-fg-subtle",
  "text-fg-muted",
  "bg-surface-hover",
];

function createCall() {
  return invokeCmd.mock.calls.find(([cmd]) => cmd === CMD.ISSUE_CREATE);
}

/** 取类名里不受状态前缀约束的部分，避免把 `hover:bg-surface-hover` 误判成灰色。 */
function plainUtilities(className: string): string[] {
  return className.split(/\s+/).filter((token) => token.length > 0 && !token.includes(":"));
}

describe("IssueCreateDialog", () => {
  // 文案断言要真实中文，不用 key 兜底。
  beforeAll(async () => {
    await initI18n("zh-CN");
  });

  beforeEach(() => {
    invokeCmd.mockReset();
    invokeCmd.mockImplementation(async (cmd: string) => {
      if (cmd === CMD.ISSUE_POLICY_GET) return POLICY;
      if (cmd === CMD.ISSUE_CREATE) return issueRecord({ id: "iss-new" });
      return [];
    });
    useIssuesStore.setState({ ...useIssuesStore.getInitialState(), loaded: true }, true);
    useChatStore.setState({ threads: [{ id: "t-src", title: "来源对话" }] } as never);
  });

  it("submits the picked due date instead of null", async () => {
    const onCreated = vi.fn();
    render(<IssueCreateDialog onClose={vi.fn()} onCreated={onCreated} initial={DRAFT} />);
    await waitFor(() => expect(useIssuesStore.getState().policy).not.toBeNull());
    fireEvent.click(screen.getByTestId("due-chip"));
    fireEvent.change(screen.getByLabelText(/issues\.due\.pickDate|选择日期/), {
      target: { value: "2030-11-12" },
    });
    await waitFor(() => expect(screen.getByTestId("due-chip").textContent).toContain("18:00"));
    fireEvent.click(screen.getByRole("button", { name: /issues\.create\.submit|创建并派发/ }));
    await waitFor(() => expect(onCreated).toHaveBeenCalledWith("iss-new"));
    const input = (createCall()?.[1] as { input: { dueAt: number | null } }).input;
    expect(input.dueAt).toBe(dueAtFromDateInput("2030-11-12"));
    expect(dateInputValue(input.dueAt)).toBe("2030-11-12");
  });

  it("keeps the due date empty when none is picked", async () => {
    render(<IssueCreateDialog onClose={vi.fn()} onCreated={vi.fn()} initial={DRAFT} />);
    await waitFor(() => expect(useIssuesStore.getState().policy).not.toBeNull());
    fireEvent.click(screen.getByRole("button", { name: /issues\.create\.submit|创建并派发/ }));
    await waitFor(() => expect(createCall()).toBeTruthy());
    expect((createCall()?.[1] as { input: { dueAt: number | null } }).input.dueAt).toBeNull();
  });

  it("type is optional: empty by default, picked value is submitted", async () => {
    render(<IssueCreateDialog onClose={vi.fn()} onCreated={vi.fn()} initial={DRAFT} />);
    await waitFor(() => expect(useIssuesStore.getState().policy).not.toBeNull());
    const select = screen.getByTestId("issue-type-select") as HTMLSelectElement;
    expect(select.value).toBe("");
    expect(Array.from(select.options).map((o) => o.value)).toEqual([
      "",
      "office",
      "meeting",
      "research",
      "code",
      "finance",
    ]);
    fireEvent.change(select, { target: { value: "research" } });
    fireEvent.click(screen.getByRole("button", { name: /issues\.create\.submit|创建并派发/ }));
    await waitFor(() => expect(createCall()).toBeTruthy());
    expect((createCall()?.[1] as { input: { type: string | null } }).input.type).toBe("research");
  });

  it("submits a null type when none is picked", async () => {
    render(<IssueCreateDialog onClose={vi.fn()} onCreated={vi.fn()} initial={DRAFT} />);
    await waitFor(() => expect(useIssuesStore.getState().policy).not.toBeNull());
    fireEvent.click(screen.getByRole("button", { name: /issues\.create\.submit|创建并派发/ }));
    await waitFor(() => expect(createCall()).toBeTruthy());
    expect((createCall()?.[1] as { input: { type: string | null } }).input.type).toBeNull();
  });

  it("shows the prefilled links and opens them", async () => {
    render(<IssueCreateDialog onClose={vi.fn()} onCreated={vi.fn()} initial={DRAFT} />);
    const links = await screen.findByTestId("issue-create-links");
    expect(links.querySelectorAll('[data-testid="issue-link"]')).toHaveLength(2);
    fireEvent.click(screen.getByTestId("peer-thread-link"));
    expect(openPeerThread).toHaveBeenCalledWith("t-src");
    fireEvent.click(screen.getByRole("button", { name: "https://example.com/doc" }));
    expect(openExternal).toHaveBeenCalledWith("https://example.com/doc");
  });

  it("says the assignee can still be changed from the list after creating", () => {
    render(<IssueCreateDialog onClose={vi.fn()} onCreated={vi.fn()} initial={DRAFT} />);
    expect(
      screen.getByText(/任务描述会作为第一条消息发给执行会话。负责人建好后还能在列表里改/),
    ).toBeTruthy();
    expect(screen.getByText(/验收人和授权上限建好后不能改。$/)).toBeTruthy();
    expect(screen.queryByText(/负责人、验收人和授权上限建好后不能改/)).toBeNull();
  });

  it("explains the disabled submit button while the title is empty and hides it once typed", async () => {
    render(<IssueCreateDialog onClose={vi.fn()} onCreated={vi.fn()} />);
    const submit = screen.getByRole("button", { name: "创建并派发" });
    const hint = screen.getByTestId("issue-create-title-hint");
    expect(hint.textContent).toBe("先填标题");
    expect(submit).toBeDisabled();
    expect(submit.getAttribute("aria-describedby")).toBe(hint.id);

    fireEvent.change(screen.getByLabelText("标题"), { target: { value: "修一下登录" } });

    expect(screen.queryByTestId("issue-create-title-hint")).toBeNull();
    expect(submit.hasAttribute("aria-describedby")).toBe(false);
    await waitFor(() => expect(submit).toBeEnabled());
  });

  it("keeps the three chips clickable: no disabled style, and each opens its picker", async () => {
    render(<IssueCreateDialog onClose={vi.fn()} onCreated={vi.fn()} initial={DRAFT} />);
    await waitFor(() => expect(useIssuesStore.getState().policy).not.toBeNull());

    for (const { testId } of CHIPS) {
      const chip = screen.getByTestId(testId);
      expect(chip).toBeEnabled();
      expect(chip.getAttribute("aria-disabled")).toBeNull();
      const plain = plainUtilities(chip.className);
      for (const grey of GREY_UTILITIES) expect(plain).not.toContain(grey);
      // 与同行的「优先级 / 类型」下拉同一套底色、描边与字色。
      expect(plain).toContain("bg-surface-elevated");
      expect(plain).toContain("border-line");
      expect(plain).toContain("text-fg");
    }

    for (const { testId, panelName } of CHIPS) {
      fireEvent.click(screen.getByTestId(testId));
      const panel = screen.getByRole("dialog", { name: panelName });
      expect(panel).toBeTruthy();
      fireEvent.keyDown(panel, { key: "Escape" });
      await waitFor(() => expect(screen.queryByRole("dialog", { name: panelName })).toBeNull());
    }
  });
});
