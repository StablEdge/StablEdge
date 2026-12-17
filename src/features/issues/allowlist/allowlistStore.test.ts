/**
 * 派发白名单的前端缓存：读名单；加入 / 续期 / 移出各调哪个宿主命令、带不带账号写锁；采用宿主返回的名单；
 * 写失败把错误留给界面、名单不动；写成功之前发出的读晚到时作废；换账号后迟到的结果丢弃。
 * 跟着同步域更新重读的用例在 allowlistStore.sync.test.ts。
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { DispatchAllowlistView } from "../../../generated/commands";
import { CMD } from "../../../platform/commands";

const invokeCmd = vi.hoisted(() => vi.fn());
vi.mock("../../../platform/invoke", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../platform/invoke")>()),
  invokeCmd,
}));
const scope = vi.hoisted(() => ({ generation: 1 }));
vi.mock("../../../platform/accountScope", () => ({
  requireAccountScopeToken: () => "scope-1",
  currentAccountScopeGeneration: () => scope.generation,
  isCurrentAccountScopeGeneration: (generation: number) => generation === scope.generation,
}));
// 这个文件不测订阅，宿主事件用空替身。
vi.mock("../../../platform/listen", () => ({ listenHostEvent: vi.fn() }));

import { CommandError } from "../../../platform/invoke";
import { useDispatchAllowlistStore } from "./allowlistStore";
import {
  LIN_UUID,
  ZHOU_UUID,
  ZHOU_UUID_DASHED,
  allowlistEntry,
  allowlistView,
} from "./allowlistTestFixtures";
import { ALLOWLIST_ERROR_CODE } from "./constants";

const ONE = allowlistView();
const TWO = allowlistView([allowlistEntry({ userUuid: LIN_UUID, name: "林溪" }), allowlistEntry()]);
const EMPTY = allowlistView([]);
const EXPIRES_AT = 1_795_000_000_000;

const store = () => useDispatchAllowlistStore.getState();

/** 一个由测试决定何时返回的宿主调用。 */
function pendingCall() {
  let resolve: (view: DispatchAllowlistView) => void = () => undefined;
  let reject: (error: unknown) => void = () => undefined;
  const promise = new Promise<DispatchAllowlistView>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  // Promise 的执行器是同步跑的，这里拿到的已经是真正的 resolve / reject。
  return { promise, resolve, reject };
}

/** 按命令名回结果；值是 Error 时让这次调用失败。 */
function answer(byCmd: Record<string, DispatchAllowlistView | Error>) {
  invokeCmd.mockImplementation(async (cmd: string) => {
    const result = byCmd[cmd];
    if (result instanceof Error) throw result;
    return result;
  });
}

beforeEach(() => {
  invokeCmd.mockReset();
  scope.generation = 1;
  useDispatchAllowlistStore.setState(useDispatchAllowlistStore.getInitialState(), true);
});

describe("读名单", () => {
  it("读到后存下宿主返回的名单", async () => {
    answer({ [CMD.DISPATCH_ALLOWLIST_LIST]: ONE });
    expect(store().view).toBeNull();
    const reading = store().refresh();
    expect(store().loading).toBe(true);
    await reading;
    expect(invokeCmd).toHaveBeenCalledWith(CMD.DISPATCH_ALLOWLIST_LIST);
    expect(store().view).toEqual(ONE);
    expect(store().loading).toBe(false);
    expect(store().loadError).toBeNull();
  });

  it("读失败记下错误，已有的名单留着；下次读成功后清掉错误", async () => {
    answer({ [CMD.DISPATCH_ALLOWLIST_LIST]: ONE });
    await store().refresh();
    const offline = new CommandError({
      code: ALLOWLIST_ERROR_CODE.ubUnavailable,
      message: "x",
      retryable: true,
    });
    answer({ [CMD.DISPATCH_ALLOWLIST_LIST]: offline });
    await store().refresh();
    expect(store().loadError).toBe(offline);
    expect(store().view).toEqual(ONE);
    expect(store().loading).toBe(false);
    answer({ [CMD.DISPATCH_ALLOWLIST_LIST]: TWO });
    await store().refresh();
    expect(store().loadError).toBeNull();
    expect(store().view).toEqual(TWO);
  });

  it("连着读两次，先发的那次晚到时不盖掉后发的结果", async () => {
    const first = pendingCall();
    const second = pendingCall();
    invokeCmd.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    const readingFirst = store().refresh();
    const readingSecond = store().refresh();
    second.resolve(TWO);
    await readingSecond;
    first.resolve(ONE);
    await readingFirst;
    expect(store().view).toEqual(TWO);
    expect(store().loading).toBe(false);
  });
});

describe("加入、续期、移出", () => {
  it("加入带到期时刻和账号写锁，采用宿主返回的名单", async () => {
    answer({ [CMD.DISPATCH_ALLOWLIST_SET]: ONE });
    const saving = store().save(ZHOU_UUID_DASHED, EXPIRES_AT);
    // 进行中记的是归一后的标识，界面拿它和名单条目比对。
    expect(store().pendingUserUuid).toBe(ZHOU_UUID);
    expect(await saving).toBe(true);
    expect(invokeCmd).toHaveBeenCalledWith(CMD.DISPATCH_ALLOWLIST_SET, {
      userUuid: ZHOU_UUID_DASHED,
      expiresAt: EXPIRES_AT,
      scopeToken: "scope-1",
    });
    expect(store().view).toEqual(ONE);
    expect(store().pendingUserUuid).toBeNull();
    expect(store().actionError).toBeNull();
  });

  it("不限期显式传 null", async () => {
    answer({ [CMD.DISPATCH_ALLOWLIST_SET]: ONE });
    await store().save(ZHOU_UUID, null);
    expect(invokeCmd).toHaveBeenCalledWith(CMD.DISPATCH_ALLOWLIST_SET, {
      userUuid: ZHOU_UUID,
      expiresAt: null,
      scopeToken: "scope-1",
    });
  });

  it("移出带账号写锁，采用宿主返回的名单", async () => {
    answer({ [CMD.DISPATCH_ALLOWLIST_LIST]: ONE, [CMD.DISPATCH_ALLOWLIST_REMOVE]: EMPTY });
    await store().refresh();
    expect(await store().remove(ZHOU_UUID)).toBe(true);
    expect(invokeCmd).toHaveBeenCalledWith(CMD.DISPATCH_ALLOWLIST_REMOVE, {
      userUuid: ZHOU_UUID,
      scopeToken: "scope-1",
    });
    expect(store().view).toEqual(EMPTY);
  });

  it("写失败返回 false，错误留给界面，名单不动；下一次写开始时清掉错误", async () => {
    const full = new CommandError({
      code: ALLOWLIST_ERROR_CODE.full,
      message: "x",
      retryable: false,
    });
    answer({ [CMD.DISPATCH_ALLOWLIST_LIST]: ONE, [CMD.DISPATCH_ALLOWLIST_SET]: full });
    await store().refresh();
    expect(await store().save(LIN_UUID, null)).toBe(false);
    expect(store().actionError).toBe(full);
    expect(store().view).toEqual(ONE);
    expect(store().pendingUserUuid).toBeNull();

    answer({ [CMD.DISPATCH_ALLOWLIST_SET]: TWO });
    const saving = store().save(LIN_UUID, null);
    expect(store().actionError).toBeNull();
    expect(await saving).toBe(true);
    expect(store().view).toEqual(TWO);
  });

  it("clearActionError 清掉写错误", async () => {
    answer({ [CMD.DISPATCH_ALLOWLIST_REMOVE]: new Error("boom") });
    await store().remove(ZHOU_UUID);
    expect(store().actionError).not.toBeNull();
    store().clearActionError();
    expect(store().actionError).toBeNull();
  });

  it("有一条在写时不发第二条", async () => {
    const first = pendingCall();
    invokeCmd.mockReturnValueOnce(first.promise);
    const saving = store().save(ZHOU_UUID, null);
    expect(await store().remove(LIN_UUID)).toBe(false);
    expect(invokeCmd).toHaveBeenCalledTimes(1);
    expect(store().pendingUserUuid).toBe(ZHOU_UUID);
    first.resolve(ONE);
    expect(await saving).toBe(true);
    expect(store().view).toEqual(ONE);
  });

  it("写成功之前发出的读晚到时作废，不盖掉写后的名单", async () => {
    const reading = pendingCall();
    const writing = pendingCall();
    invokeCmd.mockReturnValueOnce(reading.promise).mockReturnValueOnce(writing.promise);
    const read = store().refresh();
    const saved = store().save(LIN_UUID, null);
    writing.resolve(TWO);
    expect(await saved).toBe(true);
    expect(store().view).toEqual(TWO);
    expect(store().loading).toBe(false);
    reading.resolve(ONE);
    await read;
    expect(store().view).toEqual(TWO);
  });

  it("写失败不让同时在读的那次作废", async () => {
    const reading = pendingCall();
    const writing = pendingCall();
    invokeCmd.mockReturnValueOnce(reading.promise).mockReturnValueOnce(writing.promise);
    const read = store().refresh();
    const saved = store().save(LIN_UUID, null);
    writing.reject(new Error("boom"));
    expect(await saved).toBe(false);
    reading.resolve(ONE);
    await read;
    expect(store().view).toEqual(ONE);
    expect(store().loading).toBe(false);
  });
});

describe("换账号", () => {
  it("旧账号迟到的名单不写进来", async () => {
    const reading = pendingCall();
    invokeCmd.mockReturnValueOnce(reading.promise);
    const read = store().refresh();
    scope.generation = 2;
    useDispatchAllowlistStore.setState(useDispatchAllowlistStore.getInitialState(), true);
    reading.resolve(ONE);
    await read;
    expect(store().view).toBeNull();
    expect(store().loading).toBe(false);
  });

  it("旧账号迟到的写结果和写错误都不写进来", async () => {
    const writing = pendingCall();
    const failing = pendingCall();
    invokeCmd.mockReturnValueOnce(writing.promise).mockReturnValueOnce(failing.promise);
    const saved = store().save(ZHOU_UUID, null);
    scope.generation = 2;
    useDispatchAllowlistStore.setState(useDispatchAllowlistStore.getInitialState(), true);
    writing.resolve(ONE);
    await saved;
    expect(store().view).toBeNull();

    const removed = store().remove(ZHOU_UUID);
    scope.generation = 3;
    useDispatchAllowlistStore.setState(useDispatchAllowlistStore.getInitialState(), true);
    failing.reject(new Error("boom"));
    expect(await removed).toBe(false);
    expect(store().actionError).toBeNull();
  });
});
