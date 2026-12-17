/**
 * 任务详情「运行命令」下拉行：不适用时不渲染；按钮和小字显示生效值及其来源；选中即生效、没有确认框，
 * 各调哪个宿主命令；选回默认值是清掉手动值；宿主说不能改时两项禁用；失败时菜单留着并显示原因；
 * 「重新确认」重查一次；「管理默认规则」去设置的安全页。白名单那一块在 ExecCapRow.allowlist.test.tsx。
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
const emitUiEvent = vi.hoisted(() => vi.fn());
vi.mock("../../../platform/emit", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../platform/emit")>()),
  emitUiEvent,
}));

import { initI18n } from "../../../i18n";
import { EVENT } from "../../../platform/events";
import { useDispatchAllowlistStore } from "../allowlist/allowlistStore";
import { allowlistView } from "../allowlist/allowlistTestFixtures";
import { receivedIssue } from "../colleague/receivedTestFixtures";
import { issueRecord } from "../issueTestFixtures";
import {
  EXEC_CAP_NO_EXEC,
  EXEC_CAP_TEST_ID,
  EXEC_CHOICE,
  EXEC_DEFAULT_REASON,
} from "./execCapConstants";
import { IssueExecCapRow } from "./ExecCapRow";
import { EXEC_CAP_ROW_TEST_ID, EXEC_CAP_RULES_TAB } from "./execCapRowConstants";
import {
  EXEC_CAP_ALLOWED as ALLOWED,
  EXEC_CAP_TEST_ISSUE as ISSUE,
  execCapState as capState,
} from "./execCapTestFixtures";

const WRITE_ARGS = { issueId: ISSUE, scopeToken: "scope-1" };
/** 界面上不许出现的承诺（Q315）。 */
const FORBIDDEN_PROMISE = "数据不会外发";
/** 同事 Alice 派给我、已交给 Agent 的任务。 */
const FROM_ALICE = receivedIssue("accepted", null, { id: ISSUE, assigneeKind: "agent" });

const WRITE_CMDS: readonly string[] = [
  CMD.ISSUE_EXEC_CAP_RELEASE,
  CMD.ISSUE_EXEC_CAP_REVOKE,
  CMD.ISSUE_EXEC_CAP_CLEAR,
];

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
const chip = () => screen.findByTestId(EXEC_CAP_ROW_TEST_ID.chip);
const note = () => screen.getByTestId(EXEC_CAP_ROW_TEST_ID.note).textContent;
const menu = () => screen.findByTestId(EXEC_CAP_ROW_TEST_ID.menu);

async function openMenu() {
  fireEvent.click(await chip());
  return menu();
}

/** 菜单里「允许」或「不允许」那一项：选项的名字还带着一行说明，按测试 id 和值找。 */
function optionOf(panel: HTMLElement, value: string): HTMLButtonElement {
  const found = within(panel)
    .getAllByTestId<HTMLButtonElement>(EXEC_CAP_ROW_TEST_ID.option)
    .find((option) => option.dataset.value === value);
  if (!found) throw new Error(`菜单里没有 ${value}`);
  return found;
}

beforeAll(async () => {
  await initI18n("zh-CN");
});

beforeEach(() => {
  invokeCmd.mockReset();
  emitUiEvent.mockReset();
  emitUiEvent.mockResolvedValue(undefined);
  useDispatchAllowlistStore.setState(useDispatchAllowlistStore.getInitialState(), true);
});

describe("显示", () => {
  it("不适用的任务整行不渲染", async () => {
    answer({ [CMD.ISSUE_EXEC_CAP_GET]: capState({ applicable: false }) });
    render(<IssueExecCapRow issue={FROM_ALICE} />);
    await waitFor(() =>
      expect(invokeCmd).toHaveBeenCalledWith(CMD.ISSUE_EXEC_CAP_GET, { issueId: ISSUE }),
    );
    expect(screen.queryByTestId(EXEC_CAP_TEST_ID.row)).toBeNull();
  });

  it("旧宿主不带新字段：整行不渲染", async () => {
    answer({
      [CMD.ISSUE_EXEC_CAP_GET]: { issueId: ISSUE, external: true, cap: EXEC_CAP_NO_EXEC },
    });
    render(<IssueExecCapRow issue={FROM_ALICE} />);
    await waitFor(() => expect(callsOf(CMD.ISSUE_EXEC_CAP_GET)).toHaveLength(1));
    expect(screen.queryByTestId(EXEC_CAP_TEST_ID.row)).toBeNull();
  });

  it("默认不允许：按钮写不允许，小字写默认值的来源；菜单里当前值选中，没有「恢复默认值」", async () => {
    answer({ [CMD.ISSUE_EXEC_CAP_GET]: capState() });
    render(<IssueExecCapRow issue={FROM_ALICE} />);
    expect((await chip()).textContent).toBe("不允许");
    expect(screen.getByTestId(EXEC_CAP_TEST_ID.row).textContent).toContain("运行命令");
    expect(note()).toBe("默认值 · 不在白名单");
    const panel = await openMenu();
    expect(optionOf(panel, EXEC_CHOICE.deny).getAttribute("aria-selected")).toBe("true");
    expect(optionOf(panel, EXEC_CHOICE.allow).getAttribute("aria-selected")).toBe("false");
    expect(panel.textContent).toContain("Alice不是你的垂直上级，也不在白名单中");
    expect(within(panel).queryByTestId(EXEC_CAP_ROW_TEST_ID.reset)).toBeNull();
  });

  it("本人改成了允许：按钮写允许，小字写明是本人改的", async () => {
    answer({ [CMD.ISSUE_EXEC_CAP_GET]: ALLOWED });
    render(<IssueExecCapRow issue={FROM_ALICE} />);
    expect((await chip()).textContent).toBe("允许");
    expect(note()).toBe("你已为这条任务改为允许");
  });

  it("宿主说这一条不能手动改：菜单能打开看原因，两项都禁用", async () => {
    answer({
      [CMD.ISSUE_EXEC_CAP_GET]: capState({
        effective: EXEC_CHOICE.allow,
        defaultValue: EXEC_CHOICE.allow,
        defaultReason: EXEC_DEFAULT_REASON.verticalSuperior,
        manualEditable: false,
      }),
    });
    render(<IssueExecCapRow issue={FROM_ALICE} />);
    const panel = await openMenu();
    expect(panel.textContent).toContain("Alice是你的垂直上级");
    expect(optionOf(panel, EXEC_CHOICE.allow).disabled).toBe(true);
    expect(optionOf(panel, EXEC_CHOICE.deny).disabled).toBe(true);
  });
});

describe("改值", () => {
  it("选「允许」：点一下就调宿主，没有确认框；成功后菜单关上、按钮换成允许", async () => {
    answer({ [CMD.ISSUE_EXEC_CAP_GET]: capState(), [CMD.ISSUE_EXEC_CAP_RELEASE]: ALLOWED });
    render(<IssueExecCapRow issue={FROM_ALICE} />);
    const panel = await openMenu();
    expect(panel.textContent).toContain("可使用命令、浏览器、联网和插件");
    expect(document.body.textContent).not.toContain(FORBIDDEN_PROMISE);
    fireEvent.click(optionOf(panel, EXEC_CHOICE.allow));
    await waitFor(() =>
      expect(invokeCmd).toHaveBeenCalledWith(CMD.ISSUE_EXEC_CAP_RELEASE, WRITE_ARGS),
    );
    await waitFor(() => expect(screen.queryByTestId(EXEC_CAP_ROW_TEST_ID.menu)).toBeNull());
    expect((await chip()).textContent).toBe("允许");
    expect(note()).toBe("你已为这条任务改为允许");
  });

  it("默认允许时选「不允许」：调收回命令", async () => {
    const allowedByDefault = capState({
      effective: EXEC_CHOICE.allow,
      defaultValue: EXEC_CHOICE.allow,
      defaultReason: EXEC_DEFAULT_REASON.verticalSuperior,
    });
    answer({
      [CMD.ISSUE_EXEC_CAP_GET]: allowedByDefault,
      [CMD.ISSUE_EXEC_CAP_REVOKE]: {
        ...allowedByDefault,
        effective: EXEC_CHOICE.deny,
        manual: EXEC_CHOICE.deny,
      },
    });
    render(<IssueExecCapRow issue={FROM_ALICE} />);
    fireEvent.click(optionOf(await openMenu(), EXEC_CHOICE.deny));
    await waitFor(() =>
      expect(invokeCmd).toHaveBeenCalledWith(CMD.ISSUE_EXEC_CAP_REVOKE, WRITE_ARGS),
    );
    await waitFor(() => expect(note()).toBe("你已为这条任务改为不允许"));
  });

  it("选回默认值：清掉手动值，不另设一个手动值", async () => {
    answer({ [CMD.ISSUE_EXEC_CAP_GET]: ALLOWED, [CMD.ISSUE_EXEC_CAP_CLEAR]: capState() });
    render(<IssueExecCapRow issue={FROM_ALICE} />);
    fireEvent.click(optionOf(await openMenu(), EXEC_CHOICE.deny));
    await waitFor(() =>
      expect(invokeCmd).toHaveBeenCalledWith(CMD.ISSUE_EXEC_CAP_CLEAR, WRITE_ARGS),
    );
    expect(callsOf(CMD.ISSUE_EXEC_CAP_REVOKE)).toHaveLength(0);
    await waitFor(() => expect(note()).toBe("默认值 · 不在白名单"));
  });

  it("点当前已经生效的值：只关菜单，不调宿主", async () => {
    answer({ [CMD.ISSUE_EXEC_CAP_GET]: capState() });
    render(<IssueExecCapRow issue={FROM_ALICE} />);
    fireEvent.click(optionOf(await openMenu(), EXEC_CHOICE.deny));
    await waitFor(() => expect(screen.queryByTestId(EXEC_CAP_ROW_TEST_ID.menu)).toBeNull());
    expect(invokeCmd.mock.calls.some(([cmd]) => WRITE_CMDS.includes(cmd))).toBe(false);
  });

  it("「恢复默认值」：本人改过才有，点了清掉手动值", async () => {
    answer({ [CMD.ISSUE_EXEC_CAP_GET]: ALLOWED, [CMD.ISSUE_EXEC_CAP_CLEAR]: capState() });
    render(<IssueExecCapRow issue={FROM_ALICE} />);
    fireEvent.click(within(await openMenu()).getByTestId(EXEC_CAP_ROW_TEST_ID.reset));
    await waitFor(() =>
      expect(invokeCmd).toHaveBeenCalledWith(CMD.ISSUE_EXEC_CAP_CLEAR, WRITE_ARGS),
    );
    await waitFor(() => expect(note()).toBe("默认值 · 不在白名单"));
  });

  it("宿主没改成：菜单留着，里面显示原因，按钮还是原来的值", async () => {
    answer({
      [CMD.ISSUE_EXEC_CAP_GET]: capState(),
      [CMD.ISSUE_EXEC_CAP_RELEASE]: new Error("boom"),
    });
    render(<IssueExecCapRow issue={FROM_ALICE} />);
    const panel = await openMenu();
    fireEvent.click(optionOf(panel, EXEC_CHOICE.allow));
    expect(await within(panel).findByTestId(EXEC_CAP_ROW_TEST_ID.error)).toBeTruthy();
    expect((await chip()).textContent).toBe("不允许");
  });
});

describe("小字后面的动作和设置入口", () => {
  it("上级关系未确认：给「重新确认」，点了再查一次", async () => {
    answer({
      [CMD.ISSUE_EXEC_CAP_GET]: capState({ defaultReason: EXEC_DEFAULT_REASON.relationUnknown }),
    });
    render(<IssueExecCapRow issue={FROM_ALICE} />);
    await chip();
    expect(note()).toBe("上级关系未确认，暂不允许");
    expect(callsOf(CMD.ISSUE_EXEC_CAP_GET)).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "重新确认" }));
    await waitFor(() => expect(callsOf(CMD.ISSUE_EXEC_CAP_GET)).toHaveLength(2));
  });

  it("跟随默认、原因普通时小字后面没有动作", async () => {
    answer({ [CMD.ISSUE_EXEC_CAP_GET]: capState() });
    render(<IssueExecCapRow issue={FROM_ALICE} />);
    await chip();
    expect(screen.queryByTestId(EXEC_CAP_ROW_TEST_ID.followUp)).toBeNull();
  });

  it("「管理默认规则」：去设置的安全页，菜单关上", async () => {
    answer({ [CMD.ISSUE_EXEC_CAP_GET]: capState() });
    render(<IssueExecCapRow issue={FROM_ALICE} />);
    fireEvent.click(within(await openMenu()).getByTestId(EXEC_CAP_ROW_TEST_ID.rules));
    expect(emitUiEvent).toHaveBeenCalledWith(EVENT.UI.OPEN_SETTINGS, { tab: EXEC_CAP_RULES_TAB });
    await waitFor(() => expect(screen.queryByTestId(EXEC_CAP_ROW_TEST_ID.menu)).toBeNull());
  });

  it("外部来源的任务：没有派发人，菜单里没有白名单那一块，也不读名单", async () => {
    answer({
      [CMD.ISSUE_EXEC_CAP_GET]: capState({ defaultReason: EXEC_DEFAULT_REASON.externalSource }),
    });
    render(<IssueExecCapRow issue={issueRecord({ id: ISSUE, assigneeKind: "agent" })} />);
    await chip();
    expect(note()).toBe("默认值 · 外部来源");
    const panel = await openMenu();
    expect(panel.textContent).toContain("这条任务来自 GitHub、飞书等外部来源");
    expect(within(panel).queryByTestId(EXEC_CAP_ROW_TEST_ID.allowlistAdd)).toBeNull();
    expect(callsOf(CMD.DISPATCH_ALLOWLIST_LIST)).toHaveLength(0);
  });
});
