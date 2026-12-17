/**
 * `useExecCapState` 跟着派发白名单变化重查：名单有变化时重查一次，别的同步域不查；卸载后不再监听；
 * 动作进行期间发出的重查晚到时不盖掉动作返回的状态。其余用例在 useExecCapState.test.tsx。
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
type HostHandler = (event: { payload: { domain: string; revision: number } }) => void;
const host = vi.hoisted(() => ({ handlers: new Set<HostHandler>() }));
vi.mock("../../../platform/listen", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../platform/listen")>()),
  listenHostEvent: vi.fn(async (_name: string, handler: HostHandler) => {
    host.handlers.add(handler);
    return () => {
      host.handlers.delete(handler);
    };
  }),
}));

import { DISPATCH_PREFS_SYNC_DOMAIN } from "../allowlist/constants";
import { EXEC_CAP_LOCAL_EDIT, EXEC_CHOICE, EXEC_DEFAULT_REASON } from "./execCapConstants";
import {
  EXEC_CAP_ALLOWED as ALLOWED,
  EXEC_CAP_TEST_ISSUE as ISSUE,
  execCapState as capState,
} from "./execCapTestFixtures";
import { useExecCapState } from "./useExecCapState";

/** 按命令名回结果；值是 Error 时让这次调用失败。 */
function answer(byCmd: Record<string, IssueExecCapState | Error>) {
  invokeCmd.mockImplementation(async (cmd: string) => {
    const result = byCmd[cmd];
    if (result instanceof Error) throw result;
    return result;
  });
}

/** 模拟宿主广播 `sync_domain_updated`。 */
function emitDomainUpdated(domain: string) {
  for (const handler of host.handlers) handler({ payload: { domain, revision: 1 } });
}

type Finish = (state: IssueExecCapState) => void;

describe("useExecCapState 跟着派发白名单重查", () => {
  beforeEach(() => {
    invokeCmd.mockReset();
    host.handlers.clear();
  });

  it("派发白名单有变化时重查一次，别的同步域不查", async () => {
    answer({ [CMD.ISSUE_EXEC_CAP_GET]: capState() });
    const { result } = renderHook(() => useExecCapState(ISSUE));
    await waitFor(() => expect(result.current.state).toEqual(capState()));
    const allowlisted = capState({
      cap: EXEC_CAP_LOCAL_EDIT,
      effective: EXEC_CHOICE.allow,
      defaultValue: EXEC_CHOICE.allow,
      defaultReason: EXEC_DEFAULT_REASON.allowlisted,
    });
    answer({ [CMD.ISSUE_EXEC_CAP_GET]: allowlisted });
    act(() => emitDomainUpdated("notifications"));
    expect(invokeCmd).toHaveBeenCalledTimes(1);
    act(() => emitDomainUpdated(DISPATCH_PREFS_SYNC_DOMAIN));
    await waitFor(() => expect(result.current.state).toEqual(allowlisted));
    expect(invokeCmd).toHaveBeenCalledTimes(2);
  });

  it("卸载后不再监听白名单变化", async () => {
    answer({ [CMD.ISSUE_EXEC_CAP_GET]: capState() });
    const { unmount } = renderHook(() => useExecCapState(ISSUE));
    expect(host.handlers.size).toBe(1);
    unmount();
    await waitFor(() => expect(host.handlers.size).toBe(0));
  });

  it("动作进行期间因白名单变化发出的查询晚到时，不盖掉动作返回的状态", async () => {
    let finishGet: Finish = () => undefined;
    let finishRelease: Finish = () => undefined;
    invokeCmd.mockImplementation(
      (cmd: string) =>
        new Promise<IssueExecCapState>((resolve) => {
          if (cmd === CMD.ISSUE_EXEC_CAP_GET) finishGet = resolve;
          else finishRelease = resolve;
        }),
    );
    const { result } = renderHook(() => useExecCapState(ISSUE));
    await act(async () => {
      finishGet(capState());
      await Promise.resolve();
    });
    expect(result.current.state).toEqual(capState());

    let pending: Promise<boolean> = Promise.resolve(false);
    act(() => {
      pending = result.current.choose(EXEC_CHOICE.allow);
    });
    act(() => emitDomainUpdated(DISPATCH_PREFS_SYNC_DOMAIN));
    await waitFor(() => expect(invokeCmd).toHaveBeenCalledTimes(3));
    await act(async () => {
      finishRelease(ALLOWED);
      await pending;
    });
    expect(result.current.state).toEqual(ALLOWED);
    // 动作进行期间发出的那次查询读到的是改之前的状态。
    await act(async () => {
      finishGet(capState());
      await Promise.resolve();
    });
    expect(result.current.state).toEqual(ALLOWED);
  });
});
