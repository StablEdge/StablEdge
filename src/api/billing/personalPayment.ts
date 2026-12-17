/**
 * 个人充值的 UB 调用：读钱包与配置、下单、查单、取消、读账单（已到账的单）。
 *
 * 不会自动重发下单：幂等键由调用方给。网络重试用同一个键（服务端返回同一张单），
 * 每次「生成付款码」用新键。
 */
import { centsToDecimal } from "../../entities/billing/money";
import {
  parseRechargeConfig,
  parseRechargeOrder,
  parseWebRechargeUrl,
  parseWallet,
  type PersonalWalletSnapshot,
  type RechargeChannel,
  RECHARGE_ORDER_STATUS,
  type RechargeOrder,
} from "../../entities/billing/personalRecharge";
import { parseRechargeBills, type RechargeBill } from "../../entities/billing/rechargeBill";
import {
  orderPath,
  orderQueryPath,
  ordersPath,
  PAYMENT_BODY,
  PAYMENT_OP,
  PAYMENT_OWNER_TYPE_USER,
  PERSONAL_PAYMENT_PATH,
  rechargeConfigPath,
  walletPath,
} from "./personalPaymentContract";
import { USER_BACKEND_CODE } from "../auth/constants";
import { isUserBackendError, requestUserBackend } from "./userBackendEnvelope";

/** 服务端回了 2xx，但内容缺关键字段。 */
export class PersonalPaymentMalformedError extends Error {
  constructor(what: string) {
    super(`personal payment response malformed: ${what}`);
    this.name = "PersonalPaymentMalformedError";
  }
}

/** 余额 + 充值配置（两个接口并发，都不要求实名）。 */
export async function fetchPersonalWallet(): Promise<PersonalWalletSnapshot> {
  const [walletBody, configBody] = await Promise.all([
    requestUserBackend<unknown>("GET", walletPath()),
    requestUserBackend<unknown>("GET", rechargeConfigPath()),
  ]);
  const wallet = parseWallet(walletBody);
  if (!wallet) throw new PersonalPaymentMalformedError("wallet");
  return { wallet, config: parseRechargeConfig(configBody) };
}

/** 网页端充值页地址（充值配置的 `web_recharge_url`，只认 https）；没配时为 `null`。 */
export async function fetchWebRechargeUrl(): Promise<string | null> {
  return parseWebRechargeUrl(await requestUserBackend<unknown>("GET", rechargeConfigPath()));
}

export interface CreateRechargeInput {
  amountCents: number;
  channel: RechargeChannel;
  idempotencyKey: string;
  /** 用户勾选同意的《充值说明》版本；配置没下发版本时为 `null`，请求里不带。 */
  termsVersion: string | null;
}

export async function createRechargeOrder(input: CreateRechargeInput): Promise<RechargeOrder> {
  const body = {
    [PAYMENT_BODY.OP]: PAYMENT_OP.RECHARGE,
    [PAYMENT_BODY.OWNER_TYPE]: PAYMENT_OWNER_TYPE_USER,
    [PAYMENT_BODY.AMOUNT]: centsToDecimal(input.amountCents),
    [PAYMENT_BODY.CHANNEL]: input.channel,
    [PAYMENT_BODY.IDEMPOTENCY_KEY]: input.idempotencyKey,
    ...(input.termsVersion ? { [PAYMENT_BODY.TERMS_VERSION]: input.termsVersion } : {}),
  };
  const order = parseRechargeOrder(
    await requestUserBackend<unknown>("POST", PERSONAL_PAYMENT_PATH, body),
  );
  if (!order?.payUrl) throw new PersonalPaymentMalformedError("order");
  return order;
}

export async function fetchRechargeOrder(orderNo: string): Promise<RechargeOrder> {
  const order = parseRechargeOrder(
    await requestUserBackend<unknown>("GET", orderQueryPath(orderNo)),
  );
  if (!order) throw new PersonalPaymentMalformedError("order");
  return order;
}

/**
 * 最近一页已到账的单，按到账时间倒序。
 * 订单列表不在实名豁免里：没实名的人回 403 / 4501。没实名就不可能充过值，按空列表处理。
 */
export async function fetchRechargeBills(): Promise<RechargeBill[]> {
  let body: unknown;
  try {
    body = await requestUserBackend<unknown>("GET", ordersPath(RECHARGE_ORDER_STATUS.PAID));
  } catch (error) {
    if (isUserBackendError(error) && error.code === USER_BACKEND_CODE.REAL_PERSON_REQUIRED)
      return [];
    throw error;
  }
  const bills = parseRechargeBills(body);
  if (!bills) throw new PersonalPaymentMalformedError("orders");
  return bills;
}

/** 尽量取消；失败不影响界面（码过期后服务端也会自己关单）。 */
export async function cancelRechargeOrder(orderNo: string): Promise<void> {
  await requestUserBackend<unknown>("PATCH", orderPath(orderNo), {
    [PAYMENT_BODY.OP]: PAYMENT_OP.CANCEL,
    [PAYMENT_BODY.OWNER_TYPE]: PAYMENT_OWNER_TYPE_USER,
  });
}
