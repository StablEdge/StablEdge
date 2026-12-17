/**
 * P7-2 抽出：Chat store 的 HITL（human-in-the-loop）动作。
 *
 * 包括：工具审批（`tool_permission`）与提问回答（`ask_question`）的提交。
 * 两者共性是先 IPC 提交、再回填 segment metadata，让 UI 立刻反映已处理。
 */
import { invokeCmd } from "../../platform/invoke";
import { CMD } from "../../platform/commands";
import { logger } from "../../platform/log";
import { takeApprovalEdits } from "../../features/chat/approval-edits/approvalEdits";
import { mcpEditsSurviveDeny } from "../../features/abilities/mcp/chat/mcpEdits";
import {
  approvalNotificationTag,
  questionNotificationTag,
  retractPendingCardNotification,
} from "../../features/desktop-notification/pendingCardNotifications";
import { settleCardAnswer } from "../../features/chat/master-slave/question/cardSettled";
import {
  APPROVAL_NOT_PENDING,
  EXPIRED_REASON_METADATA_KEY,
  asApprovalEndedReason,
} from "../../entities/chat/approvalExpiry";
import { scheduleSave } from "../chatPersistence";
import type { ChatState } from "../chatState";
import type { ChatSegment } from "../../entities/chat/types";

type Set = (partial: Partial<ChatState> | ((s: ChatState) => Partial<ChatState>)) => void;
type Get = () => ChatState;

export type HitlActionsSlice = Pick<
  ChatState,
  "submitToolApproval" | "submitQuestionAnswer" | "expireApproval"
>;

const STATUS_PENDING = "pending";
const STATUS_EXPIRED = "expired";

function isApprovalSegment(seg: ChatSegment, approvalId: string): boolean {
  return seg.segType === "tool_permission" && seg.metadata?.approvalId === approvalId;
}

function findThreadIdByMetadata(
  state: ChatState,
  segType: "tool_permission" | "ask_question",
  key: "approvalId" | "questionId",
  value: string,
): string | null {
  const candidates = new Set([
    ...Object.keys(state.segmentsByThread),
    ...Object.keys(state.renderPagesByThread),
  ]);
  for (const threadId of candidates) {
    const segments =
      state.segmentsByThread[threadId] ?? state.renderPagesByThread[threadId]?.segments ?? [];
    if (segments.some((seg) => seg.segType === segType && seg.metadata?.[key] === value)) {
      return threadId;
    }
  }
  return null;
}

export function createHitlActions(set: Set, get: Get): HitlActionsSlice {
  return {
    submitToolApproval: async (approvalId, approved, toolName, scope = "once", threadId) => {
      const initialState = get();
      const tid =
        threadId ||
        findThreadIdByMetadata(initialState, "tool_permission", "approvalId", approvalId) ||
        initialState.activeThreadId;
      if (!tid) return;
      try {
        await get().ensureThreadHydrated(tid);
      } catch (error) {
        logger.error("Tool approval blocked because history hydration failed:", error);
        return;
      }
      // 与 `submitQuestionAnswer` 同一条契约：审批也存在 sidecar 进程内存里，超时或
      // sidecar 重启后 `/tool-approval` 仍回 200 但 `success: false`。这里比提问更不能
      // 忽略——照旧写 approved 会让工具卡片打上 ✓，用户以为放行已生效。
      let accepted: boolean;
      // 卡已不在等待时 sidecar 带回原因（超时 / 流已结束），存进段里给失效卡说明。
      let expiredReason: string | undefined;
      // 卡上改过的参数只随批准回传；拒绝时也要取走，免得残留。MCP 卡的决定与备注例外，
      // 拒绝也要带上。
      const edits = takeApprovalEdits(approvalId);
      const sendEdits = !!edits && (approved || mcpEditsSurviveDeny(edits));
      try {
        const result = await invokeCmd(CMD.AGENT_SUBMIT_TOOL_APPROVAL, {
          approvalId,
          approved,
          toolName,
          sessionWide: scope !== "once",
          sessionScope: scope === "turn" ? "turn" : "category",
          ...(sendEdits ? { edits } : {}),
        });
        const reply = result as { success?: boolean; code?: string; reason?: string } | null;
        accepted = reply?.success !== false;
        if (!accepted && reply?.code === APPROVAL_NOT_PENDING) {
          expiredReason = asApprovalEndedReason(reply.reason);
        }
      } catch (e) {
        logger.error("Failed to submit tool approval:", e);
        accepted = false;
      }
      set((s) => {
        const segs = s.segmentsByThread[tid] || [];
        return {
          segmentsByThread: {
            ...s.segmentsByThread,
            [tid]: segs.map((seg) => {
              // 合卡（Q-286）：提交途中同组已在别处落定、`tool_permission_settled` 先把卡收起了，
              // 这时 sidecar 回「不在等待」，保留那个结局，不改成失效。
              const settledElsewhere =
                !accepted && (seg.metadata?.status ?? STATUS_PENDING) !== STATUS_PENDING;
              if (isApprovalSegment(seg, approvalId) && !settledElsewhere) {
                return {
                  ...seg,
                  metadata: {
                    ...seg.metadata,
                    status: !accepted ? STATUS_EXPIRED : approved ? "approved" : "denied",
                    ...(expiredReason ? { [EXPIRED_REASON_METADATA_KEY]: expiredReason } : {}),
                  },
                };
              }
              return seg;
            }),
          },
        };
      });
      // 结局要落库：否则重启后卡片又回到 pending（尤其是 sidecar 回 success:false 的失效）。
      scheduleSave(tid, get().segmentsByThread[tid] || []);
      // 卡片已落定（批准 / 拒绝 / 失效），系统里那张常驻通知不再有意义。
      retractPendingCardNotification(approvalNotificationTag(approvalId), tid);
    },

    expireApproval: async (approvalId, threadId) => {
      const tid =
        threadId || findThreadIdByMetadata(get(), "tool_permission", "approvalId", approvalId);
      if (!tid) return;
      try {
        await get().ensureThreadHydrated(tid);
      } catch (error) {
        logger.error("Approval expiry not saved because history hydration failed:", error);
        return;
      }
      // 幂等：只把还在等的（pending 或缺 status）改成 expired，已有结局的不动。
      const isWaiting = (seg: ChatSegment) =>
        isApprovalSegment(seg, approvalId) &&
        (seg.metadata?.status ?? STATUS_PENDING) === STATUS_PENDING;
      const segs = get().segmentsByThread[tid] || [];
      if (!segs.some(isWaiting)) return;
      const next = segs.map((seg) =>
        isWaiting(seg) ? { ...seg, metadata: { ...seg.metadata, status: STATUS_EXPIRED } } : seg,
      );
      set((s) => ({ segmentsByThread: { ...s.segmentsByThread, [tid]: next } }));
      scheduleSave(tid, next);
      retractPendingCardNotification(approvalNotificationTag(approvalId), tid);
    },

    submitQuestionAnswer: async (questionId, answer, threadId, onExpired) => {
      const initialState = get();
      const tid =
        threadId ||
        findThreadIdByMetadata(initialState, "ask_question", "questionId", questionId) ||
        initialState.activeThreadId;
      if (!tid) return;
      try {
        await get().ensureThreadHydrated(tid);
      } catch (error) {
        logger.error("Question answer blocked because history hydration failed:", error);
        return;
      }
      // sidecar 的 `_pending` 是进程内存,提问在 120s 超时或 sidecar 重启后即消失。
      // 此时 `/answer-question` 仍回 200,只是 `success: false`——必须读它,否则卡片
      // 会显示"已回答"而 Agent 其实什么都没收到。抛错(如 sidecar 正在重启)则是可
      // 重试的,与"已失效"分开表达,不能都静默。
      let accepted: boolean;
      try {
        const result = await invokeCmd(CMD.AGENT_SUBMIT_QUESTION_ANSWER, { questionId, answer });
        accepted = (result as { success?: boolean } | null)?.success !== false;
      } catch (e) {
        logger.error("Failed to submit question answer:", e);
        accepted = false;
      }
      // 失效时由调用方决定能否把回答改成一条新消息发出；发出了就把回答也记在卡片上。
      const forwarded = !accepted && onExpired?.() === true;
      set((s) => {
        const segs = s.segmentsByThread[tid] || [];
        return {
          segmentsByThread: {
            ...s.segmentsByThread,
            [tid]: segs.map((seg) => {
              if (seg.segType === "ask_question" && seg.metadata?.questionId === questionId) {
                return {
                  ...seg,
                  metadata: accepted
                    ? { ...seg.metadata, answer }
                    : forwarded
                      ? { ...seg.metadata, answer, answerExpired: true, answerForwarded: true }
                      : { ...seg.metadata, answerExpired: true },
                };
              }
              return seg;
            }),
          },
        };
      });
      retractPendingCardNotification(questionNotificationTag(questionId), tid);
      // 卡上的回答已送到 Agent（收下或转成新消息）：待确定表里对应的记录记为已送达。
      if (accepted || forwarded)
        settleCardAnswer(get().segmentsByThread[tid] ?? [], questionId, answer);
      if (forwarded) scheduleSave(tid, get().segmentsByThread[tid] || []);
    },
  };
}
