import type { RenderRound } from "../../../stores/historyWindow";
import { isSystemTurn } from "../system-turn/systemTurn";
import { CHAT_LEAD_INSET_CLASS, CHAT_STACK_GAP_CLASS } from "./chatSpacing";

/**
 * 轮次首块吸顶时画什么：
 * - BUBBLE：用户发起的轮次，问题气泡整块吸顶；
 * - SYSTEM：系统发起的轮次（来信、后台送达、定时、问题已回答等），原位提示条滚出顶部后
 *   顶上换成单行精简条（SystemTurnPin），看得出这一轮是谁触发的；
 * - PLACEHOLDER：已加载窗口的首轮以助手轮开头、起点在更早的页里（典型是 complex 中断续跑），
 *   顶上画占位条说明起点在哪；
 * - NONE：以助手轮开头又不该画占位条的，不吸顶。整段助手回复一旦 sticky，就会盖在同轮后续
 *   内容上，表现为思考、工具行与页脚层层错位叠压。
 */
export const ROUND_LEAD_KIND = {
  BUBBLE: "bubble",
  SYSTEM: "system",
  PLACEHOLDER: "placeholder",
  NONE: "none",
} as const;
export type RoundLeadKind = (typeof ROUND_LEAD_KIND)[keyof typeof ROUND_LEAD_KIND];

/** @param placeholderEligible 本轮是已加载窗口的首轮且更早还有记录（由调用方判断）。 */
export function roundLeadKind(round: RenderRound, placeholderEligible = false): RoundLeadKind {
  const lead = round.turns[0];
  if (lead?.role === "user") {
    return isSystemTurn(lead) ? ROUND_LEAD_KIND.SYSTEM : ROUND_LEAD_KIND.BUBBLE;
  }
  return placeholderEligible ? ROUND_LEAD_KIND.PLACEHOLDER : ROUND_LEAD_KIND.NONE;
}

/** 轮次首块（气泡、精简条或占位条）是否吸顶：能画的按最新轮 / 历史轮两个开关决定。 */
export function isRoundLeadPinned(
  round: RenderRound,
  latestRoundId: string | null,
  pinLatest: boolean,
  pinOthers: boolean,
  placeholderEligible = false,
): boolean {
  if (roundLeadKind(round, placeholderEligible) === ROUND_LEAD_KIND.NONE) return false;
  return round.id === latestRoundId ? pinLatest : pinOthers;
}

/**
 * 轮次外层的类名：轮内各块间距 + 轮首留白（见 chatSpacing）。轮首留白已画在吸顶底衬里时（气泡 /
 * 占位条整块吸顶）不再重复挂；其余挂在轮次外层，各类首块与上一轮的距离一致，也不随吸顶开关变。
 */
export function roundBlockClassName(pinned: boolean, leadKind: RoundLeadKind): string {
  const insetInBackdrop =
    pinned && (leadKind === ROUND_LEAD_KIND.BUBBLE || leadKind === ROUND_LEAD_KIND.PLACEHOLDER);
  return insetInBackdrop
    ? CHAT_STACK_GAP_CLASS
    : `${CHAT_STACK_GAP_CLASS} ${CHAT_LEAD_INSET_CLASS}`;
}
