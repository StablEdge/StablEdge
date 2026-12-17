/**
 * 派发白名单的前端缓存跟着同步域更新重读：只在有人读过名单之后才读；别的同步域不读；
 * 未登录或退出途中不读；取消订阅后不再监听。读名单、写名单、换账号的用例在 allowlistStore.test.ts。
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { DispatchAllowlistView } from "../../../generated/commands";
import { CMD } from "../../../platform/commands";

const invokeCmd = vi.hoisted(() => vi.fn());
vi.mock("../../../platform/invoke", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../platform/invoke")>()),
  invokeCmd,
}));
vi.mock("../../../platform/accountScope", () => ({
  requireAccountScopeToken: () => "scope-1",
  currentAccountScopeGeneration: () => 1,
  isCurrentAccountScopeGeneration: (generation: number) => generation === 1,
}));
type HostHandler = (event: { payload: { domain: string; revision: number } }) => void;
const host = vi.hoisted(() => ({ handlers: new Set<HostHandler>() }));
vi.mock("../../../platform/listen", () => ({
  listenHostEvent: vi.fn(async (_name: string, handler: HostHandler) => {
    host.handlers.add(handler);
    return () => {
      host.handlers.delete(handler);
    };
  }),
}));

import { subscribeAllowlistUpdates, useDispatchAllowlistStore } from "./allowlistStore";
import { LIN_UUID, allowlistEntry, allowlistView } from "./allowlistTestFixtures";
import { DISPATCH_PREFS_SYNC_DOMAIN } from "./constants";

const ONE = allowlistView();
const TWO = allowlistView([allowlistEntry({ userUuid: LIN_UUID, name: "林溪" }), allowlistEntry()]);

const store = () => useDispatchAllowlistStore.getState();

/** 按命令名回结果；值是 Error 时让这次调用失败。 */
function answer(byCmd: Record<string, DispatchAllowlistView | Error>) {
  invokeCmd.mockImplementation(async (cmd: string) => {
    const result = byCmd[cmd];
    if (result instanceof Error) throw result;
    return result;
  });
}

function emitDomainUpdated(domain: string) {
  for (const handler of host.handlers) handler({ payload: { domain, revision: 1 } });
}

const callsOf = (cmd: string) => invokeCmd.mock.calls.filter(([name]) => name === cmd);

beforeEach(() => {
  invokeCmd.mockReset();
  host.handlers.clear();
  useDispatchAllowlistStore.setState(useDispatchAllowlistStore.getInitialState(), true);
});

describe("同步域更新", () => {
  it("没有人读过名单时不读", () => {
    answer({ [CMD.DISPATCH_ALLOWLIST_LIST]: ONE });
    subscribeAllowlistUpdates(() => true);
    emitDomainUpdated(DISPATCH_PREFS_SYNC_DOMAIN);
    expect(invokeCmd).not.toHaveBeenCalled();
  });

  it("读过之后，名单有变化就重读；别的同步域不读", async () => {
    answer({ [CMD.DISPATCH_ALLOWLIST_LIST]: ONE });
    subscribeAllowlistUpdates(() => true);
    await store().refresh();
    answer({ [CMD.DISPATCH_ALLOWLIST_LIST]: TWO });
    emitDomainUpdated("notifications");
    expect(callsOf(CMD.DISPATCH_ALLOWLIST_LIST)).toHaveLength(1);
    emitDomainUpdated(DISPATCH_PREFS_SYNC_DOMAIN);
    await vi.waitFor(() => expect(store().view).toEqual(TWO));
    expect(callsOf(CMD.DISPATCH_ALLOWLIST_LIST)).toHaveLength(2);
  });

  it("上次读失败过，名单有变化时再读一次", async () => {
    answer({ [CMD.DISPATCH_ALLOWLIST_LIST]: new Error("offline") });
    subscribeAllowlistUpdates(() => true);
    await store().refresh();
    answer({ [CMD.DISPATCH_ALLOWLIST_LIST]: ONE });
    emitDomainUpdated(DISPATCH_PREFS_SYNC_DOMAIN);
    await vi.waitFor(() => expect(store().view).toEqual(ONE));
    expect(store().loadError).toBeNull();
  });

  it("未登录或退出途中不读", async () => {
    answer({ [CMD.DISPATCH_ALLOWLIST_LIST]: ONE });
    subscribeAllowlistUpdates(() => false);
    await store().refresh();
    emitDomainUpdated(DISPATCH_PREFS_SYNC_DOMAIN);
    expect(callsOf(CMD.DISPATCH_ALLOWLIST_LIST)).toHaveLength(1);
  });

  it("取消订阅后不再监听", async () => {
    const off = subscribeAllowlistUpdates(() => true);
    expect(host.handlers.size).toBe(1);
    off();
    await vi.waitFor(() => expect(host.handlers.size).toBe(0));
  });
});
