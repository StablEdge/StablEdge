import { startAgentStream } from "../../../api/agent/startAgentStream";
import type { ChatSegment } from "../../../entities/chat/types";
import { tTasks } from "../../../i18n/t";
import { CMD } from "../../../platform/commands";
import { invokeCmd } from "../../../platform/invoke";
import { resolveModelEffort, useModelStore } from "../../../stores/modelStore";
import {
  currentAccountScopeGeneration,
  isCurrentAccountScopeGeneration,
} from "../../../platform/accountScope";
import { createSegment, getNextSeqNo } from "../../../stores/renderTurns";
import { TASK_BUILDER_REQUEST_TIMEOUT_SECS, TASK_BUILDER_STREAM_SUFFIX } from "../constants";
import { requestTaskBuilderStreamAttention } from "./taskBuilderConversations";
import {
  buildTaskBuilderHistory,
  ensureTaskBuilderThread,
  saveTaskBuilderSegments,
} from "./taskBuilderPersistence";
import { buildTaskBuilderAgentRequest } from "./taskBuilderRequest";
import type {
  TaskBuilderGet,
  TaskBuilderSet,
  TaskBuilderStoreState,
} from "./taskBuilderStoreTypes";
import { createStreamLocalState, listenTaskBuilderStream } from "./taskBuilderStream";
import { createBuilderStreamContext } from "./taskBuilderStreamContext";

type SendActions = Pick<
  TaskBuilderStoreState,
  "send" | "abort" | "submitQuestion" | "submitApproval"
>;

export const createSendActions = (set: TaskBuilderSet, get: TaskBuilderGet): SendActions => ({
  send: async (taskId, title, prompt, graph) => {
    const generation = currentAccountScopeGeneration();
    if (!prompt.trim() || get().streaming) return;
    const configuredModelKey = get().modelKey.trim();
    const authorizedModels = useModelStore.getState().models;
    if (
      !configuredModelKey ||
      configuredModelKey === "auto" ||
      !authorizedModels.some((model) => model.key === configuredModelKey)
    ) {
      set({ error: tTasks("runner.modelRequired") });
      return;
    }
    await get().hydrate(taskId, title);
    if (!isCurrentAccountScopeGeneration(generation)) return;
    const sameTask = get().activeTaskId === taskId;
    const threadId = (sameTask ? get().threadId : null) ?? get().activeThreadByTask[taskId];
    if (!threadId) return;
    await ensureTaskBuilderThread(threadId, title);
    if (!isCurrentAccountScopeGeneration(generation)) return;
    const streamId = `${threadId}-${Date.now().toString(36)}${TASK_BUILDER_STREAM_SUFFIX}`;
    const turnBase = `builder-turn-${Date.now().toString(36)}`;
    const userTurnId = `${turnBase}-user`;
    const assistantTurnId = `${turnBase}-assistant`;
    const createdAt = Date.now();
    const previousSegments = sameTask ? get().segments : [];
    const nextSeq = getNextSeqNo(previousSegments);
    const segments: ChatSegment[] = [
      ...previousSegments,
      {
        ...createSegment(threadId, userTurnId, nextSeq, "user", "user", prompt.trim()),
        createdAt,
      },
      {
        ...createSegment(
          threadId,
          assistantTurnId,
          nextSeq + 1,
          "assistant",
          "assistant_final",
          "",
        ),
        createdAt: createdAt + 1,
      },
    ];
    let latestSegments = segments;
    set({
      threadId,
      activeTaskId: taskId,
      hydratedTaskId: taskId,
      streamId,
      streaming: true,
      streamingThreadId: threadId,
      streamingTurnId: assistantTurnId,
      error: null,
      pendingQuestion: null,
      pendingApproval: null,
      ...(sameTask ? {} : { lastRun: null, testRunCount: 0 }),
      segments,
    });
    set((state) => ({
      conversationsByTask: {
        ...state.conversationsByTask,
        [taskId]: (state.conversationsByTask[taskId] ?? []).map((item) =>
          item.id === threadId
            ? {
                ...item,
                title:
                  previousSegments.length === 0
                    ? prompt.trim().replace(/\s+/g, " ").slice(0, 24)
                    : item.title,
                updatedAt: Date.now(),
              }
            : item,
        ),
      },
    }));
    saveTaskBuilderSegments(threadId, segments, false);

    const streamLocal = createStreamLocalState();
    const streamContext = createBuilderStreamContext(
      threadId,
      assistantTurnId,
      () => latestSegments,
      (next) => {
        if (!isCurrentAccountScopeGeneration(generation)) return;
        latestSegments = next;
        saveTaskBuilderSegments(threadId, next, true);
        if (get().threadId === threadId) set({ segments: next });
      },
      (tid, segs) => {
        if (isCurrentAccountScopeGeneration(generation)) {
          saveTaskBuilderSegments(tid, segs, true);
        }
      },
    );

    let settle: (error: string | null) => void = () => {};
    const finished = new Promise<string | null>((resolve) => {
      settle = resolve;
    });
    const unlisten = await listenTaskBuilderStream({
      streamId,
      streamContext: () => (get().streamId === streamId ? streamContext : null),
      streamLocal: () => streamLocal,
      operationHandler: () => (get().streamId === streamId ? get().operationHandler : null),
      setError: (error) => {
        if (isCurrentAccountScopeGeneration(generation) && get().streamId === streamId) {
          set({ error });
        }
      },
      setQuestion: (pendingQuestion) => {
        if (isCurrentAccountScopeGeneration(generation) && get().streamId === streamId) {
          set({ pendingQuestion });
        }
      },
      setApproval: (pendingApproval) => {
        if (isCurrentAccountScopeGeneration(generation) && get().streamId === streamId) {
          set({ pendingApproval });
        }
      },
      requestAttention: () => {
        requestTaskBuilderStreamAttention(get(), streamId, taskId, threadId, latestSegments);
      },
      settle,
    });
    if (!isCurrentAccountScopeGeneration(generation)) {
      unlisten();
      return;
    }

    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const timeout = new Promise<string>((resolve) => {
        timer = setTimeout(
          () => resolve(tTasks("builder.errorTimeout")),
          TASK_BUILDER_REQUEST_TIMEOUT_SECS * 1000,
        );
      });
      const builderState = get();
      const modelState = useModelStore.getState();
      await startAgentStream(
        await buildTaskBuilderAgentRequest({
          prompt: prompt.trim(),
          threadId,
          streamId,
          taskId,
          graph,
          history: buildTaskBuilderHistory(previousSegments),
          modelKey: builderState.modelKey,
          enableThinking: builderState.enableThinking,
          reasoningEffort:
            resolveModelEffort(
              modelState.models,
              builderState.modelKey,
              builderState.effortByModel,
            ) ?? undefined,
          shellPolicy: builderState.shellPolicy,
        }),
      );
      const error = await Promise.race([finished, timeout]);
      if (error && isCurrentAccountScopeGeneration(generation) && get().streamId === streamId) {
        set({ error });
      }
    } catch (error) {
      if (isCurrentAccountScopeGeneration(generation) && get().streamId === streamId) {
        set({
          error: error instanceof Error ? error.message : String(error),
        });
      }
    } finally {
      if (timer) clearTimeout(timer);
      unlisten();
      if (isCurrentAccountScopeGeneration(generation)) {
        saveTaskBuilderSegments(threadId, latestSegments, false);
      }
      if (isCurrentAccountScopeGeneration(generation) && get().streamId === streamId) {
        set({
          streaming: false,
          streamingThreadId: null,
          streamId: null,
          streamingTurnId: null,
        });
      }
    }
  },

  abort: async () => {
    const streamId = get().streamId;
    if (streamId) await invokeCmd(CMD.AGENT_ABORT_STREAM, { streamId });
  },

  submitQuestion: async (answer) => {
    const question = get().pendingQuestion;
    if (!question) return;
    const result = await invokeCmd(CMD.AGENT_SUBMIT_QUESTION_ANSWER, {
      questionId: question.questionId,
      answer,
    });
    if ((result as { success?: boolean } | null)?.success !== false) {
      set({ pendingQuestion: null });
    }
  },

  submitApproval: async (approved, scope = "once") => {
    const approval = get().pendingApproval;
    if (!approval) return;
    // 与对话页 `submitToolApproval` 同一套契约：卡上点的是哪一档就报哪一档，是否记账由 sidecar 按请求时定下的
    // allow_session_wide / turn_wide_allowed 裁决（always 档点不出放行，也记不上）。
    await invokeCmd(CMD.AGENT_SUBMIT_TOOL_APPROVAL, {
      approvalId: approval.approvalId,
      approved,
      toolName: approval.toolName,
      sessionWide: approved && scope !== "once",
      sessionScope: scope === "turn" ? "turn" : "category",
    });
    set({ pendingApproval: null });
  },
});
