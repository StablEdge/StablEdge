import { describe, expect, it } from "vitest";

import {
  createDabErrorDetail,
  DabHttpError,
  decideDabError,
  isBudgetRequestConflict,
  LOCAL_ERROR_CODE,
  parseDabDetailEnvelope,
  UB_ORCHESTRATION_ERROR_CODE,
} from "./index";
import { LEGACY_REQUEST_RUNNING_MESSAGE } from "./budgetRequestErrors";
import { extractHttpFailure } from "../../api/auth/httpError";

const UUID = "0123456789abcdef0123456789abcdef";

const DETAILS = {
  record_uuid: UUID,
  record_status: "running",
  current_node_keys: ["start"],
  returned_to_initiator: true,
  requested_amount: 300,
  yyyymm: 202609,
  updated_at: "2026-09-01T10:00:00Z",
};

function envelope(detail: Record<string, unknown>) {
  return parseDabDetailEnvelope({ detail });
}

describe("UB 额度申请业务码（0044）", () => {
  it("int code 6111：转成字符串，命中专门文案而不是通用错误", () => {
    const detail = envelope({ code: 6111, message: "request in progress" });
    expect(detail?.code).toBe(UB_ORCHESTRATION_ERROR_CODE.REQUEST_IN_PROGRESS);
    expect(detail && isBudgetRequestConflict(detail)).toBe(true);
    expect(decideDabError(detail!).textKey).toBe("errors.codes.budgetRequestInProgress");
  });

  it('string code "6111"：与 int 一致', () => {
    const detail = envelope({ code: "6111", message: "request in progress" });
    expect(detail?.code).toBe("6111");
    expect(detail && isBudgetRequestConflict(detail)).toBe(true);
    expect(decideDabError(detail!).textKey).toBe("errors.codes.budgetRequestInProgress");
  });

  it("带 details：解析出申请摘要（白名单字段）", () => {
    const detail = envelope({ code: 6111, message: "x", details: { ...DETAILS, secret: "s" } });
    expect(detail?.requestConflict).toEqual({
      recordUuid: UUID,
      recordStatus: "running",
      returnedToInitiator: true,
      currentNodeKeys: ["start"],
      requestedAmount: 300,
      yyyymm: 202609,
      updatedAt: "2026-09-01T10:00:00Z",
      reason: null,
      reviewerComment: null,
    });
  });

  it("无 details：requestConflict 为 null，仍判为冲突", () => {
    const detail = envelope({ code: 6111, message: "x" });
    expect(detail?.requestConflict).toBeNull();
    expect(detail && isBudgetRequestConflict(detail)).toBe(true);
  });

  it("details 缺 record_uuid：视为无明细", () => {
    const detail = envelope({ code: 6111, message: "x", details: { record_status: "running" } });
    expect(detail?.requestConflict).toBeNull();
  });

  it("6106 + 旧版重复申请 message（int / string）：兼容判为冲突", () => {
    for (const code of [6106, "6106"]) {
      const detail = envelope({ code, message: LEGACY_REQUEST_RUNNING_MESSAGE });
      expect(detail && isBudgetRequestConflict(detail)).toBe(true);
    }
  });

  it("6106 + details：判为冲突", () => {
    const detail = envelope({ code: 6106, message: "invalid", details: DETAILS });
    expect(detail && isBudgetRequestConflict(detail)).toBe(true);
  });

  it("6106 其它校验失败：不算冲突，走「申请未通过校验」文案", () => {
    const detail = envelope({ code: 6106, message: "reason too long" });
    expect(detail && isBudgetRequestConflict(detail)).toBe(false);
    expect(decideDabError(detail!).textKey).toBe("errors.codes.budgetRequestInvalid");
  });

  it("其它码不算冲突", () => {
    expect(isBudgetRequestConflict(createDabErrorDetail("6108", "dept total exceeded"))).toBe(
      false,
    );
    expect(isBudgetRequestConflict(createDabErrorDetail("", ""))).toBe(false);
  });

  it("非整数 number code 不会被收成码", () => {
    expect(envelope({ code: 61.5, message: "m" })?.code).toBe("");
  });

  it("6107 / 6108 / 6109 int code：各自命中专门文案", () => {
    const expected: Record<number, string> = {
      6107: "errors.codes.budgetRequestNotOwner",
      6108: "errors.codes.budgetDepartmentTotalExceeded",
      6109: "errors.codes.budgetNoApprover",
    };
    for (const [code, textKey] of Object.entries(expected)) {
      const detail = envelope({ code: Number(code), message: "m" });
      expect(detail?.code).toBe(code);
      expect(detail && isBudgetRequestConflict(detail)).toBe(false);
      expect(decideDabError(detail!).textKey).toBe(textKey);
    }
  });

  it("6106 / 6111 都不暂停对话队列、不自动重试", () => {
    for (const code of ["6106", "6111"]) {
      const decision = decideDabError(createDabErrorDetail(code, "m"));
      expect(decision.pausesQueue).toBe(false);
      expect(decision.retryMode).toBe("none");
    }
  });
});

const VALIDATION_ARRAY = [
  {
    type: "string_pattern_mismatch",
    loc: ["path", "record_uuid"],
    msg: "String should match pattern '^[0-9a-f]{32}$'",
    input: "<script>bad</script>",
  },
];

function failure(body: unknown, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

describe("FastAPI 422 数组 detail（0044）", () => {
  it("detail 是数组：收成本地码「请求参数无效」，不透出数组内容", () => {
    const detail = parseDabDetailEnvelope({ detail: VALIDATION_ARRAY });
    expect(detail?.code).toBe(LOCAL_ERROR_CODE.REQUEST_VALIDATION_FAILED);
    expect(detail?.message).not.toContain("record_uuid");
    expect(detail?.message).not.toContain("script");
    expect(detail?.requestConflict).toBeNull();
    const decision = decideDabError(detail!);
    expect(decision.textKey).toBe("errors.codes.requestValidationFailed");
    expect(decision.retryMode).toBe("none");
    expect(decision.pausesQueue).toBe(false);
  });

  it("空数组 / 数组元素不是对象也不会崩", () => {
    for (const value of [[], [null, 1, "x"]]) {
      expect(parseDabDetailEnvelope({ detail: value })?.code).toBe(
        LOCAL_ERROR_CODE.REQUEST_VALIDATION_FAILED,
      );
    }
  });

  it("对象 detail 不受影响", () => {
    const detail = parseDabDetailEnvelope({
      detail: { code: 6111, message: "m", details: DETAILS },
    });
    expect(detail?.code).toBe("6111");
    expect(detail?.requestConflict?.recordUuid).toBe(UUID);
  });

  it("extractHttpFailure：数组与对象两种格式都得到结构化 DabHttpError", async () => {
    const fromArray = await extractHttpFailure(failure({ detail: VALIDATION_ARRAY }, 422));
    expect(fromArray).toBeInstanceOf(DabHttpError);
    expect((fromArray as DabHttpError).httpStatus).toBe(422);
    expect((fromArray as DabHttpError).detail.code).toBe(
      LOCAL_ERROR_CODE.REQUEST_VALIDATION_FAILED,
    );
    expect(fromArray.message).not.toContain("string_pattern_mismatch");

    const fromObject = await extractHttpFailure(
      failure({ detail: { code: 6106, message: "record not returned" } }, 400),
    );
    expect(fromObject).toBeInstanceOf(DabHttpError);
    expect((fromObject as DabHttpError).detail.code).toBe("6106");
  });
});
