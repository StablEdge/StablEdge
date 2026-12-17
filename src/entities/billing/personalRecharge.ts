/**
 * 个人充值：钱包、充值配置、充值订单的前端形状与解析。
 *
 * 字段口径按 UB 设计 `docs/design/personal-qr-recharge-0.4.5.md` §3（11-17 UB 专员回复）：
 * 金额是元为单位的字符串（响应 8 位小数），时间是 ISO UTC。
 * 档位、上下限、可用渠道、实名要求、轮询间隔、订单有效期全部来自配置接口，前端不写死；解析不到就当没有。
 */
import { parseCents } from "./money";

/** 前端认识的支付渠道；服务端下发别的值会被忽略（不展示认不出的渠道）。 */
export const RECHARGE_CHANNEL = {
  WECHAT: "wechat",
  ALIPAY: "alipay",
} as const;
export type RechargeChannel = (typeof RECHARGE_CHANNEL)[keyof typeof RECHARGE_CHANNEL];
const KNOWN_CHANNELS: ReadonlySet<string> = new Set(Object.values(RECHARGE_CHANNEL));

/**
 * 订单状态。`expired` 是过了 `expires_at` 还没付（查单正常返回，不是错误）；
 * `failed` 只在渠道明确通知交易关闭时出现（微信单一般只会到 `expired`）。
 */
export const RECHARGE_ORDER_STATUS = {
  PENDING: "pending",
  PAID: "paid",
  CANCELLED: "cancelled",
  EXPIRED: "expired",
  FAILED: "failed",
} as const;
export type RechargeOrderStatus =
  (typeof RECHARGE_ORDER_STATUS)[keyof typeof RECHARGE_ORDER_STATUS];
const KNOWN_STATUSES: ReadonlySet<string> = new Set(Object.values(RECHARGE_ORDER_STATUS));

/** 服务端没给币种时按人民币显示（UB 钱包只有 CNY）。 */
export const DEFAULT_CURRENCY = "CNY";

/** 线上字段名。 */
export const WIRE = {
  ITEM: "item",
  // 钱包（view=wallet）
  AVAILABLE: "available",
  BALANCE: "balance",
  GIFT_BALANCE: "gift_balance",
  IN_DEBT: "in_debt",
  DEBT: "debt",
  CURRENCY: "currency",
  // 充值配置（view=recharge_config）
  PRESETS: "presets",
  MIN_AMOUNT: "min_amount",
  MAX_AMOUNT: "max_amount",
  CHANNELS: "channels",
  ORDER_TTL_SECONDS: "order_ttl_seconds",
  POLL_INTERVAL_SECONDS: "poll_interval_seconds",
  REAL_NAME_REQUIRED: "real_name_required",
  REAL_NAME_VERIFIED: "real_name_verified",
  // UB 设计 v2.4 §3.1：《充值说明》正文走 UB 协议表（`api/agreements` 的 recharge_terms），
  // 这里只下发当前版本（整数，等于协议表那一行的 version；null = 协议不存在或停用）。
  TERMS_VERSION: "terms_version",
  SUPPORT_CONTACT: "support_contact",
  /** 网页端充值页（UB 0.4.6 起下发，只认 https；宿主 `billing_client::recharge_url` 同口径）。 */
  WEB_RECHARGE_URL: "web_recharge_url",
  // 订单
  ORDER_NO: "order_no",
  STATUS: "status",
  AMOUNT: "amount",
  CHANNEL: "channel",
  QR_CODE_URL: "qr_code_url",
  EXPIRES_AT: "expires_at",
  BALANCE_AFTER: "balance_after",
  DEBT_OFFSET: "debt_offset",
  PAID_AT: "paid_at",
  CREATED_AT: "created_at",
  // 订单列表（view=orders）
  ITEMS: "items",
} as const;

const MS_PER_SECOND = 1_000;

export interface PersonalWallet {
  /** 可用余额（分）= 现金 + 赠金（UB `available`）；出图后照扣，可能为负。 */
  balanceCents: number;
  /** 其中赠金（分）；服务端没给时为 `null`，界面不显示「含赠金」。 */
  giftCents: number | null;
  /** 欠款（分，正数），下次充值自动抵扣；没有欠款时为 `null`。 */
  debtCents: number | null;
  currency: string;
}

export interface RechargeConfig {
  /** 档位（分），按服务端顺序。 */
  presetsCents: number[];
  /** 单笔下限 / 上限（分）；服务端没给时为 `null`，前端不拦，由服务端判。 */
  minCents: number | null;
  maxCents: number | null;
  /** 当前真能下单的渠道；为空时「充值」置灰。 */
  channels: RechargeChannel[];
  /** 下单是否要求实名，以及当前是否已实名（选金额前就决定要不要显示实名引导）。 */
  realNameRequired: boolean;
  realNameVerified: boolean;
  /** 订单有效期与查单间隔（毫秒）；没给时为 `null`，由调用方用兜底值。 */
  orderTtlMs: number | null;
  pollIntervalMs: number | null;
  /** 《充值说明》当前版本；下单时把用户同意的版本带上，版本变了要重新勾。
   *  没给时为 `null`：没有正文就不能勾，充值置灰（`canRecharge`）。 */
  termsVersion: string | null;
  /** 客服联系方式（一句话，原样显示）；没配时为 `null`。 */
  supportContact: string | null;
}

export interface PersonalWalletSnapshot {
  wallet: PersonalWallet;
  config: RechargeConfig;
}

export interface RechargeOrder {
  orderNo: string;
  status: RechargeOrderStatus;
  amountCents: number;
  currency: string;
  channel: RechargeChannel | null;
  /** 待支付链接文本，交给宿主画成二维码；不在界面上直接显示。 */
  payUrl: string | null;
  /** 过期时间（epoch 毫秒）；服务端没给时为 `null`。 */
  expiresAtMs: number | null;
  /** 支付成功后的余额（分）；只用于记录，界面以重拉的钱包为准。 */
  balanceAfterCents: number | null;
  /** 这笔充值抵掉的欠款（分，正数）；没有抵扣时为 `null`。 */
  debtOffsetCents: number | null;
}

type UnknownRecord = Record<string, unknown>;

function asRecord(value: unknown): UnknownRecord | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as UnknownRecord)
    : null;
}

/** UB 有的接口把对象包在 `item` 里，有的直接平铺；两种都认。 */
export function unwrapItem(value: unknown): UnknownRecord | null {
  const root = asRecord(value);
  return asRecord(root?.[WIRE.ITEM]) ?? root;
}

function stringField(record: UnknownRecord, key: string): string | null {
  const value = record[key];
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

/** 协议表的版本是整数，也兼容字符串；统一成字符串原样回传给下单接口。 */
function termsVersionField(value: unknown): string | null {
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function positiveCents(value: unknown): number | null {
  const cents = parseCents(value);
  return cents !== null && cents > 0 ? cents : null;
}

function positiveMs(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value > 0
    ? Math.round(value * MS_PER_SECOND)
    : null;
}

function parseChannels(value: unknown): RechargeChannel[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const result: RechargeChannel[] = [];
  for (const item of value) {
    if (typeof item !== "string" || !KNOWN_CHANNELS.has(item) || seen.has(item)) continue;
    seen.add(item);
    result.push(item as RechargeChannel);
  }
  return result;
}

function parsePresets(value: unknown): number[] {
  if (!Array.isArray(value)) return [];
  const result: number[] = [];
  for (const item of value) {
    const cents = positiveCents(item);
    if (cents !== null && !result.includes(cents)) result.push(cents);
  }
  return result;
}

/**
 * 充值配置。解析不出的项一律当没有；实名字段缺失时不先拦，由下单返回的 4501 兜底。
 */
export function parseRechargeConfig(body: unknown): RechargeConfig {
  const record = unwrapItem(body) ?? {};
  return {
    presetsCents: parsePresets(record[WIRE.PRESETS]),
    minCents: positiveCents(record[WIRE.MIN_AMOUNT]),
    maxCents: positiveCents(record[WIRE.MAX_AMOUNT]),
    channels: parseChannels(record[WIRE.CHANNELS]),
    realNameRequired: record[WIRE.REAL_NAME_REQUIRED] === true,
    realNameVerified: record[WIRE.REAL_NAME_VERIFIED] === true,
    orderTtlMs: positiveMs(record[WIRE.ORDER_TTL_SECONDS]),
    pollIntervalMs: positiveMs(record[WIRE.POLL_INTERVAL_SECONDS]),
    termsVersion: termsVersionField(record[WIRE.TERMS_VERSION]),
    supportContact: stringField(record, WIRE.SUPPORT_CONTACT),
  };
}

const HTTPS_PROTOCOL = "https:";

/**
 * 充值配置里的网页端充值页：是 https 就原样返回（不改写、不拼参数），没给或不是 https 返回 `null`。
 */
export function parseWebRechargeUrl(body: unknown): string | null {
  const record = unwrapItem(body);
  const raw = record ? stringField(record, WIRE.WEB_RECHARGE_URL) : null;
  if (!raw) return null;
  try {
    const url = new URL(raw);
    return url.protocol === HTTPS_PROTOCOL && url.hostname ? raw : null;
  } catch {
    return null;
  }
}

/** 配置要求实名而当前还没实名：选金额前先引导去网页实名。 */
export function needsRealName(config: RechargeConfig): boolean {
  return config.realNameRequired && !config.realNameVerified;
}

/** 钱包；余额解析不出来返回 `null`（调用方按加载失败处理）。没有钱包时 UB 各项给 0。 */
export function parseWallet(body: unknown): PersonalWallet | null {
  const item = unwrapItem(body);
  if (!item) return null;
  const balanceCents = parseCents(item[WIRE.AVAILABLE]) ?? parseCents(item[WIRE.BALANCE]);
  if (balanceCents === null) return null;
  const giftCents = parseCents(item[WIRE.GIFT_BALANCE]);
  return {
    balanceCents,
    giftCents: giftCents !== null && giftCents > 0 ? giftCents : null,
    debtCents: item[WIRE.IN_DEBT] === true ? positiveAbsCents(item[WIRE.DEBT]) : null,
    currency: stringField(item, WIRE.CURRENCY) ?? DEFAULT_CURRENCY,
  };
}

/** 欠款类金额：服务端给正给负都按绝对值，为 0 当没有。 */
function positiveAbsCents(value: unknown): number | null {
  const cents = parseCents(value);
  return cents !== null && cents !== 0 ? Math.abs(cents) : null;
}

/** 小数秒超过 3 位（UB 会带微秒，如 `08:15:03.123456Z`）时截到毫秒，只用标准规定的格式去解析。 */
const SUB_MILLISECOND_RE = /(\.\d{3})\d+/;

/** UB 的 ISO 8601 时间（UTC，`Z` 结尾，可能带微秒）转 epoch 毫秒；解析不了时返回 `null`。 */
export function parseIsoTimeMs(value: unknown): number | null {
  if (typeof value !== "string") return null;
  const ms = Date.parse(value.trim().replace(SUB_MILLISECOND_RE, "$1"));
  return Number.isFinite(ms) ? ms : null;
}

/** 订单；缺订单号、状态或金额时返回 `null`（调用方按服务端异常处理）。 */
export function parseRechargeOrder(body: unknown): RechargeOrder | null {
  const item = unwrapItem(body);
  if (!item) return null;
  const orderNo = stringField(item, WIRE.ORDER_NO);
  const status = stringField(item, WIRE.STATUS);
  const amountCents = positiveCents(item[WIRE.AMOUNT]);
  if (!orderNo || !status || !KNOWN_STATUSES.has(status) || amountCents === null) return null;
  const channel = stringField(item, WIRE.CHANNEL);
  return {
    orderNo,
    status: status as RechargeOrderStatus,
    amountCents,
    currency: stringField(item, WIRE.CURRENCY) ?? DEFAULT_CURRENCY,
    channel: channel && KNOWN_CHANNELS.has(channel) ? (channel as RechargeChannel) : null,
    payUrl: stringField(item, WIRE.QR_CODE_URL),
    expiresAtMs: parseIsoTimeMs(item[WIRE.EXPIRES_AT]),
    balanceAfterCents: parseCents(item[WIRE.BALANCE_AFTER]),
    debtOffsetCents: positiveAbsCents(item[WIRE.DEBT_OFFSET]),
  };
}

/** 订单号缩略显示时保留的头尾字符数。 */
const ORDER_NO_HEAD = 5;
const ORDER_NO_TAIL = 4;

/** 订单号太长（UB 是 `R` + 31 位十六进制），界面只显示头尾。 */
export function shortOrderNo(orderNo: string): string {
  return orderNo.length <= ORDER_NO_HEAD + ORDER_NO_TAIL + 1
    ? orderNo
    : `${orderNo.slice(0, ORDER_NO_HEAD)}…${orderNo.slice(-ORDER_NO_TAIL)}`;
}
