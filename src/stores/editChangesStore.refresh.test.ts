/**
 * 改动栏刷新的在途合并（Q446 ①）。
 *
 * 宿主每次列改动都要整读整段对话的全部基线与当前文件；前端若不等上一次返回就再发，
 * 请求会在宿主 blocking 池里堆积。这里锁住：每线程任何时刻最多 1 个列表请求在途，
 * 在途期间的触发只记 dirty、返回后补刷一次，失败不卡死，重置后旧响应不写回。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { EditChange } from "../generated/commands";
import { editChangesFor, resetEditChangesRefresh, useEditChangesStore } from "./editChangesStore";

interface PendingCall {
  cmd: string;
  threadId: string;
  settled: boolean;
  resolve: (value: unknown) => void;
  reject: (error: unknown) => void;
}

const calls = vi.hoisted(() => ({ pending: [] as PendingCall[] }));

vi.mock("../platform/invoke", () => ({
  invokeCmd: vi.fn(
    (cmd: string, args?: { threadId?: string }) =>
      new Promise((resolve, reject) => {
        calls.pending.push({
          cmd,
          threadId: args?.threadId ?? "",
          settled: false,
          resolve,
          reject,
        });
      }),
  ),
}));
vi.mock("../platform/accountScope", () => ({ requireAccountScopeToken: () => "scope" }));
vi.mock("./streamHandlers/fileRefresh", () => ({ scheduleFileMutationRefresh: vi.fn() }));

const LIST = "edit_changes_list";
const BATCHES = "edit_batches_list";
const T1 = "thread-1";
const T2 = "thread-2";

function change(path: string): EditChange {
  return {
    path,
    kind: "modified",
    added: 1,
    removed: 0,
    churnAdded: 1,
    churnRemoved: 0,
    binary: false,
  };
}

function sent(cmd: string, threadId: string): PendingCall[] {
  return calls.pending.filter((call) => call.cmd === cmd && call.threadId === threadId);
}

function nextOpen(cmd: string, threadId: string): PendingCall {
  const call = sent(cmd, threadId).find((item) => !item.settled);
  if (!call) throw new Error(`no open ${cmd} for ${threadId}`);
  call.settled = true;
  return call;
}

/** 让最早一个未返回的列表 + 批次请求成功返回。 */
function respond(threadId: string, changes: EditChange[]): void {
  nextOpen(LIST, threadId).resolve(changes);
  nextOpen(BATCHES, threadId).resolve([]);
}

/** 让最早一个未返回的列表请求失败（批次请求照常返回空）。 */
function fail(threadId: string): void {
  nextOpen(LIST, threadId).reject(new Error("list failed"));
  nextOpen(BATCHES, threadId).resolve([]);
}

/** 走完当前所有微任务（加载返回 → 写入 → 检查 dirty → 补刷发出）。 */
function flush(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

function changesOf(threadId: string): EditChange[] {
  return editChangesFor(useEditChangesStore.getState(), threadId);
}

/** 扫过收尾窗口的微任务跳数上限：远大于「列表返回 → 判定不再补刷 → finally」的实际跳数。 */
const MAX_MICROTASK_HOPS = 20;

function resetAll(): void {
  resetEditChangesRefresh();
  calls.pending = [];
  useEditChangesStore.setState({ changesByThread: {}, batchesByThread: {} });
}

beforeEach(() => {
  resetAll();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("editChangesStore 刷新在途合并", () => {
  it("在途期间多次触发只发 1 次请求，返回后补刷 1 次并以最新结果为准", async () => {
    const store = useEditChangesStore.getState();
    const first = store.refresh(T1);
    const second = store.refresh(T1);
    const third = store.refresh(T1);

    expect(sent(LIST, T1)).toHaveLength(1);
    expect(sent(BATCHES, T1)).toHaveLength(1);

    respond(T1, [change("a.ts")]);
    await flush();
    // 第一次返回后因 dirty 补刷一次，且只补一次。
    expect(sent(LIST, T1)).toHaveLength(2);
    expect(sent(BATCHES, T1)).toHaveLength(2);

    respond(T1, [change("a.ts"), change("b.ts")]);
    await Promise.all([first, second, third]);
    expect(sent(LIST, T1)).toHaveLength(2);
    expect(changesOf(T1).map((item) => item.path)).toEqual(["a.ts", "b.ts"]);
  });

  it("第一次返回后在 .then 里马上再刷新：发出新请求，列表是第二次的结果", async () => {
    const store = useEditChangesStore.getState();
    const second = store.refresh(T1).then(() => store.refresh(T1));
    respond(T1, [change("first.ts")]);
    await flush();

    expect(sent(LIST, T1)).toHaveLength(2);
    respond(T1, [change("second.ts")]);
    await second;
    expect(changesOf(T1).map((item) => item.path)).toEqual(["second.ts"]);
  });

  it("收尾前后任意微任务点再刷新都不会丢（逐个微任务扫过收尾窗口）", async () => {
    for (let hop = 0; hop <= MAX_MICROTASK_HOPS; hop += 1) {
      resetAll();
      const store = useEditChangesStore.getState();
      const first = store.refresh(T1);
      respond(T1, [change("first.ts")]);
      for (let i = 0; i < hop; i += 1) await Promise.resolve();
      // 如 keep / undo 在宿主命令返回后接着调的那次：可能恰好落在上一轮收尾的缝里。
      const second = store.refresh(T1);
      await flush();

      expect(sent(LIST, T1), `hop ${hop}`).toHaveLength(2);
      respond(T1, [change("second.ts")]);
      await Promise.all([first, second]);
      await flush();
      expect(sent(LIST, T1), `hop ${hop}`).toHaveLength(2);
      expect(
        changesOf(T1).map((item) => item.path),
        `hop ${hop}`,
      ).toEqual(["second.ts"]);
    }
  });

  it("在途期间没有新触发就不补刷", async () => {
    const run = useEditChangesStore.getState().refresh(T1);
    respond(T1, [change("a.ts")]);
    await run;
    await flush();

    expect(sent(LIST, T1)).toHaveLength(1);
    expect(sent(BATCHES, T1)).toHaveLength(1);
    expect(changesOf(T1).map((item) => item.path)).toEqual(["a.ts"]);
  });

  it("请求失败会清掉在途标记，之后还能再次刷新", async () => {
    const store = useEditChangesStore.getState();
    const failed = store.refresh(T1);
    fail(T1);
    await expect(failed).rejects.toThrow("list failed");

    const retry = store.refresh(T1);
    expect(sent(LIST, T1)).toHaveLength(2);
    respond(T1, [change("a.ts")]);
    await retry;
    expect(changesOf(T1).map((item) => item.path)).toEqual(["a.ts"]);
  });

  it("在途请求失败但期间有新触发：仍补刷一次并以补刷结果为准", async () => {
    const store = useEditChangesStore.getState();
    const first = store.refresh(T1);
    void store.refresh(T1);
    fail(T1);
    await flush();

    expect(sent(LIST, T1)).toHaveLength(2);
    respond(T1, [change("a.ts")]);
    await first;
    expect(changesOf(T1).map((item) => item.path)).toEqual(["a.ts"]);
  });

  it("不同线程互不阻塞：各自 1 个在途，先回的先写", async () => {
    const store = useEditChangesStore.getState();
    const runT1 = store.refresh(T1);
    const runT2 = store.refresh(T2);

    expect(sent(LIST, T1)).toHaveLength(1);
    expect(sent(LIST, T2)).toHaveLength(1);

    respond(T2, [change("b.ts")]);
    await runT2;
    expect(changesOf(T2).map((item) => item.path)).toEqual(["b.ts"]);
    expect(changesOf(T1)).toEqual([]);

    respond(T1, [change("a.ts")]);
    await runT1;
    expect(changesOf(T1).map((item) => item.path)).toEqual(["a.ts"]);
    // 线程 1 的响应只写线程 1，不会盖到已切过去的线程 2 上。
    expect(changesOf(T2).map((item) => item.path)).toEqual(["b.ts"]);
  });

  it("重置（登出 / 切账号）后在途的旧响应被丢弃，新刷新不被旧请求挡住", async () => {
    const store = useEditChangesStore.getState();
    const stale = store.refresh(T1);
    resetEditChangesRefresh();

    const fresh = store.refresh(T1);
    expect(sent(LIST, T1)).toHaveLength(2);

    // 请求按发出顺序返回：先回的是重置前那次，它不能写进新账号的状态。
    respond(T1, [change("stale.ts")]);
    await stale;
    expect(changesOf(T1)).toEqual([]);

    respond(T1, [change("fresh.ts")]);
    await fresh;
    expect(changesOf(T1).map((item) => item.path)).toEqual(["fresh.ts"]);
  });

  it("保留时恰有刷新在途：keep 等到保留之后补刷的列表才返回", async () => {
    const store = useEditChangesStore.getState();
    void store.refresh(T1);
    const kept = store.keep(T1, ["a.ts"]);
    nextOpen("edit_changes_keep", T1).resolve(1);
    await flush();

    // 保留之前发出的那次返回旧列表；保留触发的刷新已记 dirty，返回后补刷。
    respond(T1, [change("a.ts")]);
    await flush();
    expect(sent(LIST, T1)).toHaveLength(2);
    respond(T1, []);
    await kept;
    expect(changesOf(T1)).toEqual([]);
  });

  it("节流定时器到点时若已有请求在途，只记 dirty 不另发", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const store = useEditChangesStore.getState();
    const run = store.refresh(T1);
    store.scheduleRefresh(T1);
    store.scheduleRefresh(T1);
    vi.runOnlyPendingTimers();
    vi.useRealTimers();

    expect(sent(LIST, T1)).toHaveLength(1);
    respond(T1, [change("a.ts")]);
    await flush();
    expect(sent(LIST, T1)).toHaveLength(2);
    respond(T1, [change("a.ts")]);
    await run;
    expect(sent(LIST, T1)).toHaveLength(2);
  });
});
