/**
 * 已发送用户气泡的编辑会话：点击判定（撤回回填 / 原位编辑）、编辑框挂载后的内容与光标、
 * 退出条件、确认提交（分支重发）。
 */
import type React from "react";
import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { useChatStore, type RenderTurn, type UiChatMode } from "../../stores/chatStore";
import { logger } from "../../platform/log";
import { isTurnWithdrawalPending } from "../../stores/turnWithdrawalStore";
import type { ChatSegment } from "../../entities/chat/types";
import { useChatAttachments } from "./useChatAttachments";
import {
  hydrateEditable,
  serializeEditable,
  type ChipHints,
  type FillInputHandler,
  chipHintsFromMetadata,
} from "./chatInput";
import { modelImageAttachmentsOf } from "./modelImageAttachments";
import {
  isComposingKey,
  isSubmitEnter,
  swallowImeConfirmEnter,
} from "../../features/chat/composer/composerKeys";
import { liveAttachedFiles } from "../../features/chat/composer/composerPayload";
import { bubbleResendReferences } from "./bubbleResendReferences";
import {
  editCaretTargetFromClick,
  flashCaretLine,
  placeCaretAtLineColumn,
  scrollCaretIntoView,
  type LineColumn,
} from "./bubbleCaret";
import { useBubbleEditDismiss } from "./bubbleEditDismiss";
import { prepareHtmlAnnotationSend } from "../../features/editor/html-annotations/prepareSend";

interface BubbleEditSessionOptions {
  turn: RenderTurn;
  threadId?: string | null;
  isThreadStreaming: boolean;
  onFillInput?: FillInputHandler;
  bubbleRef: React.RefObject<HTMLDivElement | null>;
  chatMode: UiChatMode;
  selectedModelKey: string;
  enableThinking: boolean;
  selectedEffort: string | null | undefined;
}

export function useBubbleEditSession({
  turn,
  threadId,
  isThreadStreaming,
  onFillInput,
  bubbleRef,
  chatMode,
  selectedModelKey,
  enableThinking,
  selectedEffort,
}: BubbleEditSessionOptions) {
  const [editing, setEditing] = useState(false);
  // 只有"能否发送"依赖输入内容：存是否非空，按键时值不变就不重渲染整个气泡。
  const [hasDraftText, setHasDraftText] = useState(false);
  const [checkingOutput, setCheckingOutput] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const editRef = useRef<HTMLDivElement>(null);
  const composingRef = useRef(false);
  const checkingRef = useRef(false);
  const submittingRef = useRef(false);
  const pendingEditRef = useRef<{
    sourceText: string;
    caretTarget: LineColumn | null;
    hints: ChipHints;
  } | null>(null);
  const syncEditDraft = useCallback(() => {
    const text = editRef.current ? serializeEditable(editRef.current) : "";
    setHasDraftText(text.trim().length > 0);
    return text;
  }, []);
  // 粘贴（截图 / 资源管理器复制的文件 / 引用）、拖入、选附件都与输入框同一套；
  // 编辑期间只接落在本气泡里的拖放。
  const attachments = useChatAttachments({
    threadId,
    editableRef: editRef,
    syncFromDom: syncEditDraft,
    active: editing,
    dropScopeRef: bubbleRef,
  });
  const { attachedFiles, setAttachedFiles } = attachments;
  // action 逐个用 selector 取（引用稳定），避免整 store 订阅带来的全量重渲染。
  const hasVisibleAiOutput = useChatStore((s) => s.hasVisibleAiOutput);
  const ensureThreadHydrated = useChatStore((s) => s.ensureThreadHydrated);
  const withdrawTurn = useChatStore((s) => s.withdrawTurn);
  const branchAndResend = useChatStore((s) => s.branchAndResend);
  const turnId = turn.turnId;
  const userText = turn.userText ?? "";
  /** 内存（完整片段或渲染页）里这一轮的用户片段；点击时读一次，不订阅。 */
  const userSegmentInMemory = useCallback(() => {
    const state = useChatStore.getState();
    const tid = threadId ?? state.activeThreadId;
    if (!tid) return undefined;
    const isThisUser = (seg: ChatSegment) => seg.turnId === turnId && seg.role === "user";
    return (
      state.segmentsByThread[tid]?.find(isThisUser) ??
      state.renderPagesByThread[tid]?.segments.find(isThisUser)
    );
  }, [threadId, turnId]);
  const isWithdrawingThread = useCallback(() => {
    const tid = threadId ?? useChatStore.getState().activeThreadId;
    return Boolean(tid && isTurnWithdrawalPending(tid));
  }, [threadId]);
  /** 发送时记下的技能 / 提及名；撤回会删掉片段，必须在撤回之前取。 */
  const chipHintsOfTurn = useCallback(
    () => chipHintsFromMetadata(userSegmentInMemory()?.metadata),
    [userSegmentInMemory],
  );

  const handleEditCancel = useCallback(() => {
    setEditing(false);
    setHasDraftText(false);
    setAttachedFiles([]);
  }, [setAttachedFiles]);

  /**
   * 已判定无回答：原文同步回填，撤回在后台确认停流、截断落盘（store 内同步隐去这一轮）。
   * 后台失败时 store 已恢复这一轮并提示，这里只留痕。
   */
  const withdrawNow = useCallback(
    (segment: ChatSegment | undefined) => {
      // 回填与撤回截掉的是同一份原文；找不到原文（store 侧撤回也会空转）就不回填，
      // 避免清掉草稿。
      if (segment?.content) {
        onFillInput?.(segment.content, chipHintsFromMetadata(segment.metadata));
      }
      void withdrawTurn(turnId, threadId).catch((error: unknown) =>
        logger.warn("Bubble edit: withdraw failed, turn restored", { threadId, turnId, error }),
      );
    },
    [onFillInput, threadId, turnId, withdrawTurn],
  );

  /**
   * 内存里找不到这一轮时才全量载入确认：列表按页渲染，没载入完时查不到后续回答，
   * 会把有回答的问题误判成"无人回答"而撤回（撤回会删掉这一轮之后的全部消息）。
   * 返回 true 表示已撤回，不再进编辑态。
   */
  const withdrawAfterHydration = useCallback(async (): Promise<boolean> => {
    checkingRef.current = true;
    setCheckingOutput(true);
    try {
      if (threadId) {
        try {
          await ensureThreadHydrated(threadId);
        } catch (error) {
          logger.warn("Bubble edit: hydration failed, entering edit mode", { threadId, error });
          return false;
        }
      }
      if (hasVisibleAiOutput(turnId, threadId)) return false;
      if (!isWithdrawingThread()) withdrawNow(userSegmentInMemory());
      return true;
    } finally {
      checkingRef.current = false;
      setCheckingOutput(false);
    }
  }, [
    ensureThreadHydrated,
    hasVisibleAiOutput,
    isWithdrawingThread,
    threadId,
    turnId,
    userSegmentInMemory,
    withdrawNow,
  ]);

  const handleEditClick = useCallback(
    async (event?: React.MouseEvent<HTMLDivElement>) => {
      if (checkingRef.current) return;
      const caretTarget = event ? editCaretTargetFromClick(event, userText) : null;
      // 已有回答的结论不会被更多历史推翻，直接进编辑；查不到这一轮不算"已有回答"。
      const answered = hasVisibleAiOutput(turnId, threadId, { assumeAnsweredWhenMissing: false });
      if (!answered) {
        // 同一对话已有撤回在途：不重复发起，也不进编辑态。
        if (isWithdrawingThread()) return;
        // 内存里已有这一轮（刚发送的最后一轮必在）：其后的回答也都在内存里，不必等载入。
        // 流式中也一样：还没有可见回答就撤回并取消本轮，原文立即回到输入框。
        const segment = userSegmentInMemory();
        if (segment) return withdrawNow(segment);
        if (await withdrawAfterHydration()) return;
      }
      pendingEditRef.current = { sourceText: userText, caretTarget, hints: chipHintsOfTurn() };
      setHasDraftText(userText.trim().length > 0);
      setAttachedFiles([]);
      setEditing(true);
    },
    [
      chipHintsOfTurn,
      hasVisibleAiOutput,
      isWithdrawingThread,
      setAttachedFiles,
      threadId,
      turnId,
      userSegmentInMemory,
      userText,
      withdrawAfterHydration,
      withdrawNow,
    ],
  );

  // 进入编辑可能要等历史载入（await 之后才 setEditing）：等编辑框真正挂上再填。
  useLayoutEffect(() => {
    const pending = pendingEditRef.current;
    const editable = editRef.current;
    if (!editing || !pending || !editable) return;
    pendingEditRef.current = null;
    // 把内联 marker 还原成 chip（文件 / 引用 / 技能 / 提及），而不是裸文本。
    const files = hydrateEditable(editable, pending.sourceText, pending.hints);
    if (files.length) setAttachedFiles(files);
    editable.focus();
    const sel = window.getSelection();
    let range: Range;
    if (pending.caretTarget) {
      range = placeCaretAtLineColumn(editable, pending.caretTarget);
    } else {
      range = document.createRange();
      range.selectNodeContents(editable);
      range.collapse(false);
    }
    sel?.removeAllRanges();
    sel?.addRange(range);
    if (pending.caretTarget) {
      scrollCaretIntoView(editable, range);
      // 等滚动落定后再量行位置，否则高亮条会画在滚动前的位置。
      requestAnimationFrame(() => flashCaretLine(editable, range));
    }
  }, [editing, setAttachedFiles]);

  useBubbleEditDismiss(editing, bubbleRef, handleEditCancel);

  const handleEditConfirm = useCallback(async () => {
    if (isThreadStreaming || submittingRef.current) return;
    const editable = editRef.current;
    if (!editable || !serializeEditable(editable).trim()) return;
    // 重发前半段（载入、取消在途、备份、截断）耗时且期间不算流式；不加锁时重复确认
    // 会对已被截掉的这一轮再发一次。
    submittingRef.current = true;
    setSubmitting(true);
    try {
      // 只发编辑框里仍在的 chip；目录即使名字像图片也不发成图片。
      const files = liveAttachedFiles(editable, attachedFiles).filter((f) => !f.isDirectory);
      // 注释截图按实际字节截断（装不下的从 chip 里去掉），再序列化正文。
      const { text: newText, images } = await prepareHtmlAnnotationSend(
        editable,
        modelImageAttachmentsOf(files),
        serializeEditable,
      );
      await branchAndResend(turnId, newText, {
        threadId,
        modelKey: selectedModelKey,
        chatMode,
        ...bubbleResendReferences(editable),
        imageAttachments: images.length > 0 ? images : undefined,
        enableThinking,
        reasoningEffort: selectedEffort || undefined,
      });
      setEditing(false);
      setHasDraftText(false);
      setAttachedFiles([]);
    } catch (error) {
      // 编辑框保留，用户可直接重试。
      logger.warn("Bubble edit: branch resend failed", { threadId, turnId, error });
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  }, [
    attachedFiles,
    branchAndResend,
    chatMode,
    enableThinking,
    isThreadStreaming,
    selectedEffort,
    selectedModelKey,
    setAttachedFiles,
    threadId,
    turnId,
  ]);

  const handleEditKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      if (isComposingKey(e, composingRef)) {
        // macOS 输入法确认选词的 Enter 不吞掉会在 contentEditable 里多插一个换行（§51）。
        swallowImeConfirmEnter(e, composingRef);
        return;
      }
      if (isSubmitEnter(e, composingRef)) {
        e.preventDefault();
        void handleEditConfirm();
      }
      if (e.key === "Escape") {
        e.preventDefault();
        handleEditCancel();
      }
    },
    [handleEditCancel, handleEditConfirm],
  );

  const handleRemoveFile = useCallback(
    (id: string) => setAttachedFiles((prev) => prev.filter((file) => file.id !== id)),
    [setAttachedFiles],
  );

  return {
    editing,
    checkingOutput,
    submitting,
    canSend:
      (hasDraftText || attachedFiles.length > 0) && !attachments.isCopyingFiles && !submitting,
    editRef,
    composingRef,
    attachments,
    syncEditDraft,
    handleEditClick,
    handleEditConfirm,
    handleEditKeyDown,
    handleRemoveFile,
  };
}
