/**
 * 任务详情「运行命令」下拉里白名单那一块：派发人不在名单时选期限后加入（期限怎么换成到期时刻、
 * 自定义日期没填不能加入）；到期的重新加入；已在名单的显示还剩多久、可以移出；加入或移出成功后
 * 这一行重查一次；写失败把原因显示在菜单里。其余用例在 ExecCapRow.test.tsx。
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { DispatchAllowlistView, IssueExecCapState } from "../../../generated/commands";
import { CMD } from "../../../platform/commands";

const invokeCmd = vi.hoisted(() => vi.fn());
vi.mock("../../../platform/invoke", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../platform/invoke")>()),
  invokeCmd,
}));
vi.mock("../../../platform/accountScope", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../platform/accountScope")>()),
  requireAccountScopeToken: () => "scope-1",
  currentAccountScopeGeneration: () => 1,
  isCurrentAccountScopeGeneration: () => true,
}));
// 挂载时会订阅宿主事件；这个文件不测订阅，给一个什么都不做的替身。
vi.mock("../../../platform/listen", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../platform/listen")>()),
  listenHostEvent: vi.fn(async () => () => undefined),
}));

import { initI18n } from "../../../i18n";
import { CommandError } from "../../../platform/invoke";
import { expiresAfterDays } from "../allowlist/allowlistLogic";
import { useDispatchAllowlistStore } from "../allowlist/allowlistStore";
import { customExpiresAt } from "../allowlist/allowlistTerm";
import { allowlistEntry, allowlistView } from "../allowlist/allowlistTestFixtures";
import { ALLOWLIST_ERROR_CODE } from "../allowlist/constants";
import { ALLOWLIST_TEST_ID } from "../allowlist/uiConstants";
import { receivedIssue } from "../colleague/receivedTestFixtures";
import { EXEC_CAP_LOCAL_EDIT, EXEC_CHOICE, EXEC_DEFAULT_REASON } from "./execCapConstants";
import { IssueExecCapRow } from "./ExecCapRow";
import { EXEC_CAP_ROW_TEST_ID } from "./execCapRowConstants";
import { EXEC_CAP_TEST_ISSUE as ISSUE, execCapState as capState } from "./execCapTestFixtures";

/** 2026-11-16 10:00（本机时区）。 */
const NOW = new Date(2026, 10, 16, 10, 0, 0).getTime();
const WEEK = 7;
const MONTH = 30;
const CUSTOM_DATE = "2026-12-31";
/** 派发人：`receivedIssue` 里记的对方。 */
const ALICE = "alice";
const FROM_ALICE = receivedIssue("accepted", null, { id: ISSUE, assigneeKind: "agent" });

const alice = (expiresAt: number | null, expired = false) =>
  allowlistEntry({ userUuid: ALICE, name: "Alice", expiresAt, expired });
const ALLOWLISTED = capState({
  cap: EXEC_CAP_LOCAL_EDIT,
  effective: EXEC_CHOICE.allow,
  defaultValue: EXEC_CHOICE.allow,
  defaultReason: EXEC_DEFAULT_REASON.allowlisted,
});
const LAPSED = capState({ defaultReason: EXEC_DEFAULT_REASON.allowlistLapsed });

type Answer = IssueExecCapState | DispatchAllowlistView | Error;

/** 按命令名回结果；值是 Error 时让这次调用失败。白名单没另给时是空名单。 */
function answer(byCmd: Record<string, Answer>) {
  const all: Record<string, Answer> = {
    [CMD.DISPATCH_ALLOWLIST_LIST]: allowlistView([]),
    ...byCmd,
  };
  invokeCmd.mockImplementation(async (cmd: string) => {
    const result = all[cmd];
    if (result instanceof Error) throw result;
    return result;
  });
}

const callsOf = (cmd: string) => invokeCmd.mock.calls.filter(([name]) => name === cmd);
const note = () => screen.getByTestId(EXEC_CAP_ROW_TEST_ID.note).textContent;

async function openMenu() {
  fireEvent.click(await screen.findByTestId(EXEC_CAP_ROW_TEST_ID.chip));
  return screen.findByTestId(EXEC_CAP_ROW_TEST_ID.menu);
}

const addButton = (panel: HTMLElement) =>
  within(panel).getByTestId<HTMLButtonElement>(EXEC_CAP_ROW_TEST_ID.allowlistAdd);

beforeAll(async () => {
  await initI18n("zh-CN");
});

beforeEach(() => {
  invokeCmd.mockReset();
  useDispatchAllowlistStore.setState(useDispatchAllowlistStore.getInitialState(), true);
});

describe("加入白名单", () => {
  it("默认不限期：点「加入白名单」带空期限，成功后这一行重查一次", async () => {
    answer({
      [CMD.ISSUE_EXEC_CAP_GET]: capState(),
      [CMD.DISPATCH_ALLOWLIST_SET]: allowlistView([alice(null)]),
    });
    render(<IssueExecCapRow issue={FROM_ALICE} now={NOW} />);
    const panel = await openMenu();
    expect(panel.textContent).toContain("把Alice加入白名单");
    expect(within(panel).getByRole("radio", { name: "不限期" })).toBeChecked();
    expect(callsOf(CMD.ISSUE_EXEC_CAP_GET)).toHaveLength(1);
    fireEvent.click(addButton(panel));
    await waitFor(() =>
      expect(invokeCmd).toHaveBeenCalledWith(CMD.DISPATCH_ALLOWLIST_SET, {
        userUuid: ALICE,
        expiresAt: null,
        scopeToken: "scope-1",
      }),
    );
    await waitFor(() => expect(callsOf(CMD.ISSUE_EXEC_CAP_GET)).toHaveLength(2));
  });

  it("选 30 天：到期时刻取第 30 天的 23:59:59", async () => {
    answer({
      [CMD.ISSUE_EXEC_CAP_GET]: capState(),
      [CMD.DISPATCH_ALLOWLIST_SET]: allowlistView([alice(expiresAfterDays(MONTH, NOW))]),
    });
    render(<IssueExecCapRow issue={FROM_ALICE} now={NOW} />);
    const panel = await openMenu();
    fireEvent.click(within(panel).getByRole("radio", { name: "30 天" }));
    fireEvent.click(addButton(panel));
    await waitFor(() =>
      expect(invokeCmd).toHaveBeenCalledWith(CMD.DISPATCH_ALLOWLIST_SET, {
        userUuid: ALICE,
        expiresAt: expiresAfterDays(MONTH, NOW),
        scopeToken: "scope-1",
      }),
    );
  });

  it("自定义日期：没填日期不能加入，填了按那一天的 23:59:59", async () => {
    answer({
      [CMD.ISSUE_EXEC_CAP_GET]: capState(),
      [CMD.DISPATCH_ALLOWLIST_SET]: allowlistView([alice(customExpiresAt(CUSTOM_DATE, NOW))]),
    });
    render(<IssueExecCapRow issue={FROM_ALICE} now={NOW} />);
    const panel = await openMenu();
    expect(within(panel).queryByTestId(ALLOWLIST_TEST_ID.termDate)).toBeNull();
    fireEvent.click(within(panel).getByRole("radio", { name: "自定义日期" }));
    expect(addButton(panel).disabled).toBe(true);
    expect(panel.textContent).toContain("须晚于今天");
    fireEvent.change(within(panel).getByTestId(ALLOWLIST_TEST_ID.termDate), {
      target: { value: CUSTOM_DATE },
    });
    expect(addButton(panel).disabled).toBe(false);
    fireEvent.click(addButton(panel));
    await waitFor(() =>
      expect(invokeCmd).toHaveBeenCalledWith(CMD.DISPATCH_ALLOWLIST_SET, {
        userUuid: ALICE,
        expiresAt: customExpiresAt(CUSTOM_DATE, NOW),
        scopeToken: "scope-1",
      }),
    );
  });

  it("上级关系未确认时也能加入白名单", async () => {
    answer({
      [CMD.ISSUE_EXEC_CAP_GET]: capState({ defaultReason: EXEC_DEFAULT_REASON.relationUnknown }),
    });
    render(<IssueExecCapRow issue={FROM_ALICE} now={NOW} />);
    expect(addButton(await openMenu()).textContent).toBe("加入白名单");
  });

  it("连不上后端：原因显示在菜单里，这一行不重查", async () => {
    answer({
      [CMD.ISSUE_EXEC_CAP_GET]: capState(),
      [CMD.DISPATCH_ALLOWLIST_SET]: new CommandError({
        code: ALLOWLIST_ERROR_CODE.ubUnavailable,
        message: "x",
        retryable: true,
      }),
    });
    render(<IssueExecCapRow issue={FROM_ALICE} now={NOW} />);
    const panel = await openMenu();
    fireEvent.click(addButton(panel));
    expect(await within(panel).findByTestId(EXEC_CAP_ROW_TEST_ID.allowlistError)).toHaveTextContent(
      "连不上服务器，这次修改没有保存，联网后再试",
    );
    expect(callsOf(CMD.ISSUE_EXEC_CAP_GET)).toHaveLength(1);
  });

  it("名单已满：提示里带名额上限", async () => {
    answer({
      [CMD.ISSUE_EXEC_CAP_GET]: capState(),
      [CMD.DISPATCH_ALLOWLIST_SET]: new CommandError({
        code: ALLOWLIST_ERROR_CODE.full,
        message: "x",
        retryable: false,
      }),
    });
    render(<IssueExecCapRow issue={FROM_ALICE} now={NOW} />);
    const panel = await openMenu();
    await waitFor(() => expect(callsOf(CMD.DISPATCH_ALLOWLIST_LIST)).toHaveLength(1));
    fireEvent.click(addButton(panel));
    expect(await within(panel).findByTestId(EXEC_CAP_ROW_TEST_ID.allowlistError)).toHaveTextContent(
      "名单已满",
    );
  });
});

describe("白名单到期", () => {
  it("小字写明已改回不允许，「重新加入白名单」打开菜单；菜单开着时这个入口收起", async () => {
    answer({
      [CMD.ISSUE_EXEC_CAP_GET]: LAPSED,
      [CMD.DISPATCH_ALLOWLIST_LIST]: allowlistView([alice(NOW - 1, true)]),
    });
    render(<IssueExecCapRow issue={FROM_ALICE} now={NOW} />);
    await screen.findByTestId(EXEC_CAP_ROW_TEST_ID.chip);
    expect(note()).toBe("白名单已到期，已改回不允许");
    fireEvent.click(screen.getByTestId(EXEC_CAP_ROW_TEST_ID.followUp));
    const panel = await screen.findByTestId(EXEC_CAP_ROW_TEST_ID.menu);
    expect(panel.textContent).toContain("Alice的白名单期限已到");
    expect(panel.textContent).toContain("重新把Alice加入白名单");
    expect(addButton(panel).textContent).toBe("重新加入白名单");
    expect(screen.queryByTestId(EXEC_CAP_ROW_TEST_ID.followUp)).toBeNull();
  });

  it("重新加入：选 7 天后调加入命令（加入兼续期）", async () => {
    answer({
      [CMD.ISSUE_EXEC_CAP_GET]: LAPSED,
      [CMD.DISPATCH_ALLOWLIST_LIST]: allowlistView([alice(NOW - 1, true)]),
      [CMD.DISPATCH_ALLOWLIST_SET]: allowlistView([alice(expiresAfterDays(WEEK, NOW))]),
    });
    render(<IssueExecCapRow issue={FROM_ALICE} now={NOW} />);
    const panel = await openMenu();
    fireEvent.click(within(panel).getByRole("radio", { name: "7 天" }));
    fireEvent.click(addButton(panel));
    await waitFor(() =>
      expect(invokeCmd).toHaveBeenCalledWith(CMD.DISPATCH_ALLOWLIST_SET, {
        userUuid: ALICE,
        expiresAt: expiresAfterDays(WEEK, NOW),
        scopeToken: "scope-1",
      }),
    );
  });
});

describe("已在白名单", () => {
  it("不用打开菜单就读名单：小字带上还剩多久", async () => {
    answer({
      [CMD.ISSUE_EXEC_CAP_GET]: ALLOWLISTED,
      [CMD.DISPATCH_ALLOWLIST_LIST]: allowlistView([alice(expiresAfterDays(WEEK, NOW))]),
    });
    render(<IssueExecCapRow issue={FROM_ALICE} now={NOW} />);
    await waitFor(() => expect(note()).toBe("默认值 · 白名单，剩 7 天"));
  });

  it("不限期的只写白名单", async () => {
    answer({
      [CMD.ISSUE_EXEC_CAP_GET]: ALLOWLISTED,
      [CMD.DISPATCH_ALLOWLIST_LIST]: allowlistView([alice(null)]),
    });
    render(<IssueExecCapRow issue={FROM_ALICE} now={NOW} />);
    await waitFor(() => expect(callsOf(CMD.DISPATCH_ALLOWLIST_LIST)).toHaveLength(1));
    expect(note()).toBe("默认值 · 白名单");
  });

  it("菜单里显示期限，「移出白名单」调移出命令，成功后这一行重查一次", async () => {
    answer({
      [CMD.ISSUE_EXEC_CAP_GET]: ALLOWLISTED,
      [CMD.DISPATCH_ALLOWLIST_LIST]: allowlistView([alice(expiresAfterDays(WEEK, NOW))]),
      [CMD.DISPATCH_ALLOWLIST_REMOVE]: allowlistView([]),
    });
    render(<IssueExecCapRow issue={FROM_ALICE} now={NOW} />);
    const panel = await openMenu();
    expect(panel.textContent).toContain("Alice在白名单中");
    expect(await within(panel).findByText("剩 7 天")).toBeTruthy();
    expect(within(panel).queryByTestId(EXEC_CAP_ROW_TEST_ID.allowlistAdd)).toBeNull();
    const before = callsOf(CMD.ISSUE_EXEC_CAP_GET).length;
    fireEvent.click(within(panel).getByTestId(EXEC_CAP_ROW_TEST_ID.allowlistRemove));
    await waitFor(() =>
      expect(invokeCmd).toHaveBeenCalledWith(CMD.DISPATCH_ALLOWLIST_REMOVE, {
        userUuid: ALICE,
        scopeToken: "scope-1",
      }),
    );
    await waitFor(() => expect(callsOf(CMD.ISSUE_EXEC_CAP_GET)).toHaveLength(before + 1));
  });
});
