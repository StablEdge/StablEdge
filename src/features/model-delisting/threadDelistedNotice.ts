/**
 * 对话的模型被下架时，在该对话输入框上方提示一句（按 thread 记，账号作用域持久化：重启应用后仍在，
 * 直到用户点关闭或在输入框里重新选了模型才消失）。
 *
 * 写入方：`modelStore.loadModels` 刷新目录后（`refreshModelMemory`），把钉在已下架模型上的对话、以及
 * 「最近使用」默认值本身下架（草稿对话用 `NEW_THREAD_DRAFT_KEY`）报进来。落点按统一回退顺序算
 * （后继 → 同名 → 对话兜底模型 → 兜底链，见 `modelFallbackOrder`）；都没有时 `to` 为空串，
 * 提示改成「请换一个」并就地给出选择器。用户在输入框里选了模型（`ModelSelector`）或点关闭时消失。
 */
import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";
import { NEW_THREAD_DRAFT_KEY } from "../chat/draft/constants";
import { isDelistedModelKey } from "../../stores/modelCatalog";
import { PERSIST_KEY } from "../../platform/storage";
import { onScopedStorageChange, scopedPersistStorage } from "../../platform/scopedStorage";

/** 最多同时记多少条对话的提示；超出时丢最早报进来的（对话删掉后留下的记录也靠它收敛）。 */
export const THREAD_DELISTED_NOTICE_MAX_ENTRIES = 200;

export interface ThreadModelFallback {
  /** 已下架的原模型 key。 */
  from: string;
  /** 自动改用的模型 key；空串 = 没有可接替的模型，等用户自己选。 */
  to: string;
}

interface ThreadDelistedNoticeState {
  byThread: Record<string, ThreadModelFallback>;
  report: (entries: Record<string, ThreadModelFallback>) => void;
  dismiss: (threadId: string) => void;
}

function capEntries(
  byThread: Record<string, ThreadModelFallback>,
): Record<string, ThreadModelFallback> {
  const entries = Object.entries(byThread);
  if (entries.length <= THREAD_DELISTED_NOTICE_MAX_ENTRIES) return byThread;
  return Object.fromEntries(entries.slice(entries.length - THREAD_DELISTED_NOTICE_MAX_ENTRIES));
}

export const useThreadDelistedNoticeStore = create<ThreadDelistedNoticeState>()(
  persist(
    (set) => ({
      byThread: {},
      report: (entries) => {
        if (Object.keys(entries).length === 0) return;
        set((state) => {
          // 重新报进来的移到末尾，裁剪时按「最早报进来」丢。
          const kept = Object.fromEntries(
            Object.entries(state.byThread).filter(([threadId]) => !(threadId in entries)),
          );
          return { byThread: capEntries({ ...kept, ...entries }) };
        });
      },
      dismiss: (threadId) =>
        set((state) => {
          if (!(threadId in state.byThread)) return {};
          const { [threadId]: _dismissed, ...rest } = state.byThread;
          return { byThread: rest };
        }),
    }),
    {
      name: PERSIST_KEY.THREAD_DELISTED_NOTICE_V1,
      storage: createJSONStorage(() => scopedPersistStorage),
      partialize: (state) => ({ byThread: state.byThread }),
    },
  ),
);

// 多窗口共用一份：别的窗口关掉提示后重读，避免下一次写入把它写回来。
onScopedStorageChange(PERSIST_KEY.THREAD_DELISTED_NOTICE_V1, () => {
  void useThreadDelistedNoticeStore.persist.rehydrate();
});

/** 输入框所在对话的提示键：草稿对话（还没有 threadId）共用一个键。 */
export function delistedNoticeKey(threadId: string | null | undefined): string {
  return threadId || NEW_THREAD_DRAFT_KEY;
}

/** 提示键 → 选模型时要写的 thread（草稿键对应「最近使用」默认值，即 `null`）。 */
export function threadIdOfNoticeKey(noticeKey: string): string | null {
  return noticeKey === NEW_THREAD_DRAFT_KEY ? null : noticeKey;
}

/**
 * 目录刷新后上报：`threads` 是钉在已下架模型上的对话（threadId → {原 key, 落点}）；`previousDefault`
 * 本身下架时草稿对话也提示一句，落点是新的默认值 `nextDefault`（仍等于原 key 表示没有落点）。
 * 没有落点的默认值只在它刚从目录里消失时报（`previousModels` 还列着它，或还没有上一份目录）。
 */
export function reportDelistedThreadModels(
  threads: Record<string, ThreadModelFallback>,
  previousDefault: string,
  nextDefault: string,
  models: readonly { key: string }[],
  previousModels: readonly { key: string }[] = [],
): void {
  const entries: Record<string, ThreadModelFallback> = { ...threads };
  if (isDelistedModelKey(models, previousDefault)) {
    const from = previousDefault.trim();
    const to = nextDefault === from ? "" : nextDefault;
    const justDelisted =
      previousModels.length === 0 || previousModels.some((model) => model.key === from);
    if (to || justDelisted) entries[NEW_THREAD_DRAFT_KEY] = { from, to };
  }
  useThreadDelistedNoticeStore.getState().report(entries);
}
