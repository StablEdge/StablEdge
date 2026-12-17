/**
 * 个人充值走的 UB 接口与业务码（`src/management/payment`，路由前缀 `/payment`）。
 *
 * 个人充值与公司充值共用一组接口，带 `owner_type=user`（服务端取 token 里的用户，只能动本人的钱包和订单）：
 * - `GET /payment?owner_type=user&view=recharge_config`：充值配置（不要求实名）
 * - `GET /payment?owner_type=user&view=wallet`：余额（不要求实名）
 * - `POST /payment`（`op=recharge`）下单、`GET /payment/{order_no}` 查单、`PATCH /payment/{order_no}`（`op=cancel`）取消
 * - `GET /payment?owner_type=user&view=orders&status=paid&page=1&page_size=20`：已到账的单（消息中心账单行）
 * 口径见 UB `docs/design/personal-qr-recharge-0.4.5.md` §3。
 */

export const PERSONAL_PAYMENT_PATH = "/payment";

export const PAYMENT_VIEW = {
  WALLET: "wallet",
  RECHARGE_CONFIG: "recharge_config",
  ORDERS: "orders",
} as const;

export const PAYMENT_OP = {
  RECHARGE: "recharge",
  CANCEL: "cancel",
} as const;

/** 归属：个人钱包。 */
export const PAYMENT_OWNER_TYPE_USER = "user";

export const PAYMENT_QUERY = {
  OWNER_TYPE: "owner_type",
  VIEW: "view",
  STATUS: "status",
  PAGE: "page",
  PAGE_SIZE: "page_size",
} as const;

/** 账单只取最近一页（与 UB 列表默认页大小一致），按创建时间倒序。 */
export const BILL_PAGE = 1;
export const BILL_PAGE_SIZE = 20;

export const PAYMENT_BODY = {
  OP: "op",
  OWNER_TYPE: "owner_type",
  AMOUNT: "amount",
  CHANNEL: "channel",
  IDEMPOTENCY_KEY: "idempotency_key",
  /** 用户勾选同意的《充值说明》版本（UB 设计 v2.4 §3.3，必填；配置没下发版本时充值置灰，不会下单）。 */
  TERMS_VERSION: "terms_version",
} as const;

/** UB 支付模块业务码（按 `code` 判断，沿用的老码没有 `error` 名）。实名门禁 4501 见 `USER_BACKEND_CODE`。 */
export const PAYMENT_UB_CODE = {
  /** 取消时订单已到账（409）：按「已到账」处理。 */
  ORDER_ALREADY_PAID: 4304,
  /** 订单不存在或不是本人的（404）：查单时按订单已关闭处理。 */
  ORDER_NOT_FOUND: 4306,
  /** 渠道没有可用的适配器（400，服务端没开这个渠道或配置不对）：不产生订单，按「渠道暂时用不了」处理。 */
  CHANNEL_NOT_CONFIGURED: 4308,
  /** 渠道下单失败（502）：不产生订单，换新键重试。 */
  PROVIDER_FAILED: 4309,
  /** 金额不合法（400）：超范围、超过两位小数、不是数字。 */
  AMOUNT_INVALID: 4320,
  /** 渠道不可用（400）。 */
  CHANNEL_UNAVAILABLE: 4321,
  /** 《充值说明》没勾或版本不是当前的（400，PERSONAL_RECHARGE_TERMS_REQUIRED）：重拉配置、重新勾。 */
  TERMS_REQUIRED: 4322,
  /** 待支付单超过上限（429）。 */
  PENDING_LIMIT: 4323,
  /** 代登录或只读 token 不能下单、取消（403）。 */
  READ_ONLY_SESSION: 4324,
  /** 同一个幂等键换了金额或渠道（409）。 */
  IDEMPOTENCY_CONFLICT: 4325,
} as const;

function viewPath(view: string): string {
  const query = new URLSearchParams({
    [PAYMENT_QUERY.OWNER_TYPE]: PAYMENT_OWNER_TYPE_USER,
    [PAYMENT_QUERY.VIEW]: view,
  });
  return `${PERSONAL_PAYMENT_PATH}?${query.toString()}`;
}

export function walletPath(): string {
  return viewPath(PAYMENT_VIEW.WALLET);
}

export function rechargeConfigPath(): string {
  return viewPath(PAYMENT_VIEW.RECHARGE_CONFIG);
}

/** 某个状态的订单列表第一页（账单用 `paid`）。 */
export function ordersPath(status: string): string {
  const query = new URLSearchParams({
    [PAYMENT_QUERY.OWNER_TYPE]: PAYMENT_OWNER_TYPE_USER,
    [PAYMENT_QUERY.VIEW]: PAYMENT_VIEW.ORDERS,
    [PAYMENT_QUERY.STATUS]: status,
    [PAYMENT_QUERY.PAGE]: String(BILL_PAGE),
    [PAYMENT_QUERY.PAGE_SIZE]: String(BILL_PAGE_SIZE),
  });
  return `${PERSONAL_PAYMENT_PATH}?${query.toString()}`;
}

export function orderPath(orderNo: string): string {
  return `${PERSONAL_PAYMENT_PATH}/${encodeURIComponent(orderNo)}`;
}

export function orderQueryPath(orderNo: string): string {
  const query = new URLSearchParams({ [PAYMENT_QUERY.OWNER_TYPE]: PAYMENT_OWNER_TYPE_USER });
  return `${orderPath(orderNo)}?${query.toString()}`;
}
