/**
 * 确认卡「待处理但已过截止时间」的统一判断：卡片、侧栏 / 标签角标、提醒条、手机摘要、加载自愈共用。
 *
 * - 截止时间只按段的 `createdAt + timeoutSeconds`（`entities/chat/approvalDeadline`），不看挂载时刻；
 * - 不限时只认 sidecar 回包确认过的设置（`cardTimeoutStore.confirmedUntimed`），保存途中的乐观值不算；
 * - 还没从 sidecar 读到设置（`loaded` 为假）时一律不判过期：宁可多显示一会儿待处理，也不误杀
 *   被设为不限时、sidecar 仍在等的卡。设置读到后，订阅了 `useUntimedSettingsKey` 的入口自动重判。
 */
import { useCardTimeoutStore } from "../../../stores/cardTimeoutStore";
import {
  approvalDeadlineOf,
  isApprovalOverdue,
  releasedWhileAlive,
  type ApprovalDeadlineSource,
} from "../../../entities/chat/approvalDeadline";
import { INSTALL_SESSION_KEYS, isCardTimeoutCategory } from "../../../entities/chat/cardTimeouts";
import type { ChatSegment } from "../../../entities/chat/types";
import { parseRuleProposalApproval } from "../../../components/Chat/chatCards/ruleProposalApprovalPayload";
import { parseSkillScriptApproval } from "../../../components/Chat/chatCards/skillScriptApprovalPayload";

/** 与 FILE_EDIT_APPROVAL_KIND / AGENT_SSE_EVENT.SKILL_INSTALL_APPROVAL 同值；不引 editor 常量（带 i18n）。 */
const FILE_EDIT_KIND = "file_edit";
const SKILL_INSTALL_KIND = "skill_install";
/** 与 install-approval `APPROVAL_KIND_ABILITY_INSTALL` 同值（mcp_install / cli_install 共用卡）。 */
const ABILITY_INSTALL_KIND = "ability_install";
const SEG_TOOL_PERMISSION = "tool_permission";
const STATUS_PENDING = "pending";
/** 水合前最多等多久读设置；超时就按「没读到」处理（不判过期），不阻塞水合。 */
export const UNTIMED_SETTINGS_WAIT_MS = 1500;

/** 判过期要用的卡片限时设置（`cardTimeoutStore` 的状态）。 */
export type TimeoutSettings = ReturnType<typeof useCardTimeoutStore.getState>;

function str(value: unknown): string {
  return typeof value === "string" ? value : "";
}

/** 审批卡的限时类别：缺省时按 ToolPermissionCard 同样的规则推断（手机端 `bridgeTimeout` 也用这份）。 */
export function approvalCategory(metadata: Record<string, unknown>): string {
  const explicit = str(metadata.timeoutCategory);
  if (explicit) return explicit;
  const toolName = str(metadata.toolName);
  const kind = str(metadata.kind);
  const input =
    metadata.toolInput && typeof metadata.toolInput === "object"
      ? (metadata.toolInput as Record<string, unknown>)
      : {};
  if (
    (toolName === "rule_proposal" || kind === "rule_proposal_approval") &&
    parseRuleProposalApproval(input)
  ) {
    return "rule_proposal";
  }
  if (toolName === "skill" && parseSkillScriptApproval(input)) return "skill_script";
  if (
    toolName === "skill_install" ||
    kind === SKILL_INSTALL_KIND ||
    kind === ABILITY_INSTALL_KIND ||
    INSTALL_SESSION_KEYS.has(str(metadata.sessionKey))
  ) {
    return "install";
  }
  if (kind === FILE_EDIT_KIND) return "file_edit";
  if (toolName === "shell_execute" || (toolName === "terminal" && input.action === "execute")) {
    return "shell";
  }
  return "other";
}

/**
 * 这张卡此刻能不能按截止时间判过期：设置没读到 → 不能；这一类已确认不限时 → 不能；
 * 卡活着的时候这一类被确认改成过不限时（sidecar 撤掉了截止时间，改回限时也不恢复）→ 不能。
 * 截止时间早于改成不限时的时刻的卡照样过期（见 `releasedWhileAlive`）。
 */
export function isDeadlineSuspended(
  category: string | undefined,
  createdAt: number,
  deadline: number,
  settings: TimeoutSettings = useCardTimeoutStore.getState(),
): boolean {
  if (!settings.loaded) return true;
  if (!isCardTimeoutCategory(category)) return false;
  if (settings.confirmedUntimed.includes(category)) return true;
  return releasedWhileAlive(settings.releasedAt[category], createdAt, deadline);
}

/** 按段算：已过截止时间，且不限时设置不挡着。只看时间，不看 status。 */
export function isApprovalPastDeadline(
  source: ApprovalDeadlineSource & { createdAt: number },
  category: string | undefined,
  now: number = Date.now(),
  settings?: TimeoutSettings,
): boolean {
  const deadline = approvalDeadlineOf(source);
  if (deadline === null) return false;
  const suspended = isDeadlineSuspended(category, source.createdAt, deadline, settings);
  return isApprovalOverdue(source, now, suspended);
}

/** 还标着待处理（缺 status 也算）、但已过截止时间的确认卡；其它段一律 false。 */
export function isPendingApprovalOverdue(segment: ChatSegment, now: number = Date.now()): boolean {
  if (segment.segType !== SEG_TOOL_PERMISSION) return false;
  const metadata = segment.metadata ?? {};
  if ((metadata.status ?? STATUS_PENDING) !== STATUS_PENDING) return false;
  return isApprovalPastDeadline(segment, approvalCategory(metadata), now);
}

/** 订阅判过期用到的设置：读到设置、确认的不限时类别变了，订阅它的入口就重渲、重判一遍。 */
export function useUntimedSettingsKey(): string {
  return useCardTimeoutStore(untimedSettingsKey);
}

function untimedSettingsKey(settings: TimeoutSettings): string {
  let releases = 0;
  for (const list of Object.values(settings.releasedAt)) releases += list?.length ?? 0;
  return `${settings.loaded}|${settings.confirmedUntimed.join(",")}|${releases}`;
}

/** 水合前先读一次设置，好让加载自愈能判过期；失败或超时都不抛、不阻塞（没读到就不判）。 */
export async function awaitUntimedSettings(timeoutMs = UNTIMED_SETTINGS_WAIT_MS): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      useCardTimeoutStore.getState().ensureLoaded(),
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, timeoutMs);
      }),
    ]);
  } catch {
    // 读不到设置：按「不判过期」处理，卡片保持原状。
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}
