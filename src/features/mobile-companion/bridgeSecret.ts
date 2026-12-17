/**
 * 手机填写密钥类卡片的前端一侧（docs/手机随行配对方案.md §6.22）。
 *
 * 值只在手机 → 宿主之间走（`secret.submit` 不转前端），这里一个值也碰不到，只做三件事：
 * 1. 推给手机的待处理项里有可填写的卡（`MOBILE_SECRET_FORM_KINDS`）就向宿主登记卡片参数，宿主再把
 *    不含值的表单推给声明了 `secret_input` 的手机；截止时间变了再登记一次（宿主只跟上截止时间）。
 * 2. 卡片离开待处理项就了结（桌面答了 / 超时 / 切账号），宿主让手机收起表单。
 * 3. 宿主写入成功发 `mobile_secret_resolved`：按桌面卡片同样的确认标记代答，作答带 `via: "phone"`。
 */
import type { MobileSecretCard, MobileSecretResolvedPayload } from "../../generated/commands";
import { ANSWER_VIA_PHONE, MOBILE_SECRET_FORM_KINDS } from "../../entities/chat/secretInputKinds";
import {
  captureAccountScopeToken,
  currentAccountScopeGeneration,
} from "../../platform/accountScope";
import { CMD } from "../../platform/commands";
import { EVENT } from "../../platform/events";
import { listenHostEvent, type UnlistenFn } from "../../platform/listen";
import { invokeCmd } from "../../platform/invoke";
import { logger } from "../../platform/log";
import { useChatStore } from "../../stores/chatStore";
import { str } from "./bridgeAck";
import { findNeedSegment } from "./bridgeNeeds";
import type { TimedNeed } from "./bridgeTimeout";
import { segmentsOf } from "./bridgeView";
import { settleSecretCard, type SecretCloseReason } from "./secretCardLock";
import { parseNeedId, type MobileNeed } from "./snapshot";

type Armed = { expiresAt: number | null; generation: number };

/** 已登记的卡：need id → 登记时的截止时间与账号作用域代次。 */
const armed = new Map<string, Armed>();

/** 卡片只有一题、且是可在手机上填写的密钥类时返回它的 spec。 */
function formSpec(metadata: Record<string, unknown> | undefined): Record<string, unknown> | null {
  const raw = metadata && Array.isArray(metadata.questions) ? metadata.questions : [];
  const spec = raw.length === 1 ? (raw[0] as unknown) : null;
  if (!spec || typeof spec !== "object") return null;
  const record = spec as Record<string, unknown>;
  return MOBILE_SECRET_FORM_KINDS.has(str(record.inputKind)) ? record : null;
}

const names = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];

/** 待处理项 → 登记参数（变量名、域名、主机、对话都取自桌面卡片，手机改不了）。 */
export function cardOf(need: MobileNeed | TimedNeed): MobileSecretCard | null {
  const parsed = parseNeedId(need.id);
  if (parsed?.kind !== "question") return null;
  const segment = segmentsOf(need.conversation_id)?.find(
    (seg) => seg.segType === "ask_question" && seg.metadata?.questionId === parsed.rawId,
  );
  const spec = formSpec(segment?.metadata);
  if (!spec) return null;
  return {
    needId: need.id,
    conversationId: need.conversation_id,
    kind: str(spec.inputKind) as MobileSecretCard["kind"],
    title: need.title,
    names: names(spec.names),
    existing: names(spec.existing),
    description: str(spec.description),
    group: str(spec.group) || null,
    domain: str(spec.domain),
    host: str(spec.host),
    profileId: str(spec.profileId),
    threadId: str(spec.threadId) || null,
    expiresAt: (need as Partial<TimedNeed>).expires_at ?? null,
  };
}

/** `q:` 待处理项所在的提问段。 */
function questionOf(needId: string) {
  const parsed = parseNeedId(needId);
  if (parsed?.kind !== "question") return null;
  const found = findNeedSegment("question", parsed.rawId);
  return found ? { ...found, questionId: parsed.rawId } : null;
}

/** 卡片离开待处理项的原因：切了账号 / 已作答 / 其余按超时。 */
function closeReasonOf(needId: string, entry: Armed): SecretCloseReason {
  if (entry.generation !== currentAccountScopeGeneration()) return "scope_changed";
  const metadata = questionOf(needId)?.segment.metadata;
  return metadata?.answer && !metadata.answerExpired ? "answered" : "expired";
}

/** 每次推送待处理项后调用：登记新出现的卡，了结离开的卡。 */
export function syncSecretForms(needs: ReadonlyArray<MobileNeed | TimedNeed>): void {
  const live = new Set<string>();
  for (const need of needs) {
    const card = cardOf(need);
    if (!card) continue;
    live.add(need.id);
    // 生成类型里 expiresAt 是可选的；缺省与 null 同为不限时，统一成 null 再比，免得重复登记。
    const expiresAt = card.expiresAt ?? null;
    if (armed.get(need.id)?.expiresAt === expiresAt) continue;
    const scopeToken = captureAccountScopeToken();
    if (!scopeToken) continue;
    // 先记下：登记失败（参数不全等）也不每次 flush 重试，桌面卡片照常可用。
    armed.set(need.id, { expiresAt, generation: currentAccountScopeGeneration() });
    invokeCmd(CMD.MOBILE_SECRET_ARM, { card, scopeToken }).catch((error) =>
      logger.warn("[mobile] secret card arm failed", error),
    );
  }
  for (const [id, entry] of armed) {
    if (live.has(id)) continue;
    armed.delete(id);
    settleSecretCard(id, closeReasonOf(id, entry));
  }
}

/**
 * 宿主已把手机填的值写进钥匙串 / 保管箱：按桌面卡片同样的确认标记代答（credential 附用户名），
 * 记进 `resolvedByPhone`，`need.closed` 据此标 `by: "phone"`。
 */
export async function answerFromPhone(
  payload: MobileSecretResolvedPayload,
  resolvedByPhone: Set<string>,
): Promise<void> {
  armed.delete(payload.need_id);
  const found = questionOf(payload.need_id);
  const spec = formSpec(found?.segment.metadata);
  try {
    if (!found || !spec || found.segment.metadata?.answer) return;
    resolvedByPhone.add(payload.need_id);
    const answer = JSON.stringify({
      answers: [
        {
          question_id: str(spec.id) || "q1",
          selected: [payload.marker],
          free_text: payload.username ?? "",
        },
      ],
      via: ANSWER_VIA_PHONE,
    });
    await useChatStore.getState().submitQuestionAnswer(found.questionId, answer, found.thread.id);
  } finally {
    settleSecretCard(payload.need_id, "answered_on_phone");
  }
}

/** 订阅 `mobile_secret_resolved`（只在主窗口的手机桥里装，否则会代答两遍）。 */
export function listenSecretResolved(resolvedByPhone: Set<string>): Promise<UnlistenFn> {
  return listenHostEvent(EVENT.HOST.MOBILE_SECRET_RESOLVED, (event) => {
    answerFromPhone(event.payload, resolvedByPhone).catch((error) =>
      logger.error("[mobile] answering a phone-filled card failed", error),
    );
  });
}

/** 测试用：清空登记记录。 */
export function resetSecretFormsForTest(): void {
  armed.clear();
}
