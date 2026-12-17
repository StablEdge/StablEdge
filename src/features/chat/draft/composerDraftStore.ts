import { create } from "zustand";
// 只取纯数据的 ChipHints：从叶子模块取，经 chatInput 桶会拖进 chip 工厂并绕回 chatStore 成环。
import { compactChipHints, type ChipHints } from "../../../components/Chat/chatInput/chipHints";
import { currentAccountScopeGeneration } from "../../../platform/accountScope";

/**
 * 输入框草稿的内存副本，让「有草稿」的后台标签也能卸载（长对话内存优化，用户 11-18 拍板）。
 *
 * 挂着的输入框每次变化都把正文（含 chip 原文）、chip hints 和引用记到这里，不防抖；卸载后重新
 * 挂载时先从这里还原，没有才读 localStorage 里的落盘草稿。和落盘草稿的区别：
 * - 立即生效，不受防抖影响；
 * - 不受落盘的字符上限限制（引用自 Q-286-3 起两边都存）；
 * - 只在内存里，应用退出就没了，崩溃兜底仍靠落盘草稿。
 * 键带账号代次，切换账号后旧账号的草稿不会被新账号的输入框读到。
 */
export interface ComposerSnapshot {
  text: string;
  hints?: ChipHints;
  quotedText: string;
}

interface ComposerDraftState {
  byKey: Record<string, ComposerSnapshot>;
  /** 记下一条草稿；正文和引用都为空时删掉。 */
  stash: (draftKey: string, snapshot: ComposerSnapshot) => void;
  /** 整条挪到另一个键下；目标已有草稿或来源为空时什么都不动（同 `moveComposerDraft`）。 */
  move: (fromKey: string, toKey: string) => void;
  /** 删掉一条（对话被删除时）。 */
  drop: (draftKey: string) => void;
}

function scopedKey(draftKey: string): string {
  return `${currentAccountScopeGeneration()}:${draftKey}`;
}

function isBlank(snapshot: ComposerSnapshot): boolean {
  return !snapshot.text.trim() && !snapshot.quotedText.trim();
}

/** 只留非空的 hints 列表，没有就不带这个字段（同落盘草稿）。 */
function normalized(snapshot: ComposerSnapshot): ComposerSnapshot {
  const hints = compactChipHints(snapshot.hints);
  const { text, quotedText } = snapshot;
  return hints ? { text, hints, quotedText } : { text, quotedText };
}

function sameSnapshot(a: ComposerSnapshot | undefined, b: ComposerSnapshot): boolean {
  return (
    a !== undefined &&
    a.text === b.text &&
    a.quotedText === b.quotedText &&
    JSON.stringify(a.hints ?? null) === JSON.stringify(b.hints ?? null)
  );
}

function without(
  byKey: Record<string, ComposerSnapshot>,
  key: string,
): Record<string, ComposerSnapshot> {
  const { [key]: _removed, ...rest } = byKey;
  return rest;
}

export const useComposerDraftStore = create<ComposerDraftState>()((set) => ({
  byKey: {},
  stash: (draftKey, snapshot) =>
    set((state) => {
      const key = scopedKey(draftKey);
      if (isBlank(snapshot)) return key in state.byKey ? { byKey: without(state.byKey, key) } : {};
      const next = normalized(snapshot);
      if (sameSnapshot(state.byKey[key], next)) return {};
      return { byKey: { ...state.byKey, [key]: next } };
    }),
  move: (fromKey, toKey) =>
    set((state) => {
      const from = scopedKey(fromKey);
      const to = scopedKey(toKey);
      const entry = state.byKey[from];
      if (!entry || from === to || to in state.byKey) return {};
      return { byKey: { ...without(state.byKey, from), [to]: entry } };
    }),
  drop: (draftKey) =>
    set((state) => {
      const key = scopedKey(draftKey);
      return key in state.byKey ? { byKey: without(state.byKey, key) } : {};
    }),
}));

/** 当前账号下这条草稿的内存副本；没有时返回 undefined。 */
export function readComposerSnapshot(draftKey: string): ComposerSnapshot | undefined {
  return useComposerDraftStore.getState().byKey[scopedKey(draftKey)];
}

export function stashComposerSnapshot(draftKey: string, snapshot: ComposerSnapshot): void {
  useComposerDraftStore.getState().stash(draftKey, snapshot);
}

export function moveComposerSnapshot(fromKey: string, toKey: string): void {
  useComposerDraftStore.getState().move(fromKey, toKey);
}

export function dropComposerSnapshot(draftKey: string): void {
  useComposerDraftStore.getState().drop(draftKey);
}
