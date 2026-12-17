/**
 * 预览上的编号圆点跟着输入框里的注释 chip 走：chip 被删掉（点 ×、退格、发送后清空）后，
 * 对应编号的圆点也去掉。
 *
 * 每个圆点记着写进了哪个对话；只有那个对话的输入框还挂着、里面却已没有同文件同编号的 chip
 * 时才去掉（输入框没挂载时无从判断，保留）。输入框刚挂载时草稿可能还没还原，所以那时
 * 只重挂观察器、不对账，等它的 DOM 变化再对。
 */
import { useEffect } from "react";
import { allComposerRoots, composerRootOf, subscribeComposerRoots } from "../../chat/composerRoots";
import { composerAnnotations } from "./composerAnnotations";
import { useHtmlAnnotationStore } from "./htmlAnnotationStore";

const OBSERVE_OPTIONS: MutationObserverInit = { childList: true, subtree: true };

/** 去掉 chip 已不在其对话输入框里的圆点。 */
export function reconcilePinsWithComposers(): void {
  const store = useHtmlAnnotationStore.getState();
  const chipIds = new Map<string, Set<string>>();
  const idsIn = (threadId: string) => {
    let ids = chipIds.get(threadId);
    if (!ids) {
      ids = new Set(composerAnnotations(threadId).map((a) => `${a.id}:${a.file}`));
      chipIds.set(threadId, ids);
    }
    return ids;
  };
  for (const [file, pins] of Object.entries(store.pins)) {
    const gone = pins.filter(
      (pin) =>
        composerRootOf(pin.threadId) !== null && !idsIn(pin.threadId).has(`${pin.id}:${file}`),
    );
    if (gone.length > 0) store.removePins(file, new Set(gone.map((pin) => pin.id)));
  }
}

export function useChipRemovalSync(): void {
  useEffect(() => {
    const observer = new MutationObserver(reconcilePinsWithComposers);
    const attach = () => {
      observer.disconnect();
      for (const root of allComposerRoots()) observer.observe(root, OBSERVE_OPTIONS);
    };
    attach();
    // 预览刚挂上时补对一次：卸载期间删掉的 chip，其圆点也要去掉。
    reconcilePinsWithComposers();
    const unsubscribe = subscribeComposerRoots(attach);
    return () => {
      unsubscribe();
      observer.disconnect();
    };
  }, []);
}
