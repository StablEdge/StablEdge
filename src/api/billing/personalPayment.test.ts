import { afterEach, describe, expect, it, vi } from "vitest";

// 真实模块会带进宿主 HTTP 插件和登录态；这里只看请求体怎么拼。
vi.mock("./userBackendEnvelope", async () => {
  const { UserBackendError } = await import("../auth/userBackendError");
  return {
    requestUserBackend: vi.fn(),
    isUserBackendError: (error: unknown) => error instanceof UserBackendError,
  };
});

import { USER_BACKEND_CODE } from "../auth/constants";
import { UserBackendError } from "../auth/userBackendError";
import { createRechargeOrder, fetchRechargeBills } from "./personalPayment";
import { PAYMENT_BODY, PERSONAL_PAYMENT_PATH } from "./personalPaymentContract";
import { requestUserBackend } from "./userBackendEnvelope";

const ORDER = {
  order_no: "R1",
  status: "pending",
  amount: "50.00",
  currency: "CNY",
  channel: "wechat",
  qr_code_url: "weixin://mock",
};
const INPUT = { amountCents: 5000, channel: "wechat" as const, idempotencyKey: "k-1" };

afterEach(() => {
  vi.resetAllMocks();
});

function sentBody(): Record<string, unknown> {
  const [method, path, body] = vi.mocked(requestUserBackend).mock.calls[0];
  expect(method).toBe("POST");
  expect(path).toBe(PERSONAL_PAYMENT_PATH);
  return body as Record<string, unknown>;
}

describe("createRechargeOrder", () => {
  it("带上用户勾选同意的《充值说明》版本", async () => {
    vi.mocked(requestUserBackend).mockResolvedValue(ORDER);
    await createRechargeOrder({ ...INPUT, termsVersion: "3" });
    expect(sentBody()).toMatchObject({
      [PAYMENT_BODY.AMOUNT]: "50.00",
      [PAYMENT_BODY.CHANNEL]: "wechat",
      [PAYMENT_BODY.IDEMPOTENCY_KEY]: "k-1",
      [PAYMENT_BODY.TERMS_VERSION]: "3",
    });
  });

  it("配置没下发版本时请求里不带这个字段", async () => {
    vi.mocked(requestUserBackend).mockResolvedValue(ORDER);
    await createRechargeOrder({ ...INPUT, termsVersion: null });
    expect(sentBody()).not.toHaveProperty(PAYMENT_BODY.TERMS_VERSION);
  });
});

describe("fetchRechargeBills", () => {
  const HTTP_FORBIDDEN = 403;
  const HTTP_SERVER_ERROR = 500;
  const SERVER_ERROR_CODE = 5000;

  it("没实名（4501）按没有账单处理，不当失败", async () => {
    vi.mocked(requestUserBackend).mockRejectedValue(
      new UserBackendError(
        USER_BACKEND_CODE.REAL_PERSON_REQUIRED,
        HTTP_FORBIDDEN,
        "real person required",
      ),
    );
    await expect(fetchRechargeBills()).resolves.toEqual([]);
  });

  it("其他错误照常抛出", async () => {
    const error = new UserBackendError(SERVER_ERROR_CODE, HTTP_SERVER_ERROR, "boom");
    vi.mocked(requestUserBackend).mockRejectedValue(error);
    await expect(fetchRechargeBills()).rejects.toBe(error);
  });
});
