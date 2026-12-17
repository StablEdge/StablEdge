import { create } from "zustand";
import { useChatStore } from "../../../stores/chatStore";
import {
  registerTabsSnapshotExtras,
  writeConversationTabs,
  type CapsuleRecord,
  type CapsuleRecords,
} from "../../../stores/chatTabsPersistence";

/**
 * 标签栏胶囊状态（按主对话 id）：是否展开、关闭胶囊时开着的从对话标签。
 * 跟随对话标签快照 v2 一起落盘，不单独占持久化键。
 */
interface CapsuleState {
  records: CapsuleRecords;
  hydrate: (records: CapsuleRecords) => void;
  setExpanded: (masterId: string, expanded: boolean) => void;
  rememberOpenSlaves: (masterId: string, slaveIds: readonly string[]) => void;
  takeOpenSlaves: (masterId: string) => string[];
  forget: (masterId: string) => void;
}

function patch(records: CapsuleRecords, masterId: string, next: CapsuleRecord): CapsuleRecords {
  const merged = { ...records[masterId], ...next };
  if (!merged.expanded && !merged.openSlaves?.length) {
    const { [masterId]: _removed, ...rest } = records;
    return rest;
  }
  return { ...records, [masterId]: merged };
}

export const useCapsuleStore = create<CapsuleState>()((set, get) => ({
  records: {},
  hydrate: (records) => set({ records }),
  setExpanded: (masterId, expanded) =>
    set((state) => ({ records: patch(state.records, masterId, { expanded }) })),
  rememberOpenSlaves: (masterId, slaveIds) =>
    set((state) => ({
      records: patch(state.records, masterId, { openSlaves: [...slaveIds] }),
    })),
  takeOpenSlaves: (masterId) => {
    const ids = get().records[masterId]?.openSlaves ?? [];
    if (ids.length > 0) {
      set((state) => ({ records: patch(state.records, masterId, { openSlaves: [] }) }));
    }
    return ids;
  },
  forget: (masterId) =>
    set((state) => {
      if (!state.records[masterId]) return state;
      const { [masterId]: _removed, ...rest } = state.records;
      return { records: rest };
    }),
}));

registerTabsSnapshotExtras({
  capture: () => useCapsuleStore.getState().records,
  hydrate: (records) => useCapsuleStore.getState().hydrate(records),
});

useCapsuleStore.subscribe((state, previous) => {
  if (state.records !== previous.records) writeConversationTabs(useChatStore.getState());
});
