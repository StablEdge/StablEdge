/**
 * 聊天输入区的发送链路（从 `useComposerHandlers` 拆出，体量治理）。
 *
 * - `handleSend`：附件复制 → 序列化 editable → 组装 send payload → 发送或入队 → 清空输入；
 * - `handleSubmitKey`：回车判定的接线。Enter 发送；Ctrl/⌘+Enter 空闲时与 Enter 一样，
 *   生成中排队后立即静默插话（0046）。菜单导航、chip 退格仍由 `useComposerHandlers` 先处理。
 */
import { useCallback, useRef } from "react";
import type React from "react";
import { logger } from "../../platform/log";
import {
  serializeEditable,
  extractSkillNamesFromEditable,
  extractCodeReferences,
  extractOfficeReferences,
  extractMentionNamesFromEditable,
  type AttachedFile,
} from "./chatInput";
import { modelImageAttachmentsOf } from "./modelImageAttachments";
import { grantAttachmentPaths } from "./attachmentGrants";
import { prepareHtmlAnnotationSend } from "../../features/editor/html-annotations/prepareSend";
import { wrapQuoteMarker } from "./messageText";
import { useChatStore, type UiChatMode } from "../../stores/chatStore";
import { withPluginBindings } from "../../features/plugin-workspace/agentBindings";
import type { QueuedSendOptions } from "../../stores/queuedMessageStore";
import { useComposerSendGate } from "./useComposerSendGate";
import { TEAM_SHARE } from "../../flavor/teamShare";
import { hasSubmitModifier, isSubmitEnter } from "../../features/chat/composer/composerKeys";
import { liveAttachedFiles } from "../../features/chat/composer/composerPayload";
import { markComposerSubmitted } from "../../features/chat/draft/draftLoss";
import { capabilitySendOptions } from "../../features/chat/capability-mention/ref/capabilityChip";

type SendMessage = ReturnType<typeof useChatStore.getState>["sendMessage"];

export interface UseComposerSubmitParams {
  threadId?: string | null;
  editableRef: React.RefObject<HTMLDivElement | null>;
  composingRef: React.RefObject<boolean>;
  quotedText: string;
  setQuotedText: React.Dispatch<React.SetStateAction<string>>;
  setRawText: React.Dispatch<React.SetStateAction<string>>;
  attachedFiles: AttachedFile[];
  setAttachedFiles: React.Dispatch<React.SetStateAction<AttachedFile[]>>;
  isStreaming: boolean;
  isCopyingFiles: boolean;
  inferenceBlocked?: boolean;
  /**
   * 可恢复的模型门禁（目录过期 / 所选模型已下线）：发送时先调用它刷新目录，
   * 拿到可用模型就按新模型发出，返回 null 则不发送（提示由调用方负责）。
   */
  recoverModel?: () => Promise<{ modelKey: string; effort: string | null } | null>;
  setIsCopyingFiles: (value: boolean) => void;
  sendMessage: SendMessage;
  /**
   * 提供时，回答进行中按回车改为排进预发送队列，而不是被拦下。`steerNow` 为 true（Ctrl/⌘+Enter）
   * 时入队后立即静默插话。
   */
  onQueue?: (options: QueuedSendOptions, steerNow?: boolean) => void;
  selectedModelKey: string;
  selectedEffort: string | null;
  chatMode: UiChatMode;
  enableThinking: boolean;
}

export function useComposerSubmit({
  threadId,
  editableRef,
  composingRef,
  quotedText,
  setQuotedText,
  setRawText,
  attachedFiles,
  setAttachedFiles,
  isStreaming,
  isCopyingFiles,
  inferenceBlocked = false,
  recoverModel,
  setIsCopyingFiles,
  sendMessage,
  onQueue,
  selectedModelKey,
  selectedEffort,
  chatMode,
  enableThinking,
}: UseComposerSubmitParams) {
  const recoveringModelRef = useRef(false);
  const passSendGate = useComposerSendGate({
    threadId,
    isStreaming,
    isCopyingFiles,
    inferenceBlocked,
    onQueue,
  });

  /** `steerNow`：生成中按 Ctrl/⌘+Enter，排队后立即插话；空闲时与普通发送无异。 */
  const sendFromComposer = useCallback(
    async (steerNow: boolean) => {
      const el = editableRef.current;
      if (!el) return;
      // 键盘删除（Delete、选区删除、剪切、覆盖输入）与 Ctrl+Z 撤销粘贴只动 DOM chip，
      // 不经过 attachedFiles；以编辑区里仍存在的 chip 为准，已删掉的附件不再随消息发送。
      const liveFiles = liveAttachedFiles(el, attachedFiles);
      const text = serializeEditable(el).trim();
      const hasPayload = Boolean(text || quotedText.trim() || liveFiles.length > 0);
      if (!hasPayload) return;
      const queueing = await passSendGate(liveFiles);
      if (queueing === null) return;
      let modelKey = selectedModelKey;
      let effort = selectedEffort;
      if (recoverModel) {
        if (recoveringModelRef.current) return;
        recoveringModelRef.current = true;
        const recovered = await recoverModel().finally(() => {
          recoveringModelRef.current = false;
        });
        if (!recovered) {
          logger.warn(`[send] 刷新模型目录后仍无可用模型 thread=${threadId ?? "<draft>"}`);
          return;
        }
        modelKey = recovered.modelKey;
        effort = recovered.effort;
      }

      // 就地编辑：附件以原始绝对路径发给 agent，发送前为其所在目录申请会话授权。
      await grantAttachmentPaths(liveFiles, setIsCopyingFiles);

      // 注释截图按整条消息的实际字节截断：装不下的从 chip 里去掉，正文标记不留悬空路径。
      const { text: finalText, images: imageAttachments } = await prepareHtmlAnnotationSend(
        el,
        modelImageAttachmentsOf(liveFiles),
        serializeEditable,
      );
      const contentToSend = `${wrapQuoteMarker(quotedText)}${finalText}`.trim();
      const skills = extractSkillNamesFromEditable(el);
      // @ 到的名字只留作本地标记（排队插话 / 子代理判定、编辑回填）；带 uuid 的 @ 同事由团队版补上。
      const mentionNames = extractMentionNamesFromEditable(el);
      const codeReferences = extractCodeReferences(el);
      const officeReferences = extractOfficeReferences(el);

      const options: QueuedSendOptions = {
        threadId,
        content: contentToSend,
        modelKey,
        explicitSkills: skills.length > 0 ? skills : undefined,
        imageAttachments: imageAttachments.length > 0 ? imageAttachments : undefined,
        chatMode,
        mentionUsers: mentionNames.length > 0 ? mentionNames : undefined,
        ...TEAM_SHARE.mentionColleagueOptions(el),
        ...capabilitySendOptions(el),
        codeReferences: codeReferences.length > 0 ? codeReferences : undefined,
        officeReferences: officeReferences.length > 0 ? officeReferences : undefined,
        enableThinking,
        reasoningEffort: effort || undefined,
      };
      if (queueing) onQueue?.(options, steerNow);
      // 直接发送进 outbox：送达确认前失败时原文留在「未发出」条，不随清空的输入框丢掉。
      else sendMessage(withPluginBindings({ ...options, outbox: true }));
      markComposerSubmitted(el); // 发出去的清空不算丢字，不进最近草稿（Q-286-11）
      el.innerHTML = "";
      setRawText("");
      setQuotedText("");
      attachedFiles.forEach((f) => {
        if (f.thumbnailUrl && f.thumbnailUrl.startsWith("blob:"))
          URL.revokeObjectURL(f.thumbnailUrl);
      });
      setAttachedFiles([]);
    },
    [
      passSendGate,
      threadId,
      recoverModel,
      sendMessage,
      onQueue,
      selectedModelKey,
      selectedEffort,
      quotedText,
      attachedFiles,
      chatMode,
      enableThinking,
      setIsCopyingFiles,
      setAttachedFiles,
      editableRef,
      setRawText,
      setQuotedText,
    ],
  );
  const handleSend = useCallback(() => sendFromComposer(false), [sendFromComposer]);

  /** 是发送回车就接管（preventDefault 并发送）并返回 true；否则不动事件、返回 false。 */
  const handleSubmitKey = useCallback(
    (e: React.KeyboardEvent<HTMLDivElement>) => {
      if (!isSubmitEnter(e, composingRef)) return false;
      e.preventDefault();
      // Ctrl/⌘+Enter：空闲时与 Enter 一样发送；生成中排队后立即插话（0046）。
      void sendFromComposer(hasSubmitModifier(e));
      return true;
    },
    [composingRef, sendFromComposer],
  );

  return { handleSend, handleSubmitKey };
}
