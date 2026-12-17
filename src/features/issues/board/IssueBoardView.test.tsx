/**
 * 待办看板（uiux-1105）的页面级核对：第一次进来先选显示方式、选了按账号记住；
 * 五列与「要我处理」小节；点卡片打开详情且 ↑↓ 按看板顺序；拖动 / Alt+←/→ 只放行安全的移动；
 * 快捷面板投递的打开 / 新建请求在还没选显示方式时照常工作。
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { IssueRecord } from "../../../generated/commands";
import { CMD } from "../../../platform/commands";
import { PERSIST_KEY } from "../../../platform/storage";
import { scopedPersistStorage } from "../../../platform/scopedStorage";

const invokeCmd = vi.hoisted(() => vi.fn());
vi.mock("../../../platform/invoke", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../platform/invoke")>()),
  invokeCmd,
}));
vi.mock("../../../platform/listen", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../platform/listen")>()),
  listenHostEvent: vi.fn(async () => () => undefined),
}));
const loadColleagueRoster = vi.hoisted(() => vi.fn(async () => [] as unknown[]));
vi.mock("../../../components/Chat/colleagueDirectory", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../components/Chat/colleagueDirectory")>()),
  loadColleagueRoster,
}));

import * as kit from "../assignee/assigneePanelTestKit";
import { intakeItem, intakeListing } from "../intake/intakeTestFixtures";
import { IssuesPage } from "../IssuesPage";
import { useIssuesPageRequestStore } from "../issuesPageRequestStore";
import { issueRecord } from "../issueTestFixtures";
import { useIssuesStore } from "../issuesStore";
import { useChatStore } from "../../../stores/chatStore";
import { useIssuesLayoutStore } from "./layoutStore";

const NOW = Date.now();
const MINE = issueRecord({
  id: "mine",
  title: "订会议室",
  status: "idle",
  activity: "idle",
  assigneeKind: "self",
  assigneeThreadId: null,
});
const RUNNING = issueRecord({ id: "run", title: "跑回归" });
/** Agent 负责、还没开始的任务：拖到进行中弹选人框（本人任务自 Q322 起直接「开始做」）。 */
const PICK = issueRecord({
  id: "pick",
  title: "写周报",
  status: "idle",
  activity: "idle",
  assigneeThreadId: null,
});
const ASKED = issueRecord({
  id: "ask",
  title: "选发布分支",
  status: "awaiting_answer",
  question: "发 release 还是 main？",
});
const FINISHED = issueRecord({
  id: "fin",
  title: "整理周报",
  status: "ended",
  phase: "ended",
  activity: "idle",
  outcome: "completed",
  endedAt: NOW,
});

let db: IssueRecord[] = [];

function upsert(record: IssueRecord): IssueRecord {
  db = db.map((issue) => (issue.id === record.id ? record : issue));
  return record;
}

function column(key: string): HTMLElement {
  return screen.getByTestId(`board-column-${key}`);
}

function card(id: string): HTMLElement {
  const element = document.querySelector<HTMLElement>(`[data-issue-id='${id}']`);
  if (!element) throw new Error(`card ${id} not rendered`);
  return element;
}

function columnSection(key: string): HTMLElement {
  return document.querySelector<HTMLElement>(`[data-board-col='${key}']`)!;
}

/** 按住卡片、拖过起拖距离、移到目标列上。 */
function dragOver(id: string, to: string) {
  fireEvent.pointerDown(card(id), { button: 0, clientX: 10, clientY: 10 });
  fireEvent.pointerMove(window, { clientX: 40, clientY: 40 });
  fireEvent.pointerMove(columnSection(to), { clientX: 60, clientY: 60 });
}

function calls(cmd: string) {
  return invokeCmd.mock.calls.filter(([name]) => name === cmd);
}

describe("待办看板", () => {
  beforeEach(() => {
    db = [MINE, PICK, RUNNING, ASKED, FINISHED];
    scopedPersistStorage.removeItem(PERSIST_KEY.ISSUES_LAYOUT_V1);
    useIssuesLayoutStore.setState({ layout: "board" });
    useIssuesPageRequestStore.setState({ request: null, seq: 0 });
    invokeCmd.mockReset();
    invokeCmd.mockImplementation(async (cmd: string, args?: { id?: string; input?: unknown }) => {
      const found = db.find((issue) => issue.id === args?.id) ?? MINE;
      switch (cmd) {
        case CMD.ISSUE_LIST:
          return db;
        case CMD.ISSUE_INBOX:
          return { items: [], count: 0 };
        case CMD.ISSUE_INTAKE_LIST:
          return intakeListing([intakeItem({ id: "in-1", title: "登录页白屏" })]);
        case CMD.ISSUE_SYNC_CONFLICTS:
          return [];
        case CMD.ISSUE_GET:
          return { issue: found, links: [], history: [], mandate: null };
        case CMD.ISSUE_CLOSE:
          return upsert({ ...found, status: "ended", phase: "ended", endedAt: NOW });
        case CMD.ISSUE_RESUME:
          return upsert({ ...found, status: "idle", phase: "open", endedAt: null });
        case CMD.ISSUE_REASSIGN:
          return upsert({ ...found, assigneeKind: "self", assigneeThreadId: null });
        case CMD.ISSUE_SELF_START:
          return upsert({ ...found, status: "running", selfStartedAt: NOW });
        case CMD.ISSUE_SELF_STOP:
          return upsert({ ...found, status: "idle", selfStartedAt: null });
        case CMD.ISSUE_CREATE: {
          const created = issueRecord({
            id: "new",
            title: (args?.input as { title: string }).title,
            status: "idle",
            assigneeKind: "self",
            assigneeThreadId: null,
          });
          db = [...db, created];
          return created;
        }
        default:
          return null;
      }
    });
    useIssuesStore.setState(
      { ...useIssuesStore.getInitialState(), issues: db, loaded: true },
      true,
    );
  });

  it("asks once for a layout, shows no list until then, and remembers the choice", async () => {
    useIssuesLayoutStore.setState({ layout: null });
    render(<IssuesPage />);
    expect(screen.getByTestId("issues-layout-chooser")).toBeTruthy();
    expect(screen.queryByText("订会议室")).toBeNull();
    expect(screen.getByTestId("issues-page-header")).toBeTruthy();
    fireEvent.click(document.querySelector("[data-choose='board']")!);
    expect(screen.queryByTestId("issues-layout-chooser")).toBeNull();
    expect(screen.getByTestId("issue-board")).toBeTruthy();
    const saved = await scopedPersistStorage.getItem(PERSIST_KEY.ISSUES_LAYOUT_V1);
    expect(JSON.parse(saved ?? "{}")).toMatchObject({ state: { layout: "board" } });
    // 页头切换：切到列表，同样记住。
    fireEvent.click(document.querySelector("[data-layout='list']")!);
    expect(screen.queryByTestId("issue-board")).toBeNull();
    expect(screen.getByText("订会议室")).toBeTruthy();
    expect(useIssuesLayoutStore.getState().layout).toBe("list");
  });

  it("lays out five columns with needs-me sections and the done column", async () => {
    render(<IssuesPage />);
    await waitFor(() => expect(within(column("intake")).getByText("登录页白屏")).toBeTruthy());
    expect(within(column("todo")).getByText("订会议室")).toBeTruthy();
    expect(within(column("doing")).getByText("跑回归")).toBeTruthy();
    expect(within(column("needs")).getByText("选发布分支")).toBeTruthy();
    expect(column("needs").querySelector("[data-board-section='answer']")).toBeTruthy();
    expect(within(column("done")).getByText("整理周报")).toBeTruthy();
  });

  it("opens the detail modal from a card and steps in board order", async () => {
    render(<IssuesPage />);
    fireEvent.click(card("mine"));
    expect(await screen.findByRole("dialog")).toBeTruthy();
    await waitFor(() => expect(useIssuesStore.getState().openId).toBe("mine"));
    fireEvent.keyDown(document, { key: "ArrowDown" });
    // 未开始列里「订会议室」下面是「写周报」，再往下才到进行中的「跑回归」。
    await waitFor(() => expect(useIssuesStore.getState().openId).toBe("pick"));
    fireEvent.keyDown(document, { key: "ArrowDown" });
    await waitFor(() => expect(useIssuesStore.getState().openId).toBe("run"));
  });

  it("refuses drops into needs-me and keeps the stop slot closed", () => {
    render(<IssuesPage />);
    dragOver("mine", "needs");
    expect(columnSection("needs").getAttribute("data-drop")).toBe("no");
    expect(columnSection("done").getAttribute("data-drop")).toBe("ok");
    fireEvent.pointerUp(window);
    expect(calls(CMD.ISSUE_CLOSE)).toHaveLength(0);

    // 进行中 → 未开始（停下）：宿主还没有合适的命令，不可放、不调 stop。
    dragOver("run", "todo");
    expect(columnSection("todo").getAttribute("data-drop")).toBe("no");
    expect(screen.getByRole("status").textContent).toMatch(/stopUnavailable|还不能拖回未开始/);
    fireEvent.pointerUp(window);
    fireEvent.keyDown(card("run"), { key: "ArrowLeft", altKey: true });
    expect(calls(CMD.ISSUE_STOP)).toHaveLength(0);
    expect(calls(CMD.ISSUE_REASSIGN)).toHaveLength(0);
    // 要我处理的卡片拿不起来。
    expect(card("ask").getAttribute("data-draggable")).toBeNull();
  });

  it("dropping an agent's todo card on doing opens the assignee picker on the card, no host command", async () => {
    render(<IssuesPage />);
    dragOver("pick", "doing");
    expect(columnSection("doing").getAttribute("data-drop")).toBe("ok");
    // 「松手：派给 Agent 开始」（drop.release 套 drop.start）。
    expect(screen.getByRole("status").textContent).toMatch(/drop\.release|派给 Agent 开始/);
    fireEvent.pointerUp(window);
    const picker = await waitFor(() => {
      const found = card("pick").querySelector("[data-board-assign='pick']");
      if (!found) throw new Error("picker not open");
      return found;
    });
    expect(picker).toBeTruthy();
    expect(within(await kit.findPanel()).getAllByRole("radio")).not.toHaveLength(0);
    // 只打开派单：不调任何改状态的宿主命令，卡片也不乐观移动，详情不打开。
    for (const cmd of [
      CMD.ISSUE_REASSIGN,
      CMD.ISSUE_CLOSE,
      CMD.ISSUE_STOP,
      CMD.ISSUE_RESUME,
      CMD.ISSUE_SELF_START,
    ]) {
      expect(calls(cmd)).toHaveLength(0);
    }
    expect(within(column("todo")).getByText("写周报")).toBeTruthy();
    expect(useIssuesStore.getState().openId).toBeNull();
  });

  it("the picker scrolls its card into view and checks 「new thread」 by default", async () => {
    const scrolled: Array<[Element, unknown]> = [];
    const original = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = function (this: Element, arg?: unknown) {
      scrolled.push([this, arg]);
    };
    try {
      render(<IssuesPage />);
      dragOver("pick", "doing");
      fireEvent.pointerUp(window);
      const panel = await kit.findPanel();
      expect(scrolled.some(([el]) => el === card("pick"))).toBe(true);
      expect(scrolled.find(([el]) => el === card("pick"))![1]).toMatchObject({ block: "nearest" });
      const checked = kit.checkedKind(panel);
      expect(checked.textContent).toMatch(/kind\.newThread|新对话/);
      // 在选中的类别上直接回车 = 派给新对话。
      fireEvent.keyDown(checked, { key: "Enter" });
      await waitFor(() => expect(calls(CMD.ISSUE_REASSIGN)).toHaveLength(1));
      expect(calls(CMD.ISSUE_REASSIGN)[0]![1]).toMatchObject({
        id: "pick",
        input: { kind: "agent", assigneeThreadId: null },
      });
      expect(screen.queryByText(/notice\.startCancelled|没选负责人/)).toBeNull();
    } finally {
      Element.prototype.scrollIntoView = original;
    }
  });

  it("the picker's 「OK」 dispatches to a new Agent thread", async () => {
    render(<IssuesPage />);
    fireEvent.keyDown(card("pick"), { key: "ArrowRight", altKey: true });
    kit.confirmPanel(await kit.findPanel());
    await waitFor(() => expect(calls(CMD.ISSUE_REASSIGN)).toHaveLength(1));
    expect(calls(CMD.ISSUE_REASSIGN)[0]![1]).toMatchObject({
      id: "pick",
      input: { kind: "agent", assigneeThreadId: null },
    });
  });

  it.each([
    ["Esc", (panel: HTMLElement) => fireEvent.keyDown(kit.checkedKind(panel), { key: "Escape" })],
    ["the cancel button", (panel: HTMLElement) => kit.cancelPanel(panel)],
    ["a click outside", () => fireEvent.pointerDown(document.body)],
  ])("closing the picker with %s without a pick says the task stays in todo", async (_, close) => {
    render(<IssuesPage />);
    fireEvent.keyDown(card("pick"), { key: "ArrowRight", altKey: true });
    close(await kit.findPanel());
    await waitFor(() => expect(card("pick").querySelector("[data-board-assign]")).toBeNull());
    expect((await screen.findByRole("status")).textContent).toMatch(
      /notice\.startCancelled|没选负责人，任务仍在未开始/,
    );
    expect(calls(CMD.ISSUE_REASSIGN)).toHaveLength(0);
    expect(within(column("todo")).getByText("写周报")).toBeTruthy();
  });

  it("cancelling the picker with Esc does nothing", async () => {
    render(<IssuesPage />);
    fireEvent.keyDown(card("pick"), { key: "ArrowRight", altKey: true });
    fireEvent.keyDown(kit.checkedKind(await kit.findPanel()), { key: "Escape" });
    await waitFor(() => expect(card("pick").querySelector("[data-board-assign]")).toBeNull());
    expect(calls(CMD.ISSUE_REASSIGN)).toHaveLength(0);
    expect(within(column("todo")).getByText("写周报")).toBeTruthy();
  });

  it("picking an agent reassigns, and the card moves once the record says so", async () => {
    render(<IssuesPage />);
    fireEvent.keyDown(card("pick"), { key: "ArrowRight", altKey: true });
    const panel = await kit.findPanel();
    const fallback = invokeCmd.getMockImplementation()!;
    invokeCmd.mockImplementation(async (cmd: string, args?: { id?: string }) =>
      cmd === CMD.ISSUE_REASSIGN
        ? // 宿主派给 Agent 后的记录：与 RUNNING 同形（默认即 Agent 负责、在跑）。
          upsert(issueRecord({ id: "pick", title: "写周报" }))
        : fallback(cmd, args),
    );
    kit.confirmPanel(panel);
    await waitFor(() => expect(calls(CMD.ISSUE_REASSIGN)).toHaveLength(1));
    expect(calls(CMD.ISSUE_REASSIGN)[0]![1]).toMatchObject({
      id: "pick",
      input: { kind: "agent" },
    });
    await waitFor(() => expect(within(column("doing")).getByText("写周报")).toBeTruthy());
    expect(card("pick").querySelector("[data-board-assign]")).toBeNull();
    expect(calls(CMD.ISSUE_SELF_START)).toHaveLength(0);
  });

  // Q322 乙：本人任务拖到进行中直接「开始做」，不弹选人框、不改派；拖回未开始就是「停下」。
  it("dragging my own todo card to doing self-starts it, and dragging it back stops it", async () => {
    render(<IssuesPage />);
    dragOver("mine", "doing");
    expect(columnSection("doing").getAttribute("data-drop")).toBe("ok");
    fireEvent.pointerUp(window);
    await waitFor(() => expect(calls(CMD.ISSUE_SELF_START)).toHaveLength(1));
    expect(calls(CMD.ISSUE_SELF_START)[0]![1]).toMatchObject({ id: "mine" });
    expect(card("mine").querySelector("[data-board-assign]")).toBeNull();
    expect(calls(CMD.ISSUE_REASSIGN)).toHaveLength(0);
    await waitFor(() => expect(within(column("doing")).getByText("订会议室")).toBeTruthy());

    fireEvent.keyDown(card("mine"), { key: "ArrowLeft", altKey: true });
    await waitFor(() => expect(calls(CMD.ISSUE_SELF_STOP)).toHaveLength(1));
    expect(calls(CMD.ISSUE_SELF_STOP)[0]![1]).toMatchObject({ id: "mine" });
    expect(calls(CMD.ISSUE_STOP)).toHaveLength(0);
    await waitFor(() => expect(within(column("todo")).getByText("订会议室")).toBeTruthy());
  });

  it("picking myself on an agent's todo card reassigns to me first, then self-starts", async () => {
    render(<IssuesPage />);
    fireEvent.keyDown(card("pick"), { key: "ArrowRight", altKey: true });
    kit.chooseKind(await kit.findPanel(), "self");
    await waitFor(() => expect(calls(CMD.ISSUE_SELF_START)).toHaveLength(1));
    const names = invokeCmd.mock.calls.map(([name]) => name);
    expect(names.indexOf(CMD.ISSUE_REASSIGN)).toBeLessThan(names.indexOf(CMD.ISSUE_SELF_START));
    expect(calls(CMD.ISSUE_REASSIGN)[0]![1]).toMatchObject({ id: "pick", input: { kind: "self" } });
    await waitFor(() => expect(within(column("doing")).getByText("写周报")).toBeTruthy());
  });

  it.each([
    ["reassign", CMD.ISSUE_REASSIGN, 0],
    ["self start", CMD.ISSUE_SELF_START, 1],
  ])("picking myself shows an alert when %s fails", async (_, failing, selfStarts) => {
    const fallback = invokeCmd.getMockImplementation()!;
    invokeCmd.mockImplementation(async (cmd: string, args?: { id?: string }) => {
      if (cmd === failing) throw new Error("host down");
      return fallback(cmd, args);
    });
    render(<IssuesPage />);
    fireEvent.keyDown(card("pick"), { key: "ArrowRight", altKey: true });
    kit.chooseKind(await kit.findPanel(), "self");
    expect((await screen.findByRole("alert")).getAttribute("title")).toBe("host down");
    expect(calls(CMD.ISSUE_SELF_START)).toHaveLength(selfStarts);
  });

  it("picking the same agent thread again reassigns and the card moves to doing", async () => {
    const idleAgent = issueRecord({
      id: "agent-idle",
      title: "整理文档",
      status: "idle",
      activity: "idle",
      assigneeThreadId: "t-doc",
    });
    db = [...db, idleAgent];
    useIssuesStore.setState({ issues: db });
    useChatStore.setState({
      threads: [{ id: "t-doc", title: "文档助手", updatedAt: NOW }],
    } as never);
    render(<IssuesPage />);
    fireEvent.keyDown(card("agent-idle"), { key: "ArrowRight", altKey: true });
    const panel = await kit.findPanel();
    kit.pickKind(panel, "existingThread");
    // 当前负责的那条对话打开即选中。
    const option = within(panel).getByRole("option", { name: /文档助手/ });
    expect(option.getAttribute("aria-selected")).toBe("true");
    const fallback = invokeCmd.getMockImplementation()!;
    invokeCmd.mockImplementation(async (cmd: string, args?: { id?: string }) =>
      cmd === CMD.ISSUE_REASSIGN
        ? // 宿主 to_agent：进展写成 Queued、重新投递，状态为排队。
          upsert({ ...idleAgent, status: "queued", activity: "queued" })
        : fallback(cmd, args),
    );
    fireEvent.click(option);
    kit.confirmPanel(panel);
    await waitFor(() => expect(calls(CMD.ISSUE_REASSIGN)).toHaveLength(1));
    expect(calls(CMD.ISSUE_REASSIGN)[0]![1]).toMatchObject({
      id: "agent-idle",
      input: { kind: "agent", assigneeThreadId: "t-doc" },
    });
    await waitFor(() => expect(within(column("doing")).getByText("整理文档")).toBeTruthy());
    expect(screen.queryByRole("status")).toBeNull();
  });

  /** 我派给 Bob 的未开始任务；`status` 是派任务的 UB / 本机状态。 */
  function sentToBob(status: string): IssueRecord {
    const sent = {
      ...issueRecord({
        id: "sent",
        title: "审合同",
        status: "idle",
        activity: "idle",
        assigneeThreadId: null,
      }),
      assigneeKind: "colleague",
      colleague: {
        shareUuid: "s-1",
        requestId: "r-1",
        role: "assigner",
        assigneeUserUuid: "u-2",
        assigneeDisplay: "Bob",
        status,
        statusAt: 1,
        reason: null,
        reasonCode: null,
        suggestUserUuid: null,
        submittedSummary: null,
      },
    } as unknown as IssueRecord;
    db = [...db, sent];
    useIssuesStore.setState({ issues: db });
    return sent;
  }

  async function pickBob(id: string) {
    loadColleagueRoster.mockResolvedValueOnce([
      { user_uuid: "u-2", company_user_uuid: "c-u-2", username: "bob", real_name: "Bob" },
    ]);
    render(<IssuesPage />);
    fireEvent.keyDown(card(id), { key: "ArrowRight", altKey: true });
    await kit.chooseOption(await kit.findPanel(), "colleague", /Bob/);
  }

  it("picking the same colleague while the task is in flight does not reassign and explains why", async () => {
    sentToBob("pending");
    await pickBob("sent");
    expect((await screen.findByRole("status")).textContent).toMatch(
      /notice\.alreadyColleague|已经派给这位同事/,
    );
    expect(calls(CMD.ISSUE_REASSIGN)).toHaveLength(0);
    expect(within(column("todo")).getByText("审合同")).toBeTruthy();
  });

  it("picking the same colleague after the task is gone re-dispatches through reassign", async () => {
    sentToBob("gone");
    await pickBob("sent");
    await waitFor(() => expect(calls(CMD.ISSUE_REASSIGN)).toHaveLength(1));
    expect(calls(CMD.ISSUE_REASSIGN)[0]![1]).toMatchObject({
      id: "sent",
      input: { kind: "colleague", colleagueUserUuid: "u-2" },
    });
    expect(screen.queryByText(/notice\.alreadyColleague|已经派给这位同事/)).toBeNull();
  });

  it("picking a colleague on an agent's todo card dispatches through reassign", async () => {
    // 本人任务自 Q322 起拖到进行中直接「开始做」，不再在看板上弹选人框；重派同事在详情 / 列表里做。
    await pickBob("pick");
    await waitFor(() => expect(calls(CMD.ISSUE_REASSIGN)).toHaveLength(1));
    expect(calls(CMD.ISSUE_REASSIGN)[0]![1]).toMatchObject({
      id: "pick",
      input: { kind: "colleague", colleagueUserUuid: "u-2" },
    });
    expect(screen.queryByText(/notice\.already/)).toBeNull();
  });

  it("completes my own task by dragging it to done", async () => {
    render(<IssuesPage />);
    dragOver("mine", "done");
    fireEvent.pointerUp(window);
    await waitFor(() => expect(calls(CMD.ISSUE_CLOSE)).toHaveLength(1));
    expect(calls(CMD.ISSUE_CLOSE)[0]![1]).toMatchObject({ id: "mine", outcome: "completed" });
    expect(useIssuesStore.getState().openId).toBeNull();
  });

  it("reopens a finished task with Alt+Left, skipping the needs-me column", async () => {
    render(<IssuesPage />);
    fireEvent.keyDown(card("fin"), { key: "ArrowLeft", altKey: true });
    await waitFor(() => expect(calls(CMD.ISSUE_RESUME)).toHaveLength(1));
    expect(calls(CMD.ISSUE_RESUME)[0]![1]).toMatchObject({ id: "fin" });
    await waitFor(() => expect(within(column("todo")).getByText("整理周报")).toBeTruthy());
  });

  it("explains a refused keyboard move without calling any command", async () => {
    render(<IssuesPage />);
    fireEvent.keyDown(card("run"), { key: "ArrowLeft", altKey: true });
    expect((await screen.findByRole("status")).textContent).toMatch(
      /stopUnavailable|还不能拖回未开始/,
    );
    expect(calls(CMD.ISSUE_STOP)).toHaveLength(0);
    expect(calls(CMD.ISSUE_REASSIGN)).toHaveLength(0);
  });

  it("surfaces a failed move as an alert", async () => {
    invokeCmd.mockImplementation(async (cmd: string) => {
      if (cmd === CMD.ISSUE_CLOSE) throw new Error("host down");
      if (cmd === CMD.ISSUE_LIST) return db;
      if (cmd === CMD.ISSUE_SYNC_CONFLICTS) return [];
      return null;
    });
    render(<IssuesPage />);
    dragOver("mine", "done");
    fireEvent.pointerUp(window);
    expect(await screen.findByRole("alert")).toBeTruthy();
  });

  it("quick-adds a self-owned task in the todo column", async () => {
    render(<IssuesPage />);
    fireEvent.click(within(column("todo")).getByRole("button", { name: /add\.open|新建任务/ }));
    const input = within(column("todo")).getByRole("textbox");
    fireEvent.change(input, { target: { value: "买咖啡" } });
    fireEvent.submit(input.closest("form")!);
    await waitFor(() => expect(calls(CMD.ISSUE_CREATE)).toHaveLength(1));
    expect(calls(CMD.ISSUE_CREATE)[0]![1]).toMatchObject({
      input: { title: "买咖啡", assigneeKind: "self", assigneeThreadId: null },
    });
  });

  it("handles open / create requests from the title bar before a layout is chosen", async () => {
    useIssuesLayoutStore.setState({ layout: null });
    render(<IssuesPage />);
    act(() => useIssuesPageRequestStore.getState().open({ issueId: "run" }));
    expect(await screen.findByRole("dialog")).toBeTruthy();
    await waitFor(() => expect(useIssuesStore.getState().openId).toBe("run"));
    act(() => useIssuesPageRequestStore.getState().open({ create: true }));
    expect(
      await screen.findByRole("button", { name: /issues\.create\.submit|创建并派发/ }),
    ).toBeTruthy();
    expect(screen.getByTestId("issues-layout-chooser")).toBeTruthy();
  });
});
