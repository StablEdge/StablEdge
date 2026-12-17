/**
 * 企业桌面用量二期领域类型与解析。
 *
 * 契约：`docs/跨仓协作/企业用量与额度联调.md`。
 * 客户端只消费服务端结果，不复制 ABAC / 额度算法；金额字段保持八位小数字符串，
 * 禁止转成二进制 float 再比较或展示。`remaining` 允许负数（超额后 `used > budget`），
 * 闸门以 `can_start_inference` 为准，不在本地用 remaining 自行判断。
 */
import { parseCents } from "../billing/money";
import { DAB_ERROR_CODE } from "../errors/dabErrorCodes";

export interface OwnershipDepartment {
  departmentUuid: string;
  departmentCode: string;
  departmentName: string;
  level: number;
}

/** 当前成员当月桌面 agent_usage 按 model_key 汇总。 */
export interface QuotaModelUsage {
  modelKey: string;
  modelName: string;
  amount: string;
  totalTokens: number;
}

export interface QuotaSnapshot {
  yyyymm: number;
  budget: string;
  used: string;
  remaining: string;
  unlimited: boolean;
  source: string;
  byModel: QuotaModelUsage[];
}

/**
 * 自助提额档位：`amount` 是在当前预算上增加的整数元，不是把预算改成该值。
 * `label` 是企业管理员自己填的文字，没填为空串（界面按当前语言显示金额，Q479）。
 */
export interface BudgetExtensionOption {
  amount: number;
  label: string;
}

/** 个人账号权益里的钱包（DAB `wallet`，十进制字符串已换成分；欠费时可为负）。 */
export interface EntitlementWallet {
  currency: string;
  availableCents: number;
  balanceCents: number | null;
  giftCents: number | null;
}

/** DAB 按个人 token 算出的权益（`owner_type: "user"`，Q-305 对齐稿 §7b）。 */
export interface PersonalEntitlement {
  wallet: EntitlementWallet | null;
  /** 没下发时为 null；不能当成「已实名」（Q-308）。 */
  realNameVerified: boolean | null;
}

export const ENTITLEMENT_OWNER_TYPE_USER = "user";

export interface DesktopEntitlement {
  canUseAgent: boolean;
  canStartInference: boolean;
  denialCodes: string[];
  userUuid: string;
  companyUuid: string;
  companyUserUuid: string;
  ownershipDepartment: OwnershipDepartment | null;
  quota: QuotaSnapshot | null;
  extensionOptions: BudgetExtensionOption[];
  evaluatedAt: string | null;
  /** 只有个人权益（`owner_type: "user"`）才有。 */
  personal?: PersonalEntitlement | null;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function str(record: Record<string, unknown>, key: string): string {
  const v = record[key];
  return typeof v === "string" ? v : "";
}

function num(record: Record<string, unknown>, key: string): number | null {
  const v = record[key];
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}

function strList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === "string" && item.length > 0);
}

/** 金额字段必须是服务端下发的十进制字符串；拒绝 number，避免 float 舍入。 */
function moneyString(record: Record<string, unknown>, key: string): string | null {
  const v = record[key];
  return typeof v === "string" && v.trim() ? v.trim() : null;
}

export function parseOwnershipDepartment(value: unknown): OwnershipDepartment | null {
  if (value == null) return null;
  const record = asRecord(value);
  if (!record) return null;
  const departmentUuid = str(record, "department_uuid");
  const departmentName = str(record, "department_name");
  if (!departmentUuid && !departmentName) return null;
  return {
    departmentUuid,
    departmentCode: str(record, "department_code"),
    departmentName,
    level: num(record, "level") ?? 0,
  };
}

function firstStr(record: Record<string, unknown>, ...keys: string[]): string {
  for (const key of keys) {
    const value = str(record, key);
    if (value) return value;
  }
  return "";
}

function intish(record: Record<string, unknown>, ...keys: string[]): number | null {
  for (const key of keys) {
    const value = record[key];
    if (typeof value === "number" && Number.isFinite(value)) return value;
    if (typeof value === "string" && value.trim()) {
      const parsed = Number(value);
      if (Number.isFinite(parsed)) return parsed;
    }
  }
  return null;
}

function parseModelUsage(value: unknown): QuotaModelUsage | null {
  const record = asRecord(value);
  if (!record) return null;
  const modelKey = firstStr(record, "model_key", "modelKey");
  const amount = moneyString(record, "amount");
  const totalTokens = intish(record, "total_tokens", "totalTokens") ?? 0;
  if (!modelKey || !amount || totalTokens < 0) return null;
  return {
    modelKey,
    modelName: firstStr(record, "model_name", "modelName") || modelKey,
    amount,
    totalTokens,
  };
}

export function parseExtensionOptions(value: unknown): BudgetExtensionOption[] {
  if (!Array.isArray(value)) return [];
  const options: BudgetExtensionOption[] = [];
  for (const item of value) {
    const record = asRecord(item);
    if (!record) continue;
    const amount = intish(record, "amount");
    if (amount === null || !Number.isInteger(amount) || amount <= 0) continue;
    const label = firstStr(record, "label");
    options.push({ amount, label });
  }
  return options;
}

/** unlimited / 角色豁免 / 企业未配档位时不展示申请入口。 */
export function canOfferBudgetExtension(
  quota: QuotaSnapshot | null,
  options: readonly BudgetExtensionOption[],
): boolean {
  if (!quota || quota.unlimited || quota.source === "role_exempt") return false;
  return options.length > 0;
}

export function parseQuotaSnapshot(value: unknown): QuotaSnapshot | null {
  const record = asRecord(value);
  if (!record) return null;
  const yyyymm = num(record, "yyyymm") ?? intish(record, "yyyymm");
  const budget = moneyString(record, "budget");
  const used = moneyString(record, "used");
  const remaining = moneyString(record, "remaining");
  if (yyyymm === null || !budget || !used || !remaining) return null;
  const rawByModel = record.by_model ?? record.byModel;
  const byModel = Array.isArray(rawByModel)
    ? rawByModel.map(parseModelUsage).filter((item): item is QuotaModelUsage => item !== null)
    : [];
  return {
    yyyymm,
    budget,
    used,
    remaining,
    unlimited: record.unlimited === true,
    source: str(record, "source"),
    byModel,
  };
}

function parseWallet(value: unknown): EntitlementWallet | null {
  const record = asRecord(value);
  if (!record) return null;
  const currency = str(record, "currency").trim();
  const balanceCents = parseCents(record.balance);
  const availableCents = parseCents(record.available) ?? balanceCents;
  if (!currency || availableCents === null) return null;
  return { currency, availableCents, balanceCents, giftCents: parseCents(record.gift_balance) };
}

function parsePersonalEntitlement(record: Record<string, unknown>): PersonalEntitlement | null {
  if (str(record, "owner_type") !== ENTITLEMENT_OWNER_TYPE_USER) return null;
  const verified = record.real_name_verified;
  return {
    wallet: parseWallet(record.wallet),
    realNameVerified: typeof verified === "boolean" ? verified : null,
  };
}

export function parseEntitlementResponse(body: unknown): DesktopEntitlement {
  const record = asRecord(body);
  if (!record) throw new Error("entitlement 响应不是对象");
  const subject = asRecord(record.subject) ?? {};
  return {
    canUseAgent: record.can_use_agent === true,
    canStartInference: record.can_start_inference === true,
    denialCodes: strList(record.denial_codes),
    userUuid: str(subject, "user_uuid"),
    companyUuid: str(subject, "company_uuid"),
    companyUserUuid: str(subject, "company_user_uuid"),
    ownershipDepartment: parseOwnershipDepartment(subject.ownership_department),
    quota: parseQuotaSnapshot(record.quota),
    extensionOptions: parseExtensionOptions(record.extension_options ?? record.extensionOptions),
    evaluatedAt: typeof record.evaluated_at === "string" ? record.evaluated_at : null,
    personal: parsePersonalEntitlement(record),
  };
}

/** unlimited 时不得把 remaining=0 当成耗尽。 */
export function isQuotaExhausted(quota: QuotaSnapshot | null, canStartInference: boolean): boolean {
  return !canStartInference && quota !== null && !quota.unlimited;
}

export type InferenceBlockReason =
  | "quota_exhausted"
  | "company_balance_insufficient"
  | "entitlement_unavailable"
  | "agent_access_denied"
  | "product_disabled"
  | "personal_chat_not_enabled"
  | "real_name_required"
  | "personal_balance_insufficient"
  | "no_available_models"
  | "user_not_usable"
  | null;

/** 个人账号（Q-305）的权威拒绝码 → 闸门原因；实名先于余额由 DAB 在 denial_codes 里排好。 */
const PERSONAL_BLOCK_REASON: Readonly<Record<string, Exclude<InferenceBlockReason, null>>> = {
  [DAB_ERROR_CODE.PERSONAL_CHAT_NOT_ENABLED]: "personal_chat_not_enabled",
  [DAB_ERROR_CODE.REAL_NAME_REQUIRED]: "real_name_required",
  [DAB_ERROR_CODE.PERSONAL_BALANCE_INSUFFICIENT]: "personal_balance_insufficient",
  [DAB_ERROR_CODE.NO_AVAILABLE_MODELS]: "no_available_models",
  [DAB_ERROR_CODE.USER_NOT_USABLE]: "user_not_usable",
  [DAB_ERROR_CODE.USER_IDENTITY_REQUIRED]: "user_not_usable",
};

/**
 * 发送闸门只认服务端的**权威拒绝**（额度耗尽 / 产品停用 / 无 Agent 权限）。
 *
 * 用量结算挂起（`accountingPending`）**不是**阻塞原因：DAB 已把用量持久化到 outbox 并
 * 在后台补投，UB 恢复后自然落地；新一轮推理的准入由 DAB 每次请求时独立向 UB 核对，
 * 与上一轮结算是否落地无关。客户端若在此处拦截，只会在 UB 抖动时把整个服务卡死
 * （0.4.0 大量反馈"用量结算确认中"需退出账号 / 重启才能继续）。挂起状态只作为
 * 非阻塞提示展示，见 `ChatThreadView`。
 */
export function inferenceBlockReason(input: {
  canUseAgent: boolean;
  canStartInference: boolean;
  lastErrorCode: string | null;
}): InferenceBlockReason {
  const personal = input.lastErrorCode ? PERSONAL_BLOCK_REASON[input.lastErrorCode] : undefined;
  if (personal && (!input.canUseAgent || !input.canStartInference)) return personal;
  if (!input.canUseAgent) {
    if (input.lastErrorCode === DAB_ERROR_CODE.DESKTOP_PRODUCT_DISABLED) return "product_disabled";
    if (input.lastErrorCode === DAB_ERROR_CODE.ENTITLEMENT_UNAVAILABLE)
      return "entitlement_unavailable";
    return "agent_access_denied";
  }
  if (!input.canStartInference) {
    if (input.lastErrorCode === DAB_ERROR_CODE.ENTITLEMENT_UNAVAILABLE)
      return "entitlement_unavailable";
    // P-037：公司钱包用完不是「额度用尽」，申请提额没用，只能找管理员充值。
    if (input.lastErrorCode === DAB_ERROR_CODE.COMPANY_BALANCE_INSUFFICIENT)
      return "company_balance_insufficient";
    return "quota_exhausted";
  }
  return null;
}
