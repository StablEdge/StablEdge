import { startAgentStream } from "../../api/agent/startAgentStream";
import type {
  ImageAttachment,
  PendingCacheBoundary,
  SendMessageOptions,
} from "../../entities/chat/types";
import { extractSkillRuntimeState } from "../../entities/chat/skillRuntime";
import { toModeSignature, UI_MODE_FOCUS } from "../../entities/chat/modeTiers";
import { pluginOriginWire } from "../../entities/chat/pluginOrigin";
import { activatedPluginIdsForSend } from "../../features/chat/capability-mention/ref/capabilitySend";
import { capabilityWire } from "../../features/chat/capability-mention/ref/capabilityRef";
import {
  powerPackSendFields,
  withPackPluginIds,
} from "../../features/chat/power-pack/send/packWire";
import { useThreadSafetyStore } from "../threadSafetyStore";
import { useFocusStore } from "../../features/focus/focusStore";
import { taskBuilderRequestFields } from "../../features/task/chat/chatTaskDraft";
import { rememberRetryableTurn } from "../../features/chat/errors/turnRetryRegistry";
import { CMD } from "../../platform/commands";
import { invokeCmd } from "../../platform/invoke";
import { logger } from "../../platform/log";
import { scheduleSave } from "../chatPersistence";
import { buildHistoryFromSegmentsDetailed, resolveTrimCacheEpoch } from "../historyBuilder";
import { attachStreamListener } from "./streamRecovery";
import type { ChatGet, ChatSet } from "./actionTypes";
import { createSendConfirmation, watchStreamRegistration } from "./sendConfirmation";
import { failLocalTurn, handleSendFailure } from "./sendFailure";
import { getRequestContextWindow } from "./sendContext";
import { historyTailTurnId, latestTodos, openFilesForSend } from "./sendWorkspaceContext";
import { isAuthorizedModelKey, resolveThreadModelKey, useModelStore } from "../modelStore";
import { modelGateErrorDetail } from "./sendModelGate";
import { audienceWire } from "./sendAudienceWire";
import { referenceWire } from "./sendReferenceWire";
import {
  captureAccountScopeToken,
  currentAccountScopeGeneration,
  isCurrentAccountScopeGeneration,
} from "../../platform/accountScope";

interface DispatchContext {
  set: ChatSet;
  get: ChatGet;
  tid: string;
  streamId: string;
  assistantTurnId: string;
  userTurnId: string;
  /** 本轮用户段 id：Host 登记本轮流后随 `onUserSegmentSaved` 回传。 */
  userSegmentId: string;
  message: SendMessageOptions;
  normalizedImageAttachments: ImageAttachment[];
  pendingModeBoundary?: PendingCacheBoundary;
  wireChatMode: "chat" | "agent" | "plan";
  harness: boolean;
  taskBuilder: boolean;
}

/**
 * 发出本轮。`message.onUserSegmentSaved(userSegmentId)` 在 Host 登记本轮流后才回调（见
 * `sendConfirmation`），注册前失败走 `onRejected`。
 */
export function dispatchAgentMessage(context: DispatchContext): void {
  const generation = currentAccountScopeGeneration();
  const scopeToken = captureAccountScopeToken();
  const confirmation = createSendConfirmation(context.message, context.userSegmentId);
  if (!scopeToken) {
    logger.warn("[send] 当前账号作用域不可用，拒绝启动 Agent");
    confirmation.reject();
    return;
  }
  rememberRetryableTurn(context);
  const {
    set,
    get,
    tid,
    streamId,
    assistantTurnId,
    userTurnId,
    message,
    normalizedImageAttachments,
    pendingModeBoundary,
    wireChatMode,
    harness,
    taskBuilder,
  } = context;
  const turn = { set, get, tid, streamId, userTurnId, assistantTurnId };
  const {
    content,
    modelKey: _modelKey,
    explicitSkills,
    explicitCapabilities,
    explicitPacks,
    chatMode = "agent",
    planContext,
    enableThinking = true,
    reasoningEffort,
    pluginBindings,
    resume = false,
    harnessResume,
    compactOnly = false,
    systemOrigin,
    questionAnswers,
  } = message;
  // 主动压缩轮不调主模型，不能吃掉只生效一次的插件启用、安全确认与专注上报，留给下一条真消息。
  const consumeOnce = !taskBuilder && !compactOnly;
  const modelState = useModelStore.getState();
  const requestedModelKey =
    typeof _modelKey === "string"
      ? _modelKey.trim()
      : resolveThreadModelKey(modelState, tid).trim();
  if (!isAuthorizedModelKey(modelState.models, requestedModelKey)) {
    // 正常已由 sendActions 的闸门拦下；这里兜底时同样区分「目录未就绪」与「没有这个模型」。
    const detail = modelGateErrorDetail(requestedModelKey, modelState.catalogStatus);
    failLocalTurn(turn, detail, confirmation);
    scheduleSave(tid, get().segmentsByThread[tid] || []);
    return;
  }
  void (async () => {
    await attachStreamListener(
      { thread_id: tid, stream_id: streamId, assistant_turn_id: assistantTurnId },
      set,
      get,
      confirmation.confirm,
    );
    if (!isCurrentAccountScopeGeneration(generation)) return confirmation.reject();
    let stopWatching = (): void => undefined;
    try {
      // 当前轮 user/assistant 占位 segment 已写入 store；history 只应含已完成轮次。
      // 若把本轮 user 也编进 history，sidecar 的 _build_messages 会再 append 一次
      // current，导致 wire 上出现两条相同 user（双倍 input tokens）。
      const existingHistorySegments = (get().segmentsByThread[tid] || []).filter(
        (segment) => segment.turnId !== assistantTurnId && segment.turnId !== userTurnId,
      );
      const skillRuntimeState = extractSkillRuntimeState(existingHistorySegments);
      // 预算必须按即将请求的模型窗口推导，不能沿用上一轮 thread usage。
      const currentThread = get().threads.find((thread) => thread.id === tid);
      const recoverableBoundary = currentThread?.cacheBoundaryPending;
      const recoveredHistoryBoundary =
        recoverableBoundary && recoverableBoundary.reason !== "mode_switch"
          ? recoverableBoundary
          : undefined;
      const historyResult = buildHistoryFromSegmentsDetailed(
        existingHistorySegments,
        getRequestContextWindow(requestedModelKey),
      );
      const historyTrimFingerprint = historyResult.trimFingerprint;
      const trimEpoch = resolveTrimCacheEpoch(
        currentThread?.cacheEpoch ?? 1,
        currentThread?.historyTrimFingerprint ?? "",
        historyTrimFingerprint,
      );
      const cacheEpoch = pendingModeBoundary
        ? pendingModeBoundary.baseCacheEpoch
        : Math.max(1, currentThread?.cacheEpoch ?? trimEpoch.cacheEpoch);
      if (trimEpoch.boundaryChanged) {
        set((s) => ({
          threads: s.threads.map((thread) =>
            thread.id === tid
              ? {
                  ...thread,
                  historyTrimFingerprint,
                }
              : thread,
          ),
        }));
        try {
          await invokeCmd(CMD.THREAD_UPDATE, {
            request: {
              id: tid,
              historyTrimFingerprint,
            },
            scopeToken,
          });
          if (!isCurrentAccountScopeGeneration(generation)) return confirmation.reject();
        } catch {
          set((s) => ({
            threads: s.threads.map((thread) =>
              thread.id === tid
                ? {
                    ...thread,
                    cacheEpoch: currentThread?.cacheEpoch ?? 1,
                    historyTrimFingerprint: currentThread?.historyTrimFingerprint ?? "",
                  }
                : thread,
            ),
          }));
          logger.warn(`[send] history trim epoch 持久化失败 epoch=${cacheEpoch}`);
          throw new Error("无法安全持久化上下文缓存阶段，请重试发送");
        }
        logger.info(
          pendingModeBoundary
            ? `[send] 模式边界复用基准 epoch=${cacheEpoch}，记录 history trim dropped_turns=${historyResult.droppedTurns}`
            : `[send] history trim 等待 Coordinator 推进，base_epoch=${cacheEpoch} dropped_turns=${historyResult.droppedTurns}`,
        );
      }
      // 功力包按最新清单展开，只并进这一轮；包里的插件不写入对话点亮集合。
      const packs = consumeOnce
        ? await powerPackSendFields(explicitPacks, explicitSkills, explicitCapabilities)
        : null;
      const sendSkills = packs?.explicitSkills ?? explicitSkills;
      stopWatching = watchStreamRegistration(
        streamId,
        confirmation,
        Boolean(message.onUserSegmentSaved),
      );
      await startAgentStream({
        message: content,
        system_origin: systemOrigin,
        unattended: message.unattended || undefined,
        unattended_profile: message.unattended ? message.unattendedProfile : undefined,
        schedule_run_id: message.unattended ? message.scheduleRunId : undefined,
        question_answers: questionAnswers?.length ? questionAnswers : undefined,
        resume,
        harness_resume: Boolean(harnessResume),
        compact_only: compactOnly || undefined,
        harness_plan_id: harnessResume?.planId,
        harness_revision: harnessResume?.revision,
        thread_id: tid,
        stream_id: streamId,
        assistant_turn_id: assistantTurnId,
        history: historyResult.history,
        cache_epoch: cacheEpoch,
        previous_structure_fingerprint: currentThread?.structureFingerprint || undefined,
        previous_scope_fingerprint: currentThread?.scopeFingerprint || undefined,
        previous_model_config_fingerprint: currentThread?.modelConfigFingerprint || undefined,
        model_key: requestedModelKey,
        explicit_skills: sendSkills?.length ? sendSkills : undefined,
        skill_runtime_state: skillRuntimeState.length ? skillRuntimeState : undefined,
        image_attachments:
          normalizedImageAttachments.length > 0 ? normalizedImageAttachments : undefined,
        chat_mode: wireChatMode,
        harness: harnessResume ? true : harness,
        mode_signature: pendingModeBoundary?.modeSignature ?? toModeSignature(chatMode),
        mode_boundary: pendingModeBoundary ? true : undefined,
        history_boundary:
          trimEpoch.boundaryChanged || Boolean(recoveredHistoryBoundary) ? true : undefined,
        usage_segment_id: pendingModeBoundary?.usageSegmentId,
        plan_context: planContext || undefined,
        ...referenceWire(message),
        enable_thinking: enableThinking,
        reasoning_effort: reasoningEffort || undefined,
        plugin_bindings: pluginBindings,
        // 「/」点名的插件并入本对话点亮集合后一起签发；MCP / CLI 只随 explicit_capabilities 告知 sidecar。
        activated_plugin_ids: consumeOnce
          ? withPackPluginIds(activatedPluginIdsForSend(tid, explicitCapabilities), packs)
          : undefined,
        explicit_capabilities: capabilityWire(packs?.explicitCapabilities ?? explicitCapabilities),
        explicit_packs: packs?.packs.length ? packs.packs : undefined,
        // 仅作参考：宿主按自己的安全档状态填写（手机安全档契约 §7.1）。
        safety_confirmation: consumeOnce
          ? useThreadSafetyStore.getState().requestValue(tid)
          : undefined,
        ...(taskBuilder
          ? await taskBuilderRequestFields(existingHistorySegments, requestedModelKey)
          : {}),
        focus:
          chatMode === UI_MODE_FOCUS && !compactOnly
            ? useFocusStore.getState().consumeForSend(tid)
            : undefined,
        ...audienceWire(message),
        ...pluginOriginWire(message.pluginOrigin),
        ...(taskBuilder
          ? {}
          : {
              todos: latestTodos(existingHistorySegments),
              open_files: openFilesForSend(),
              history_tail_turn_id: historyTailTurnId(existingHistorySegments),
            }),
      });
      // 命令只在流结束后返回；走到这里还没确认（没有首帧，如注册前被取消）也算已登记过。
      confirmation.confirm();
    } catch (err) {
      await handleSendFailure(turn, err, confirmation, harnessResume, generation);
    } finally {
      stopWatching();
    }
  })();
}
