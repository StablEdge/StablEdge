/**
 * 手机审批卡的详情（`MobileNeed.approval`）：把 tool_permission 段的 metadata 按类别压成手机能直接
 * 显示的紧凑字段，内容与桌面 ToolPermissionCard 一致（命令、写到哪、改了什么、装什么、风险、谁在要）。
 *
 * 纯函数；分类拼装在 bridgeApprovalParts.ts（能力类卡片在 bridgeApprovalAbilityParts.ts），
 * 裁剪 / 差异工具在 bridgeApprovalKit.ts。每个字段有硬上限
 * （UTF-16 码元，与 snapshot 一致），被裁了就标 `truncated`，手机提示「完整内容在电脑上查看」。
 * 单卡一般 ≤4 KiB。解析失败：安装类给 `allow: false`（与桌面只能拒绝的兜底卡一致），其他类退回紧凑 JSON。
 *
 * 风险除载荷自带的（安装风险码、MCP 注解、shell secret_env），还读 streamTool 存下的
 * `metadata.riskLevel` / `riskReason`（Focus 高风险）。
 */
import {
  TOOL_LABEL_ALIASES,
  TOOL_LABEL_IDS,
  TOOL_LABEL_KEY_PREFIX,
} from "../../entities/tool-label/constants";
import { tNs } from "../../i18n/t";
import {
  APPROVAL_LIMITS as LIMIT,
  Card,
  RISK_HIGH,
  asRecord,
  str,
  type ApprovalPart,
  type Loose,
  type MobileApprovalDetail,
  type MobileApprovalRisk,
} from "./bridgeApprovalKit";
import { approvalPart } from "./bridgeApprovalParts";

export { APPROVAL_LIMITS } from "./bridgeApprovalKit";
export type {
  MobileApprovalDetail,
  MobileApprovalDiff,
  MobileApprovalItem,
  MobileApprovalKind,
  MobileApprovalRisk,
} from "./bridgeApprovalKit";

/** 工具显示名（与桌面 `toolLabel` 同一张表；不引带 React 的 hook 模块）。查不到为空串。 */
function toolLabelText(name: string, action: string): string {
  const base = TOOL_LABEL_ALIASES[name] ?? name;
  const withAction = action && !base.includes(".") ? `${base}.${action}` : "";
  const id = withAction && TOOL_LABEL_IDS.has(withAction) ? withAction : base;
  if (!TOOL_LABEL_IDS.has(id)) return "";
  const key = `${TOOL_LABEL_KEY_PREFIX}${id}`;
  let label: unknown;
  try {
    label = tNs("common", key);
  } catch {
    return "";
  }
  // i18n 没初始化时返回 undefined，缺词条时原样返回键：都按查不到处理。
  return typeof label === "string" && label && !label.includes(key) ? label : "";
}

/** 与桌面卡片头部同样的取法：`action_name` ‖ 专用卡标题 ‖ 工具显示名（含 action）‖ 工具名。 */
function actionOf(toolName: string, input: Loose, own?: string): string {
  const named = str(input.action_name).trim();
  if (named) return named;
  return own || toolLabelText(toolName, str(input.action)) || toolName;
}

function riskOf(part: ApprovalPart, metadata: Loose, card: Card): MobileApprovalRisk | undefined {
  const codes = card
    .list([...new Set(part.codes ?? [])], LIMIT.RISK_CODES)
    .map((code) => card.line(code, LIMIT.RISK_CODE_CHARS));
  const high = part.high === true || str(metadata.riskLevel) === RISK_HIGH;
  const reason = str(metadata.riskReason).trim() || part.reason || "";
  if (codes.length === 0 && !high && !reason) return undefined;
  return {
    level: high ? "high" : "normal",
    codes,
    ...(reason ? { reason: card.text(reason, LIMIT.RISK_REASON) } : {}),
  };
}

/** tool_permission 段的 metadata → 手机审批卡详情。 */
export function approvalDetail(metadata: Loose): MobileApprovalDetail {
  const card = new Card();
  const toolName = str(metadata.toolName);
  const input = asRecord(metadata.toolInput);
  const part = approvalPart(metadata, toolName, input, card);
  const subagent = str(metadata.subagentLabel).trim();
  const external = part.external ?? null;
  const origin = {
    ...(subagent ? { subagent: card.line(subagent, LIMIT.SUBAGENT) } : {}),
    ...(external !== null ? { external_issue: card.line(external, LIMIT.EXTERNAL_ISSUE) } : {}),
  };
  const risk = riskOf(part, metadata, card);
  const singleCall = part.singleCall === true || metadata.approvalScope === "single_call";
  const detail: MobileApprovalDetail = {
    kind: part.kind,
    action: card.line(actionOf(toolName, input, part.title), LIMIT.ACTION),
    ...(part.target ? { target: part.target } : {}),
    // 有 items 时不带 detail / diff（安装类），控制单卡体积。
    ...(part.items ? { items: part.items } : {}),
    ...(!part.items && part.detail ? { detail: part.detail } : {}),
    ...(!part.items && part.diff ? { diff: part.diff } : {}),
    ...(risk ? { risk } : {}),
    ...(Object.keys(origin).length > 0 ? { origin } : {}),
    scope: singleCall ? "single_call" : "standard",
    allow: part.allow !== false,
  };
  if (card.truncated) detail.truncated = true;
  return detail;
}
