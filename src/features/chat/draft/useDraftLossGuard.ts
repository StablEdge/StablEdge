/**
 * 输入框丢字兜底（Q-286-11）：一次操作从输入框拿掉至少 `DRAFT_LOSS_MIN_CHARS` 字时，先把旧原文存进
 * 这个对话的「最近草稿」环，再弹「已替换 N 字 · 恢复」。右键菜单「恢复最近草稿」走同一个恢复动作。
 *
 * 由 `useComposerDraftPersistence` 在每次原文变化、写内存副本之前调 `check(上一份, 这一份)`——上一份
 * 就是内存副本里的那份，带着当时的 chip hints，不必为此再查一次 DOM。
 *
 * 不算丢字：发送后清空（`markComposerSubmitted`）、撤销 / 重做（编辑区 `input` 事件的
 * `historyUndo` / `historyRedo`）、恢复动作本身。切对话、还原草稿是从空到有，量出来就是 0。
 */
import { useCallback, useEffect, useRef, type Dispatch, type SetStateAction } from "react";
import {
  FILE_ATTR,
  chipHintsFromEditable,
  hydrateEditable,
  serializeEditable,
  type AttachedFile,
} from "../../../components/Chat/chatInput";
import type { ChipHints } from "../../../components/Chat/chatInput/chipHints";
import { tChat } from "../../../i18n/t";
import { showUndoToast } from "../../../shared/ui/undoToastStore";
import { pasteNodesAtCaret } from "../composer/pasteUndo";
import { selectRange } from "../composer/textOffsets";
import {
  COMPOSER_DRAFT_FLUSH_EVENT,
  DRAFT_LOSS_MIN_CHARS,
  DRAFT_LOSS_SIGNAL_TTL_MS,
  DRAFT_LOSS_TOAST_MS,
  DRAFT_LOSS_TOAST_TEST_ID,
} from "./constants";
import { listDraftVersions, pushDraftVersion, type DraftVersion } from "./draftHistoryStorage";
import { measureDraftLoss, registerRecentDrafts, takeSubmitted, type DraftLoss } from "./draftLoss";
import { restoreDraftThumbnails } from "./restoreDraftThumbnails";

const HISTORY_INPUT_PREFIX = "history";
const RESTORE_ACTION_KEY = "restore";

interface DraftText {
  text: string;
  hints?: ChipHints;
}

export interface DraftLossGuardOptions {
  enabled: boolean;
  draftKey: string;
  editableRef: React.RefObject<HTMLDivElement | null>;
  setAttachedFiles: Dispatch<SetStateAction<AttachedFile[]>>;
  syncFromDom: () => string;
}

/** 一版原文变成可插回编辑区的节点；还没落盘的粘贴附件（无路径）连同 chip 丢掉。 */
function hydrateVersion(version: DraftVersion): { nodes: Node[]; files: AttachedFile[] } {
  const holder = document.createElement("div");
  const files = hydrateEditable(holder, version.text, version.hints);
  for (const file of files) {
    if (!file.path) holder.querySelector(`[${FILE_ATTR}="${file.id}"]`)?.remove();
  }
  return { nodes: Array.from(holder.childNodes), files: files.filter((file) => file.path) };
}

function lossMessage(loss: DraftLoss): string {
  const key = loss.inserted ? "draftHistory.replaced" : "draftHistory.deleted";
  return tChat(key, { count: loss.removed });
}

export function useDraftLossGuard({
  enabled,
  draftKey,
  editableRef,
  setAttachedFiles,
  syncFromDom,
}: DraftLossGuardOptions): (previous: DraftText | undefined, next: DraftText) => void {
  const historyInputAtRef = useRef(0);
  /**
   * 恢复动作开始的时刻：紧接着那次变化是它自己造成的，不再弹提示。在放回之前记下——
   * insertHTML 触发的 input 事件可能先一步把原文写进状态。
   */
  const restoringAtRef = useRef(0);

  useEffect(() => {
    const el = editableRef.current;
    if (!enabled || !el) return;
    const onInput = (event: Event) => {
      // 旧环境的 InputEvent 可能没有 inputType，按字符串比对不抛错。
      const type = event instanceof InputEvent ? String(event.inputType) : "";
      if (type.startsWith(HISTORY_INPUT_PREFIX)) historyInputAtRef.current = Date.now();
    };
    el.addEventListener("input", onInput);
    return () => el.removeEventListener("input", onInput);
  }, [editableRef, enabled]);

  /** 放回一版：当前内容先存一版；放回本身是一步撤销，Ctrl+Z 能回到恢复前。 */
  const restore = useCallback(
    (version: DraftVersion) => {
      const el = editableRef.current;
      if (!el?.isConnected) return;
      const current = serializeEditable(el);
      if (current.trim()) {
        pushDraftVersion(draftKey, {
          text: current,
          hints: chipHintsFromEditable(el),
          savedAt: Date.now(),
        });
      }
      const { nodes, files } = hydrateVersion(version);
      restoringAtRef.current = Date.now();
      const all = document.createRange();
      all.selectNodeContents(el);
      selectRange(all);
      pasteNodesAtCaret(el, nodes);
      if (files.length > 0) {
        const ids = new Set(files.map((file) => file.id));
        setAttachedFiles((prev) => [...prev.filter((file) => !ids.has(file.id)), ...files]);
        void restoreDraftThumbnails(el, files, setAttachedFiles);
      }
      syncFromDom();
      window.dispatchEvent(new Event(COMPOSER_DRAFT_FLUSH_EVENT));
    },
    [draftKey, editableRef, setAttachedFiles, syncFromDom],
  );

  useEffect(() => {
    const el = editableRef.current;
    if (!enabled || !el) return;
    return registerRecentDrafts(el, () => ({ versions: listDraftVersions(draftKey), restore }));
  }, [draftKey, editableRef, enabled, restore]);

  return useCallback(
    (previous: DraftText | undefined, next: DraftText) => {
      const el = editableRef.current;
      // 原文没变（只是引用变了、依赖重跑）时不消耗发送 / 撤销记号。
      if (!enabled || !el || !previous || previous.text === next.text) return;
      const now = Date.now();
      const viaHistory = now - historyInputAtRef.current <= DRAFT_LOSS_SIGNAL_TTL_MS;
      historyInputAtRef.current = 0;
      const restored = now - restoringAtRef.current <= DRAFT_LOSS_SIGNAL_TTL_MS;
      restoringAtRef.current = 0;
      if (takeSubmitted(el, now) || viaHistory || restored) return;
      const loss = measureDraftLoss(previous.text, next.text);
      if (loss.removed < DRAFT_LOSS_MIN_CHARS) return;
      const version: DraftVersion = { text: previous.text, savedAt: now };
      if (previous.hints) version.hints = previous.hints;
      pushDraftVersion(draftKey, version);
      showUndoToast({
        message: lossMessage(loss),
        actions: [
          {
            key: RESTORE_ACTION_KEY,
            label: tChat("draftHistory.restore"),
            onSelect: () => restore(version),
          },
        ],
        durationMs: DRAFT_LOSS_TOAST_MS,
        testId: DRAFT_LOSS_TOAST_TEST_ID,
      });
    },
    [draftKey, editableRef, enabled, restore],
  );
}
