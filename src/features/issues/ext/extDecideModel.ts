/**
 * 外部审批详情（S09–S17）右栏的状态：由 `issue_ext_item_get` 的 `latestDecision` 回填，或由
 * `issue_ext_decide` 的返回 / 错误码推出来。纯函数，组件和测试共用。
 */
import { EXT_DECISION_STATE, EXT_ERROR, extFailureKind } from "../../../entities/issues/extSource";
import type { ExtDecisionView, ExtItemDetail } from "../../../generated/commands";
import { CommandError } from "../../../platform/invoke";
import { EXT_DECISION, type ExtDecision } from "../../../platform/issueExt";

export type ExtPanelView =
  | { kind: "choose" }
  | { kind: "reason" }
  | { kind: "platformOnly" }
  | { kind: "running"; decision: ExtDecision }
  | { kind: "succeeded"; decision: ExtDecision; view: ExtDecisionView | null }
  | { kind: "alreadyHandled"; decision: ExtDecision }
  | { kind: "failed"; decision: ExtDecision; code: string }
  | { kind: "unconfirmed"; decision: ExtDecision }
  | { kind: "conflict"; existing: ExtDecisionView | null };

/** 宿主的决定方向字符串 → 前端枚举；认不出的按同意（只用于文案）。 */
export function toDecision(value: string | null | undefined): ExtDecision {
  return value === EXT_DECISION.REJECT ? EXT_DECISION.REJECT : EXT_DECISION.APPROVE;
}

/** 打开详情时的右栏：有决定按决定的状态，没有按能不能代办。 */
export function viewFromDetail(detail: ExtItemDetail | null): ExtPanelView {
  const latest = detail?.latestDecision ?? null;
  if (latest) {
    const decision = toDecision(latest.decision);
    switch (latest.state) {
      case EXT_DECISION_STATE.RUNNING:
        return { kind: "running", decision };
      case EXT_DECISION_STATE.SUCCEEDED:
        return { kind: "succeeded", decision, view: latest };
      case EXT_DECISION_STATE.ALREADY_HANDLED:
        return { kind: "alreadyHandled", decision };
      default: {
        const code = latest.lastErrorCode ?? "";
        if (code === EXT_ERROR.WRITE_UNCONFIRMED) return { kind: "unconfirmed", decision };
        // 失败的决定可以重试；能不能代办以条目为准。
        if (detail && !detail.decidable) return { kind: "platformOnly" };
        return { kind: "failed", decision, code };
      }
    }
  }
  if (detail && !detail.decidable) return { kind: "platformOnly" };
  return { kind: "choose" };
}

/** `issue_ext_decide` 正常返回：成功或平台上已处理。 */
export function viewFromResult(state: string, decision: ExtDecision): ExtPanelView {
  if (state === EXT_DECISION_STATE.ALREADY_HANDLED) return { kind: "alreadyHandled", decision };
  return { kind: "succeeded", decision, view: null };
}

export function errorCodeOf(error: unknown): string {
  return CommandError.is(error) ? String(error.code) : "";
}

/** `issue_ext_decide` 抛错：按错误码落到对应的一屏（冲突那屏的已有决定由调用方回填）。 */
export function viewFromError(error: unknown, decision: ExtDecision): ExtPanelView {
  const code = errorCodeOf(error);
  switch (extFailureKind(code)) {
    case "notDecidable":
      return { kind: "platformOnly" };
    case "running":
      return { kind: "running", decision };
    case "conflict":
      return { kind: "conflict", existing: null };
    case "unconfirmed":
      return { kind: "unconfirmed", decision };
    default:
      return { kind: "failed", decision, code };
  }
}

/** 失败原因有专门文案的错误码；其余用通用的「平台返回错误」。 */
const KNOWN_FAILURE_CODES: readonly string[] = [
  EXT_ERROR.SYNC_NETWORK,
  EXT_ERROR.SYNC_CONFLICT,
  EXT_ERROR.CLI_UNAVAILABLE,
  EXT_ERROR.CLI_VERSION_UNSUPPORTED,
];

export function extFailureReasonKey(code: string): string {
  return KNOWN_FAILURE_CODES.includes(code)
    ? `issues.ext.error.${code}`
    : "issues.ext.error.generic";
}

/** 等结果的一屏：要不要隔一会儿重读详情（宿主执行中不发事件）。 */
export function isWaiting(view: ExtPanelView): boolean {
  return view.kind === "running";
}
