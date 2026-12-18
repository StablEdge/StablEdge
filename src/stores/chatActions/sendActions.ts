/**
 * Chat store 的发送 / 流式 actions（多流并行版）。
 *
 * 每条 `sendMessage` 注册一个**按 stream_id 过滤**的独立监听器，登记到模块级
 * `_streamUnlistenByStream` 表；多个 thread 可同时流式、互不干扰。切换标签 /
 * 左栏不再 abort 任何流（见 `threadActions`），`stopStreaming(threadId)` 按
 * thread 精确取消其对应的后端流。
 */
import { invokeCmd } from "../../platform/invoke";
import { CMD } from "../../platform/commands";
import { logger } from "../../platform/log";
import type { ChatState } from "../chatState";
import { adoptDraftInto, draftThreadPatch, pendingNewThreadReady } from "./draftAdoption";
import { toWireChatMode } from "../../entities/chat/modeTiers";
import { isSubagentThreadId } from "../../entities/chat/types";
import {
  isPlainTextSend,
  sendToSubagent,
  subagentDialogMode,
} from "../../features/subagent-dialog/subagentDialog";
import { sortSegments, getNextSeqNo, createSegment } from "../renderTurns";
import { normalizeImageAttachments } from "../historyBuilder";
import { saveThreadNow } from "../chatPersistence";
import { isThreadHydrated } from "../chatHydrationGate";
import { sortThreadsForSidebar } from "./threadList";
import {
  claimThreadTitleGeneration,
  fallbackThreadTitle,
  generateThreadTitleFromFirstMessage,
  shouldAutoNameThread,
} from "./threadTitle";
import { createChatScopedId } from "../chatIds";
import { withThreadStreaming } from "./streamingState";
import { threadStatusPatch } from "../streamHandlers/streamStatus";
import type { ChatGet, ChatSet } from "./actionTypes";
import { dispatchAgentMessage } from "./sendDispatch";
import { needsLongTextOffload, offloadLongText } from "./longTextOffload";
import { pendingThreadWorkspaceRebind } from "./threadWorkspaceAction";
import { createSendControlActions } from "./sendControlActions";
import { commitStagedModeSwitch } from "./threadModeAction";
import {
  holdOrRejectBusySend,
  rejectProgrammaticSendWithoutThread,
  rejectSend,
} from "./sendRejection";
import { createDabErrorDetail } from "../../entities/errors";
import { withErrorNotice } from "../../features/chat/errors/errorNoticeFactory";
import { resolveThreadModelKey, useModelStore } from "../modelStore";
import { gateSendModel } from "./sendModelGate";
import { THREAD_HYDRATION_ERROR_CODE } from "../../features/chat/render-window/pageContract";
import { dismissTurnNotices } from "../../features/chat/turnNotices";
import { outboxSettlement } from "../../features/chat/outbox/outboxSend";
import { capabilityRefOptionsOf, userSegmentMetadata } from "./userSegmentMetadata";
import { boundaryOf, firstPin, liteOptions, stagedModeDue, turnContext } from "./pluginOriginSend";
import {
  captureAccountScopeToken,
  currentAccountScopeGeneration,
  isCurrentAccountScopeGeneration,
} from "../../platform/accountScope";

export { recoverHostActiveStreams, requestAbortStream } from "./streamRecovery";
export { getRequestContextWindow } from "./sendContext";

export type SendActionsSlice = Pick<ChatState, "sendMessage" | "stopStreaming" | "abandonHarness">;

export function createSendActions(set: ChatSet, get: ChatGet): SendActionsSlice {
  return {
    sendMessage: (options) => {
      if (options.isAbandoned?.()) return;
      const generation = currentAccountScopeGeneration();
      const scopeToken = captureAccountScopeToken();
      if (!scopeToken) return rejectSend(options, "warn", "[send] 当前账号作用域不可用，拒绝发送");
      if (rejectProgrammaticSendWithoutThread(options)) return;
      const {
        threadId: requestedThreadId,
        content,
        modelKey: _modelKey,
        explicitSkills,
        imageAttachments,
        chatMode = "agent",
        planContext,
        displayContent,
        modelContent,
        codeReferences,
        officeReferences,
        enableThinking = true,
        reasoningEffort,
        pluginBindings,
        resume = false,
        harnessResume,
        systemOrigin,
        compactOnly = false,
      } = liteOptions(options);
      // 子代理标签页：按它当前状态插话或续聊（不开主对话的流），其余只读。
      const subagentTid = requestedThreadId || get().activeThreadId;
      if (subagentTid && isSubagentThreadId(subagentTid)) {
        const meta = get().subagentTabs[subagentTid];
        if (!meta || !subagentDialogMode(meta) || !isPlainTextSend(options)) {
          return rejectSend(options, "warn", `[send] 子代理执行线程只读 thread=${subagentTid}`);
        }
        void sendToSubagent(meta, content, set).then((ok) => ok || options.onRejected?.());
        return;
      }
      const modelState = useModelStore.getState();
      // 未显式传 modelKey 时按**目标 thread** 解析，而不是当前全局选择——发送方
      // 与用户正看着的标签可能不是同一条对话。
      const requestedModelKey =
        typeof _modelKey === "string"
          ? _modelKey.trim()
          : resolveThreadModelKey(modelState, requestedThreadId || get().activeThreadId).trim();
      // 模型目录未就绪时先刷新再判断（冷启动补投的系统轮），见 sendModelGate。
      if (gateSendModel({ options, requestedModelKey, generation, set, get })) return;
      let threadId = requestedThreadId || get().activeThreadId;
      if (!threadId) {
        threadId = get().createThread(get().draftWorkspaceUuid);
        const created = threadId;
        // 草稿里的插件、安全档只跟着这条新对话走；安全档在落库后、首发前写入宿主。
        adoptDraftInto(created);
        // 草稿里选的档位跟着进新对话，不然新对话的视图会回到默认档。
        set((s) => draftThreadPatch(s, created));
      }
      const tid = threadId;
      // 草稿变成真实对话 / 首次发送：把本次实际使用的模型与思考开关钉到该 thread，
      // 后续标签隔离以此为准。已有记录则不动；插件来源的一轮不钉插件指定的模型（firstPin）。
      modelState.ensureThreadPinned(tid, firstPin(options, tid, requestedModelKey, enableThinking));
      if (holdOrRejectBusySend(tid, options, generation, get)) return;
      const pendingReady = pendingNewThreadReady(tid);
      if (pendingReady) {
        void pendingReady
          .then(() => {
            if (isCurrentAccountScopeGeneration(generation)) {
              get().sendMessage({ ...options, threadId: tid });
            }
          })
          .catch((error: unknown) =>
            rejectSend(options, "error", `[send] 新对话落库或安全档写入失败 thread=${tid}`, error),
          );
        return;
      }
      const pendingRebind = pendingThreadWorkspaceRebind(tid);
      if (pendingRebind) {
        void pendingRebind.then(() => {
          if (isCurrentAccountScopeGeneration(generation)) {
            get().sendMessage({ ...options, threadId: tid });
          }
        });
        return;
      }
      const ensureThreadHydrated = get().ensureThreadHydrated;
      const hydrated =
        Object.hasOwn(get().hydratedRevisionByThread ?? {}, tid) && isThreadHydrated(tid);
      if (!hydrated && typeof ensureThreadHydrated === "function") {
        void ensureThreadHydrated(tid)
          .then(() => {
            if (isCurrentAccountScopeGeneration(generation)) {
              get().sendMessage({ ...options, threadId: tid });
            }
          })
          .catch((error: unknown) => {
            if (!isCurrentAccountScopeGeneration(generation)) return;
            const detail = createDabErrorDetail(
              THREAD_HYDRATION_ERROR_CODE,
              error instanceof Error ? error.message : "完整对话加载失败，请重试",
              { retryable: true },
            );
            set((state) => ({
              errorNoticeByThread: withErrorNotice(state.errorNoticeByThread, {
                threadId: tid,
                detail,
              }),
            }));
            rejectSend(options, "error", `[send] 完整水合失败，已中止发送 thread=${tid}`, error);
          });
        return;
      }
      if (stagedModeDue(get(), tid, chatMode, options)) {
        void commitStagedModeSwitch(set, get, tid, chatMode).then((committed) => {
          if (!committed) options.onRejected?.();
          else if (isCurrentAccountScopeGeneration(generation)) {
            get().sendMessage({ ...options, threadId: tid });
          }
        });
        return;
      }

      // 只转存用户自己的正文；方案执行等带 displayContent 的内部消息正文另有用途，原样发送。
      if (
        modelContent === undefined &&
        displayContent === undefined &&
        !systemOrigin &&
        !resume &&
        !harnessResume &&
        !compactOnly &&
        needsLongTextOffload(content)
      ) {
        void offloadLongText(tid, content, scopeToken).then(
          (offloaded) => {
            if (isCurrentAccountScopeGeneration(generation)) {
              get().sendMessage({ ...options, threadId: tid, modelContent: offloaded });
            }
          },
          (error: unknown) => {
            logger.warn(`[send] 长文本转存失败，改为发送全文 thread=${tid}`, error);
            if (isCurrentAccountScopeGeneration(generation)) {
              get().sendMessage({ ...options, threadId: tid, modelContent: content });
            }
          },
        );
        return;
      }
      const offloadedContent = modelContent && modelContent !== content ? modelContent : undefined;

      // UI 档位 → wire 契约的唯一换算点："complex"（Agent Complex）映射
      // chat_mode="agent" + harness=true，"task" 映射 chat_mode="agent" +
      // task_builder=true，其余档位原样透传。
      const { chatMode: wireChatMode, harness, taskBuilder } = toWireChatMode(chatMode);
      if ((resume && harnessResume) || (compactOnly && (resume || harnessResume))) {
        return rejectSend(options, "error", `[send] 主动压缩与两种续跑互斥 thread=${tid}`);
      }
      if (harnessResume && (!harnessResume.resumable || harnessResume.lifecycle !== "active")) {
        return rejectSend(options, "error", `[send] Harness 快照不可恢复 thread=${tid}`);
      }
      // 三种都没有本轮用户消息、重跑沿用已有用户段：都不写用户段、不生成标题。
      const resumeLike = !!(resume || harnessResume || compactOnly || options.rerunUserSegment);

      let existingSegments = get().segmentsByThread[tid] || [];
      if (
        resume &&
        !existingSegments.some((segment) => segment.segType === "summary" && segment.content.trim())
      ) {
        return rejectSend(options, "error", `[send] 恢复请求缺少 summary thread=${tid}`);
      }
      if (harnessResume) {
        existingSegments = existingSegments.map((segment) => {
          const plan = segment.metadata?.plan as
            | { plan_id?: string; harnessResume?: typeof harnessResume }
            | undefined;
          if (segment.segType !== "plan" || plan?.plan_id !== harnessResume.planId) return segment;
          return {
            ...segment,
            metadata: {
              ...(segment.metadata || {}),
              plan: {
                ...plan,
                harnessResume: { ...harnessResume, interrupted: false },
              },
            },
          };
        });
      }
      const userTurnId = options.rerunUserSegment?.turnId ?? createChatScopedId("turn-user");
      const assistantTurnId = createChatScopedId("turn-assistant");
      const streamId = createChatScopedId("stream");
      const pendingBeforeSend = boundaryOf(get(), tid, options);
      const pendingModeBoundary = pendingBeforeSend
        ? {
            ...pendingBeforeSend,
            requestStreamId: streamId,
            persistingEpoch: undefined,
          }
        : undefined;
      if (pendingModeBoundary) {
        set((s) => {
          if (s.pendingModeBoundaryByThread[tid] !== pendingBeforeSend) return {};
          return {
            pendingModeBoundaryByThread: {
              ...s.pendingModeBoundaryByThread,
              [tid]: pendingModeBoundary,
            },
          };
        });
      }
      const startSeq = getNextSeqNo(existingSegments);
      // 选择/拖入/粘贴图片都已固化为 Host 管理目录中的绝对路径。这里只
      // 规范化并按用户顺序持久化描述，绝不把 base64 写入 segment。
      const normalizedImageAttachments = normalizeImageAttachments(imageAttachments);

      const userSegment = createSegment(
        tid,
        userTurnId,
        startSeq,
        "user",
        "user",
        displayContent || content,
        {
          metadata: {
            ...userSegmentMetadata(liteOptions(options), chatMode, normalizedImageAttachments),
            ...(offloadedContent ? { modelContent: offloadedContent } : {}),
          },
        },
      );
      const assistantFinalSegment = createSegment(
        tid,
        assistantTurnId,
        startSeq + (resumeLike ? 0 : 1),
        "assistant",
        "assistant_final",
        "",
        { metadata: { modelKey: requestedModelKey } },
      );

      const autoName = shouldAutoNameThread(resumeLike, existingSegments, get().threads, tid);
      const newTitle = autoName ? fallbackThreadTitle(content) : undefined;

      dismissTurnNotices(tid, options);
      set((s) => ({
        errorNoticeByThread: Object.fromEntries(
          Object.entries(s.errorNoticeByThread ?? {}).filter(([threadId]) => threadId !== tid),
        ),
        segmentsByThread: {
          ...s.segmentsByThread,
          [tid]: sortSegments([
            ...(harnessResume ? existingSegments : s.segmentsByThread[tid] || []),
            ...(resumeLike ? [] : [userSegment]),
            assistantFinalSegment,
          ]),
        },
        ...withThreadStreaming(s, tid, { turnId: assistantTurnId, streamId }),
        ...threadStatusPatch(s, tid, null),
        threads: sortThreadsForSidebar(
          s.threads.map((t) =>
            t.id === tid
              ? {
                  ...t,
                  updatedAt: Date.now(),
                  title: newTitle ?? t.title,
                }
              : t,
          ),
        ),
      }));

      if (newTitle) {
        invokeCmd(CMD.THREAD_UPDATE, {
          request: { id: tid, title: newTitle },
          scopeToken,
        }).catch(() => {});
      }
      if (autoName && claimThreadTitleGeneration(tid)) {
        // 命名必须与 agent 首轮并发：放到 microtask 中 fire-and-forget，避免进入
        // 下面 agent stream 的等待链，也不在当前同步发送阶段抢跑阻塞初始化。
        queueMicrotask(() => {
          void generateThreadTitleFromFirstMessage(content, tid).then((generatedTitle) => {
            if (!isCurrentAccountScopeGeneration(generation)) return;
            if (!generatedTitle) return;
            const current = get().threads.find((thread) => thread.id === tid);
            if (!current || current.title !== (newTitle ?? "")) return;
            set((s) => ({
              threads: sortThreadsForSidebar(
                s.threads.map((thread) =>
                  thread.id === tid
                    ? { ...thread, title: generatedTitle, updatedAt: Date.now() }
                    : thread,
                ),
              ),
            }));
            invokeCmd(CMD.THREAD_UPDATE, {
              request: { id: tid, title: generatedTitle },
              scopeToken,
            }).catch((error) => logger.warn("thread_update generated title failed:", error));
          });
        });
      }

      // user turn 写入后立即落盘，流式中刷新 / 崩溃也不丢；送达确认等 Host 登记流（sendDispatch）。
      saveThreadNow(tid, get().segmentsByThread[tid] || []);

      dispatchAgentMessage({
        set,
        get,
        tid,
        streamId,
        assistantTurnId,
        userTurnId,
        userSegmentId: options.rerunUserSegment?.id ?? userSegment.id,
        message: {
          content: offloadedContent ?? content,
          modelKey: requestedModelKey,
          explicitSkills,
          ...capabilityRefOptionsOf(options),
          imageAttachments,
          chatMode,
          planContext,
          displayContent,
          codeReferences,
          officeReferences,
          enableThinking,
          reasoningEffort,
          pluginBindings,
          resume,
          harnessResume,
          compactOnly,
          systemOrigin,
          questionAnswers: options.questionAnswers,
          ...outboxSettlement(tid, userSegment, options, resumeLike),
          ...turnContext(options),
        },
        normalizedImageAttachments,
        pendingModeBoundary,
        wireChatMode,
        harness,
        taskBuilder,
      });
    },

    ...createSendControlActions(set, get),
  };
}
