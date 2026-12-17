/**
 * `useExecCapState`：查状态、设为允许 / 不允许、恢复默认值各调哪个宿主命令；采用宿主返回的状态；
 * 换任务后不沿用上一条的结果；旧查询的结果不盖掉动作之后的新状态。
 * 跟着派发白名单变化重查的用例在 useExecCapState.allowlist.test.tsx。
 */
import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { IssueExecCapState } from "../../../generated/commands";
import { CMD } from "../../../platform/commands";

const invokeCmd = vi.hoisted(() => vi.fn());
vi.mock("../../../platform/invoke", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../platform/invoke")>()),
  invokeCmd,
}));
vi.mock("../../../platform/accountScope", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../platform/accountScope")>()),
  requireAccountScopeToken: () => "scope-1",
}));
// 挂载时会订阅宿主事件；这个文件不测订阅，给一个什么都不做的替身。
vi.mock("../../../platform/listen", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../platform/listen")>()),
  listenHostEvent: vi.fn(async () => () => undefined),
}));

import { EXEC_CAP_LOCAL_EDIT, EXEC_CHOICE, EXEC_DEFAULT_REASON } from "./execCapConstants";
import {
  EXEC_CAP_ALLOWED as ALLOWED,
  EXEC_CAP_TEST_ISSUE as ISSUE,
  execCapState as capState,
} from "./execCapTestFixtures";
import { useExecCapState } from "./useExecCapState";

const WRITE_ARGS = { issueId: ISSUE, scopeToken: "scope-1" };

/** 按命令名回结果；值是 Error 时让这次调用失败。 */
function answer(byCmd: Record<string, IssueExecCapState | Error>) {
  invokeCmd.mockImplementation(async (cmd: string) => {
    const result = byCmd[cmd];
    if (result instanceof Error) throw result;
    return result;
  });
}

type Finish = (state: IssueExecCapState) => void;

describe("useExecCapState", () => {
  beforeEach(() => {
    invokeCmd.mockReset();
  });

  it("挂载后查一次状态，并整理出行数据", async () => {
    answer({ [CMD.ISSUE_EXEC_CAP_GET]: capState() });
    const { result } = renderHook(() => useExecCapState(ISSUE));
    expect(result.current.state).toBeNull();
    expect(result.current.row).toBeNull();
    await waitFor(() => expect(result.current.state).toEqual(capState()));
    expect(invokeCmd).toHaveBeenCalledWith(CMD.ISSUE_EXEC_CAP_GET, { issueId: ISSUE });
    expect(result.current.row?.value).toBe(EXEC_CHOICE.deny);
    expect(result.current.busy).toBe(false);
    expect(result.current.error).toBeNull();
  });

  it("设为允许调 release，采用宿主返回的状态", async () => {
    answer({ [CMD.ISSUE_EXEC_CAP_GET]: capState(), [CMD.ISSUE_EXEC_CAP_RELEASE]: ALLOWED });
    const { result } = renderHook(() => useExecCapState(ISSUE));
    await waitFor(() => expect(result.current.state).not.toBeNull());
    let ok = false;
    await act(async () => {
      ok = await result.current.choose(EXEC_CHOICE.allow);
    });
    expect(ok).toBe(true);
    expect(invokeCmd).toHaveBeenCalledWith(CMD.ISSUE_EXEC_CAP_RELEASE, WRITE_ARGS);
    expect(result.current.state).toEqual(ALLOWED);
    expect(result.current.row?.manual).toBe(EXEC_CHOICE.allow);
    expect(result.current.busy).toBe(false);
  });

  it("设为不允许调 revoke，恢复默认值调 clear", async () => {
    const denied = capState({ manual: EXEC_CHOICE.deny });
    answer({
      [CMD.ISSUE_EXEC_CAP_GET]: ALLOWED,
      [CMD.ISSUE_EXEC_CAP_REVOKE]: denied,
      [CMD.ISSUE_EXEC_CAP_CLEAR]: capState(),
    });
    const { result } = renderHook(() => useExecCapState(ISSUE));
    await waitFor(() => expect(result.current.state).toEqual(ALLOWED));
    await act(async () => {
      await result.current.choose(EXEC_CHOICE.deny);
    });
    expect(invokeCmd).toHaveBeenCalledWith(CMD.ISSUE_EXEC_CAP_REVOKE, WRITE_ARGS);
    expect(result.current.state).toEqual(denied);
    expect(result.current.row?.resettable).toBe(true);
    await act(async () => {
      await result.current.reset();
    });
    expect(invokeCmd).toHaveBeenCalledWith(CMD.ISSUE_EXEC_CAP_CLEAR, WRITE_ARGS);
    expect(result.current.state).toEqual(capState());
    expect(result.current.row?.resettable).toBe(false);
  });

  it("动作失败时给出错误，状态保持原样；下一次动作开始时清掉错误", async () => {
    const boom = new Error("ISSUE_INVALID_INPUT");
    answer({ [CMD.ISSUE_EXEC_CAP_GET]: ALLOWED, [CMD.ISSUE_EXEC_CAP_REVOKE]: boom });
    const { result } = renderHook(() => useExecCapState(ISSUE));
    await waitFor(() => expect(result.current.state).toEqual(ALLOWED));
    let ok = true;
    await act(async () => {
      ok = await result.current.choose(EXEC_CHOICE.deny);
    });
    expect(ok).toBe(false);
    expect(result.current.error).toBe(boom);
    expect(result.current.state).toEqual(ALLOWED);
    expect(result.current.busy).toBe(false);
    answer({ [CMD.ISSUE_EXEC_CAP_CLEAR]: capState() });
    await act(async () => {
      await result.current.reset();
    });
    expect(result.current.error).toBeNull();
  });

  it("查询失败时没有状态，也不报动作错误", async () => {
    answer({ [CMD.ISSUE_EXEC_CAP_GET]: new Error("offline") });
    const { result } = renderHook(() => useExecCapState(ISSUE));
    await waitFor(() => expect(invokeCmd).toHaveBeenCalledTimes(1));
    expect(result.current.state).toBeNull();
    expect(result.current.row).toBeNull();
    expect(result.current.error).toBeNull();
  });

  it("reload 重查一次，用于重新确认上级关系", async () => {
    answer({
      [CMD.ISSUE_EXEC_CAP_GET]: capState({ defaultReason: EXEC_DEFAULT_REASON.relationUnknown }),
    });
    const { result } = renderHook(() => useExecCapState(ISSUE));
    await waitFor(() =>
      expect(result.current.row?.defaultReason).toBe(EXEC_DEFAULT_REASON.relationUnknown),
    );
    const confirmed = capState({
      cap: EXEC_CAP_LOCAL_EDIT,
      effective: EXEC_CHOICE.allow,
      defaultValue: EXEC_CHOICE.allow,
      defaultReason: EXEC_DEFAULT_REASON.verticalSuperior,
    });
    answer({ [CMD.ISSUE_EXEC_CAP_GET]: confirmed });
    act(() => result.current.reload());
    await waitFor(() => expect(result.current.state).toEqual(confirmed));
    expect(invokeCmd).toHaveBeenCalledTimes(2);
  });

  it("换了任务后不沿用上一条任务的状态", async () => {
    const other = capState({ issueId: "i-2", manual: EXEC_CHOICE.deny });
    invokeCmd.mockImplementation(async (_cmd: string, args: { issueId: string }) =>
      args.issueId === ISSUE ? ALLOWED : other,
    );
    const { result, rerender } = renderHook(({ id }) => useExecCapState(id), {
      initialProps: { id: ISSUE },
    });
    await waitFor(() => expect(result.current.state).toEqual(ALLOWED));
    rerender({ id: "i-2" });
    expect(result.current.state).toBeNull();
    await waitFor(() => expect(result.current.state).toEqual(other));
  });

  it("动作之前发出的查询晚到时，不盖掉动作返回的状态", async () => {
    let finishGet: (state: IssueExecCapState) => void = () => undefined;
    invokeCmd.mockImplementation((cmd: string) => {
      if (cmd === CMD.ISSUE_EXEC_CAP_GET) {
        return new Promise<IssueExecCapState>((resolve) => {
          finishGet = resolve;
        });
      }
      return Promise.resolve(ALLOWED);
    });
    const { result } = renderHook(() => useExecCapState(ISSUE));
    await act(async () => {
      await result.current.choose(EXEC_CHOICE.allow);
    });
    expect(result.current.state).toEqual(ALLOWED);
    await act(async () => {
      finishGet(capState());
      await Promise.resolve();
    });
    expect(result.current.state).toEqual(ALLOWED);
  });

  it("动作返回时已经换了任务：结果不采用，新任务查到的状态留着", async () => {
    const other = capState({ issueId: "i-2", manual: EXEC_CHOICE.deny });
    let finishRelease: Finish = () => undefined;
    invokeCmd.mockImplementation((cmd: string, args: { issueId: string }) => {
      if (cmd === CMD.ISSUE_EXEC_CAP_RELEASE) {
        return new Promise<IssueExecCapState>((resolve) => {
          finishRelease = resolve;
        });
      }
      return Promise.resolve(args.issueId === ISSUE ? capState() : other);
    });
    const { result, rerender } = renderHook(({ id }) => useExecCapState(id), {
      initialProps: { id: ISSUE },
    });
    await waitFor(() => expect(result.current.state).toEqual(capState()));
    let pending: Promise<boolean> = Promise.resolve(false);
    act(() => {
      pending = result.current.choose(EXEC_CHOICE.allow);
    });
    rerender({ id: "i-2" });
    await waitFor(() => expect(result.current.state).toEqual(other));
    await act(async () => {
      finishRelease(ALLOWED);
      await pending;
    });
    expect(result.current.state).toEqual(other);
  });
});
