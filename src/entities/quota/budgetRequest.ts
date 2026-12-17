/**
 * 额度扩展申请（UB orchestration `agent_budget_extension` 运行记录）的领域模型与解析（0044）。
 *
 * - 状态值与 UB `core/orchestration/constants.py` 的 `RECORD_STATUS_*` 一致；
 * - 申请记录的形状由 DAB 定（3ee6807）：`GET /budget-extension/current` 的 `record`、
 *   `GET /budget-extension` 的 `item.running_request`、6111 的 `detail.details` 是同一份记录，
 *   在这里做**白名单**投影，其余键一律不读；
 * - 「已退回」：record_status=running、current_node_keys 含 start、returned_to_initiator=true 三条同时成立。
 */

export const BUDGET_REQUEST_STATUS = {
  RUNNING: "running",
  COMPLETED: "completed",
  FAILED: "failed",
  CANCELLED: "cancelled",
} as const;

/** 申请记录的字段名（DAB 3ee6807 定义，UB 原样透传）。 */
export const BUDGET_REQUEST_CONFLICT_FIELD = {
  RECORD_UUID: "record_uuid",
  RECORD_STATUS: "record_status",
  CURRENT_NODE_KEYS: "current_node_keys",
  RETURNED_TO_INITIATOR: "returned_to_initiator",
  REQUESTED_AMOUNT: "requested_amount",
  YYYYMM: "yyyymm",
  REASON: "reason",
  COMMENT: "comment",
  UPDATED_AT: "updated_at",
} as const;

/** 额度扩展图的发起节点（UB `NODE_KEY_START`）；退回后当前节点回到这里。 */
export const BUDGET_REQUEST_START_NODE_KEY = "start";

/** DAB 路由参数格式：32 位小写 hex（格式不对 DAB 直接 422）。 */
const RECORD_UUID_PATTERN = /^[0-9a-f]{32}$/;
/** UB 同时接受的标准连字符写法 8-4-4-4-12；连字符不在这些位置的不认。 */
const HYPHENATED_RECORD_UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const RECORD_UUID_HYPHEN = /-/g;
const MAX_STATUS_LENGTH = 32;
const MAX_TEXT_LENGTH = 1_000;
const MAX_NODE_KEYS = 8;
const MAX_NODE_KEY_LENGTH = 64;
const MAX_TIMESTAMP_LENGTH = 64;

/** 本人当前一条申请（进行中 / 已退回）的展示与操作所需字段。 */
export interface BudgetRequestSummary {
  recordUuid: string;
  recordStatus: string;
  /** `true`：审批人已退回给发起人；`null`：来源没有给出（如旧码 6106）。 */
  returnedToInitiator: boolean | null;
  currentNodeKeys: readonly string[];
  requestedAmount: number | null;
  yyyymm: number | null;
  updatedAt: string | null;
  /** 申请理由（`reason`）。 */
  reason: string | null;
  /** 审批人退回 / 处理时的意见（`comment`）。 */
  reviewerComment: string | null;
}

type UnknownRecord = Record<string, unknown>;

function asRecord(value: unknown): UnknownRecord | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as UnknownRecord)
    : null;
}

function boundedString(value: unknown, limit: number): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed ? trimmed.slice(0, limit) : null;
}

/**
 * record_uuid 规范成 32 位小写 hex：先 trim、转小写，标准 8-4-4-4-12 写法去掉连字符；
 * 其它格式（连字符位置不对、长度不对、非 hex）视为没有可操作的记录。
 */
export function normalizeRecordUuid(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const lowered = value.trim().toLowerCase();
  const normalized = HYPHENATED_RECORD_UUID_PATTERN.test(lowered)
    ? lowered.replace(RECORD_UUID_HYPHEN, "")
    : lowered;
  return RECORD_UUID_PATTERN.test(normalized) ? normalized : null;
}

function positiveInteger(value: unknown): number | null {
  if (typeof value === "boolean") return null;
  const parsed =
    typeof value === "number"
      ? value
      : typeof value === "string" && /^\d+$/.test(value.trim())
        ? Number(value)
        : Number.NaN;
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
}

function nodeKeys(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .slice(0, MAX_NODE_KEYS)
    .map((item) => boundedString(item, MAX_NODE_KEY_LENGTH))
    .filter((item): item is string => item !== null);
}

/** 只认 `true` / `false`；其余（缺失、字符串）一律视为未知。 */
function tristate(value: unknown): boolean | null {
  return typeof value === "boolean" ? value : null;
}

/**
 * 申请记录 → 申请摘要。没有合法 `record_uuid` 时返回 `null`
 * （无法撤销或重提，调用方按「无明细」处理）。
 */
export function parseBudgetRequestConflictDetails(value: unknown): BudgetRequestSummary | null {
  const record = asRecord(value);
  if (!record) return null;
  const F = BUDGET_REQUEST_CONFLICT_FIELD;
  const recordUuid = normalizeRecordUuid(record[F.RECORD_UUID]);
  if (!recordUuid) return null;
  return {
    recordUuid,
    recordStatus:
      boundedString(record[F.RECORD_STATUS], MAX_STATUS_LENGTH) ?? BUDGET_REQUEST_STATUS.RUNNING,
    returnedToInitiator: tristate(record[F.RETURNED_TO_INITIATOR]),
    currentNodeKeys: nodeKeys(record[F.CURRENT_NODE_KEYS]),
    requestedAmount: positiveInteger(record[F.REQUESTED_AMOUNT]),
    yyyymm: positiveInteger(record[F.YYYYMM]),
    updatedAt: boundedString(record[F.UPDATED_AT], MAX_TIMESTAMP_LENGTH),
    reason: boundedString(record[F.REASON], MAX_TEXT_LENGTH),
    reviewerComment: boundedString(record[F.COMMENT], MAX_TEXT_LENGTH),
  };
}

/** 已退回：running + 当前节点含 start + `returned_to_initiator=true`（DAB 3ee6807 口径）。 */
export function isReturnedRequest(request: BudgetRequestSummary | null): boolean {
  return (
    request?.returnedToInitiator === true &&
    request.recordStatus === BUDGET_REQUEST_STATUS.RUNNING &&
    request.currentNodeKeys.includes(BUDGET_REQUEST_START_NODE_KEY)
  );
}
