/**
 * 对话级改动汇总（输入框上方"N 个文件 · 撤销 / 保留"）的前端缓存。
 *
 * 真相在宿主：安全网关写盘前按对话记下基线，这里只拉列表、转发保留 / 撤销。
 * 不看 agent 报告了哪些产出——agent 可能漏报，也可能改了没说。
 */
import { create } from "zustand";
import type { EditBatch, EditChange, EditUndoResponse } from "../generated/commands";
import { invokeCmd } from "../platform/invoke";
import { CMD } from "../platform/commands";
import { requireAccountScopeToken } from "../platform/accountScope";
import { scheduleFileMutationRefresh } from "./streamHandlers/fileRefresh";
import { invalidatePendingEditOwners } from "../features/editor/pending-edits/pendingEditOwnersStore";

/** 连续写盘只拉一次列表；列表要读基线与当前内容比较，不宜每个工具结果都拉。 */
const REFRESH_DELAY_MS = 400;

interface EditChangesState {
  changesByThread: Record<string, EditChange[]>;
  /** 可按批次撤销的写入批次（如「把集成分支应用到工作区」），与改动列表一起刷新。 */
  batchesByThread: Record<string, EditBatch[]>;
  refresh: (threadId: string) => Promise<void>;
  /** 节流刷新：写盘类工具结果回来时调用。 */
  scheduleRefresh: (threadId: string) => void;
  /** `paths` 省略 = 本对话全部。 */
  keep: (threadId: string, paths?: string[]) => Promise<void>;
  undo: (threadId: string, paths?: string[]) => Promise<EditUndoResponse>;
  /** 撤销一批写入：文件退回这批写入之前（之后对它们的改动一起退掉）；写不回的计入 `failed`。 */
  undoBatch: (threadId: string, batchId: string) => Promise<EditUndoResponse>;
  /** 部分保留：`path` 必须是列表里的原样路径。 */
  setBaseline: (threadId: string, path: string, content: string) => Promise<void>;
}

const EMPTY: EditChange[] = [];
const EMPTY_BATCHES: EditBatch[] = [];
const timers = new Map<string, ReturnType<typeof setTimeout>>();
/** 每线程最近一次真正发出的加载序号：较早发出、较晚返回（或重置前发出）的响应直接丢弃。 */
const generations = new Map<string, number>();
/** 一轮在途刷新（含返回后的补刷）：`dirty` = 在途期间又被触发过，返回后要再刷一次。 */
interface RefreshRound {
  dirty: boolean;
  done: Promise<void>;
}

/**
 * 每线程在途的那一轮。宿主每次列改动都要整读基线与当前文件，长对话上千个文件时
 * 一次就是数千次文件操作：在途期间的新触发不再发命令，只记 dirty 并等这一轮结束。
 */
const rounds = new Map<string, RefreshRound>();

function takeDirty(round: RefreshRound): boolean {
  const wasDirty = round.dirty;
  round.dirty = false;
  return wasDirty;
}

/** 释放这一轮；重置后同一线程可能已换上新的一轮，只删自己。 */
function releaseRound(threadId: string, round: RefreshRound): void {
  if (rounds.get(threadId) === round) rounds.delete(threadId);
}

/**
 * 跑一次加载；期间又有触发就在返回后补刷一次（参照 gitStore 的 drainRefresh）。
 * 失败时若期间有新触发仍补刷；没有就把错误交给调用方。
 *
 * 判定「不再补刷」的同一个同步点上就释放这一轮：若等 `.finally` 再删，中间几个微任务里
 * 进来的触发（如 keep / undo 在宿主命令返回后接着调的那次）会挂到一轮已不再补刷的 done 上，
 * 这次刷新就丢了。
 */
async function drainRefresh(
  threadId: string,
  round: RefreshRound,
  load: () => Promise<void>,
): Promise<void> {
  for (;;) {
    try {
      await load();
    } catch (error) {
      if (takeDirty(round)) continue;
      releaseRound(threadId, round);
      throw error;
    }
    if (takeDirty(round)) continue;
    releaseRound(threadId, round);
    return;
  }
}

/**
 * 登出 / 切换账号：撤掉待发的节流定时器、忘掉在途的各轮，并让所有在途响应作废
 * （序号整体前移，返回时对不上就丢弃）。单测也用它隔离用例。
 */
export function resetEditChangesRefresh(): void {
  timers.forEach((timer) => clearTimeout(timer));
  timers.clear();
  generations.forEach((generation, threadId) => generations.set(threadId, generation + 1));
  rounds.clear();
}

export const useEditChangesStore = create<EditChangesState>()((_set, get) => ({
  changesByThread: {},
  batchesByThread: {},
  refresh: (threadId) => {
    const running = rounds.get(threadId);
    if (running) {
      running.dirty = true;
      return running.done;
    }
    const round: RefreshRound = { dirty: false, done: Promise.resolve() };
    // finally 只兜底：正常收尾已在 drainRefresh 里同步释放。
    round.done = drainRefresh(threadId, round, () => loadThread(threadId)).finally(() =>
      releaseRound(threadId, round),
    );
    rounds.set(threadId, round);
    return round.done;
  },
  scheduleRefresh: (threadId) => {
    if (timers.has(threadId)) return;
    timers.set(
      threadId,
      setTimeout(() => {
        timers.delete(threadId);
        void get()
          .refresh(threadId)
          .catch(() => undefined);
      }, REFRESH_DELAY_MS),
    );
  },
  keep: async (threadId, paths) => {
    await invokeCmd(CMD.EDIT_CHANGES_KEEP, {
      threadId,
      paths: paths ?? null,
      scopeToken: requireAccountScopeToken(),
    });
    invalidatePendingEditOwners(threadId, paths);
    await get().refresh(threadId);
  },
  undo: async (threadId, paths) => {
    const targets = paths ?? editChangesFor(get(), threadId).map((change) => change.path);
    const result = await invokeCmd(CMD.EDIT_CHANGES_UNDO, {
      threadId,
      paths: paths ?? null,
      scopeToken: requireAccountScopeToken(),
    });
    targets.forEach((path) => scheduleFileMutationRefresh(path));
    invalidatePendingEditOwners(threadId, paths);
    await get().refresh(threadId);
    return result;
  },
  undoBatch: async (threadId, batchId) => {
    const batch = editBatchesFor(get(), threadId).find((item) => item.id === batchId);
    const result = await invokeCmd(CMD.EDIT_BATCH_UNDO, {
      threadId,
      batchId,
      paths: null,
      scopeToken: requireAccountScopeToken(),
    });
    (batch?.paths ?? []).forEach((path) => scheduleFileMutationRefresh(path));
    invalidatePendingEditOwners(threadId, batch?.paths);
    await get().refresh(threadId);
    return result;
  },
  setBaseline: async (threadId, path, content) => {
    await invokeCmd(CMD.EDIT_CHANGE_SET_BASELINE, {
      threadId,
      path,
      content,
      scopeToken: requireAccountScopeToken(),
    });
    invalidatePendingEditOwners(threadId, [path]);
    await get().refresh(threadId);
  },
}));

/** 对一个线程真正发一次改动列表 + 批次列表；只由 `drainRefresh` 调用，同一线程不会并发。 */
async function loadThread(threadId: string): Promise<void> {
  const generation = (generations.get(threadId) ?? 0) + 1;
  generations.set(threadId, generation);
  const [changes, batches] = await Promise.all([
    invokeCmd(CMD.EDIT_CHANGES_LIST, { threadId }),
    // 批次只是附加入口：读不到就当没有，不影响改动列表。
    invokeCmd(CMD.EDIT_BATCHES_LIST, { threadId }).catch(() => EMPTY_BATCHES),
  ]);
  // 旧响应不能盖掉新列表：登出重置后才返回的上一账号响应在这里丢弃。
  if (generations.get(threadId) !== generation) return;
  useEditChangesStore.setState((state) => ({
    changesByThread: { ...state.changesByThread, [threadId]: changes },
    batchesByThread: {
      ...state.batchesByThread,
      [threadId]: Array.isArray(batches) ? batches : EMPTY_BATCHES,
    },
  }));
}

export function editChangesFor(state: EditChangesState, threadId: string | null) {
  return threadId ? (state.changesByThread[threadId] ?? EMPTY) : EMPTY;
}

export function editBatchesFor(state: EditChangesState, threadId: string | null) {
  return threadId ? (state.batchesByThread[threadId] ?? EMPTY_BATCHES) : EMPTY_BATCHES;
}

/** 分隔符与盘符大小写不同的写法视为同一路径（编辑器与网关记录的写法可能不一致）。 */
function samePath(a: string, b: string): boolean {
  const norm = (p: string) =>
    p
      .replace(/\\/g, "/")
      .replace(/\/+$/, "")
      .replace(/^([a-z]):/i, (_, drive: string) => `${drive.toLowerCase()}:`);
  return norm(a) === norm(b);
}

/** 本对话对 `path` 的改动记录（编辑器按它决定对照基线与保留 / 撤销）。 */
export function editChangeForPath(
  state: EditChangesState,
  threadId: string | null,
  path: string,
): EditChange | undefined {
  return editChangesFor(state, threadId).find((change) => samePath(change.path, path));
}
