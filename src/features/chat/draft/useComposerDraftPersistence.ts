import { useEffect, useLayoutEffect, useRef, type Dispatch, type SetStateAction } from "react";
import {
  FILE_ATTR,
  chipHintsFromEditable,
  hydrateEditable,
  serializeEditable,
  SKILL_TOKEN_PREFIX,
  type AttachedFile,
} from "../../../components/Chat/chatInput";
import {
  composerDraftKey,
  readComposerDraftEntry,
  writeComposerDraft,
  type ComposerDraft,
} from "./composerDraftStorage";
import { COMPOSER_DRAFT_FLUSH_EVENT, COMPOSER_DRAFT_SAVE_DEBOUNCE_MS } from "./constants";
import { readComposerSnapshot, stashComposerSnapshot } from "./composerDraftStore";
import { restoreDraftThumbnails } from "./restoreDraftThumbnails";
import { useDraftLossGuard } from "./useDraftLossGuard";

export interface ComposerDraftPersistenceOptions {
  enabled: boolean;
  threadId: string | null | undefined;
  editableRef: React.RefObject<HTMLDivElement | null>;
  rawText: string;
  quotedText: string;
  setQuotedText: Dispatch<SetStateAction<string>>;
  setAttachedFiles: Dispatch<SetStateAction<AttachedFile[]>>;
  syncFromDom: () => string;
}

/** 落盘用的一份草稿：原文里没有 `#`（技能 chip 的存储前缀）/ `@` 就不可能有 chip，省掉一次 DOM 查询。 */
function draftOf(el: HTMLElement | null, text: string, quotedText: string): ComposerDraft {
  const mayHaveChips = text.includes(SKILL_TOKEN_PREFIX) || text.includes("@");
  const hints = el && mayHaveChips ? chipHintsFromEditable(el) : undefined;
  return { text, ...(hints ? { hints } : {}), ...(quotedText ? { quotedText } : {}) };
}

/**
 * 输入框草稿防抖落盘，下次打开同一对话时还原（应用崩溃 / 强退也不丢）。
 *
 * 写入内容取 `rawText`（即 `syncFromDom` 刚序列化好的原文），不再每次重新序列化 DOM——
 * 长文本下那是每个键一次全量遍历。只有 `rawText` 为空时才看 DOM：挂载那一帧 `rawText` 仍是
 * 初始空串，若按它写会在还原之后又把存着的草稿删掉（此时 DOM 很小，序列化不费事）。
 *
 * 另外每次变化都不防抖地记进内存里的 `composerDraftStore`（含引用），后台标签因保活上限被卸载、
 * 再切回来时优先从那里还原，没有才读落盘草稿。
 *
 * Q-286-3：引用一并落盘；还原的图片附件补回缩略图；退出 / 立即落盘事件按编辑区当前内容写，
 * 不只写防抖中的那一份——粘贴附件落盘拿到路径时靠它把路径立刻记下。
 *
 * Q-286-11：一次拿掉一大段时旧原文先进「最近草稿」环并弹可恢复提示，见 `useDraftLossGuard`。
 */
export function useComposerDraftPersistence({
  enabled,
  threadId,
  editableRef,
  rawText,
  quotedText,
  setQuotedText,
  setAttachedFiles,
  syncFromDom,
}: ComposerDraftPersistenceOptions): void {
  const key = composerDraftKey(threadId);
  const pendingRef = useRef<ComposerDraft | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const restoredKeyRef = useRef<string | null>(null);
  const quoteRef = useRef(quotedText);
  const guardLoss = useDraftLossGuard({
    enabled,
    draftKey: key,
    editableRef,
    setAttachedFiles,
    syncFromDom,
  });

  useLayoutEffect(() => {
    const el = editableRef.current;
    // 每个对话只还原一次：用户清空输入后依赖变化重跑，不能把草稿又填回去。
    if (!enabled || !el || restoredKeyRef.current === key) return;
    restoredKeyRef.current = key;
    if (serializeEditable(el).trim()) return;
    const saved = readComposerSnapshot(key) ?? readComposerDraftEntry(key);
    const quote = saved.quotedText;
    if (quote) setQuotedText((current) => current || quote);
    if (!saved.text) return;
    const files = hydrateEditable(el, saved.text, saved.hints);
    // 还没存盘完成的粘贴图（无路径）无法重新发送，连同 chip 一起丢弃。
    for (const file of files) {
      if (!file.path) el.querySelector(`[${FILE_ATTR}="${file.id}"]`)?.remove();
    }
    const live = files.filter((file) => file.path);
    if (live.length) setAttachedFiles(live);
    syncFromDom();
    void restoreDraftThumbnails(el, live, setAttachedFiles);
  }, [editableRef, enabled, key, setAttachedFiles, setQuotedText, syncFromDom]);

  useEffect(() => {
    if (!enabled) return;
    const takePending = () => {
      if (timerRef.current) clearTimeout(timerRef.current);
      timerRef.current = null;
      const pending = pendingRef.current;
      pendingRef.current = null;
      return pending;
    };
    // 事件触发时编辑区仍是本对话的：按当前内容写（附件 chip 刚换上的路径也在内）。
    const flushNow = () => {
      const pending = takePending();
      const el = editableRef.current;
      const draft = el?.isConnected
        ? draftOf(el, serializeEditable(el), quoteRef.current)
        : pending;
      if (draft !== null) writeComposerDraft(key, draft);
    };
    window.addEventListener("pagehide", flushNow);
    window.addEventListener("beforeunload", flushNow);
    window.addEventListener(COMPOSER_DRAFT_FLUSH_EVENT, flushNow);
    return () => {
      window.removeEventListener("pagehide", flushNow);
      window.removeEventListener("beforeunload", flushNow);
      window.removeEventListener(COMPOSER_DRAFT_FLUSH_EVENT, flushNow);
      // 卸载 / 切对话时编辑区可能已是别的内容，只写防抖中那一份。
      const pending = takePending();
      if (pending !== null) writeComposerDraft(key, pending);
    };
  }, [editableRef, enabled, key]);

  useEffect(() => {
    if (!enabled) return;
    quoteRef.current = quotedText;
    const el = editableRef.current;
    const text = rawText.trim() || !el ? rawText : serializeEditable(el);
    const draft = draftOf(el, text, quotedText);
    // 先比内存副本里的上一份再覆盖它：这是丢字前最后一份带 hints 的原文。
    guardLoss(readComposerSnapshot(key), draft);
    stashComposerSnapshot(key, { ...draft, quotedText });
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = null;
    if (!text.trim() && !quotedText.trim()) {
      // 清空 / 已发送：立即删除，免得刚发出去就退出、下次又把已发送的内容还原回来。
      pendingRef.current = null;
      writeComposerDraft(key, "");
      return;
    }
    pendingRef.current = draft;
    timerRef.current = setTimeout(() => {
      timerRef.current = null;
      pendingRef.current = null;
      writeComposerDraft(key, draft);
    }, COMPOSER_DRAFT_SAVE_DEBOUNCE_MS);
  }, [editableRef, enabled, guardLoss, key, quotedText, rawText]);
}
