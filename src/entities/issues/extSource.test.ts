import { describe, expect, it } from "vitest";
import {
  EXT_ERROR,
  EXT_REASON_MAX,
  extFailureKind,
  extKindKey,
  isDecisionKind,
  isReasonValid,
  reasonLength,
  voidedReasonKey,
} from "./extSource";

describe("extSource", () => {
  it("拒绝原因去掉首尾空白后要 1–500 字，按码点计数", () => {
    expect(isReasonValid("")).toBe(false);
    expect(isReasonValid("   ")).toBe(false);
    expect(isReasonValid("材料不全")).toBe(true);
    expect(isReasonValid("字".repeat(EXT_REASON_MAX))).toBe(true);
    expect(isReasonValid("字".repeat(EXT_REASON_MAX + 1))).toBe(false);
    expect(reasonLength("  😀a  ")).toBe(2);
  });

  it("错误码落到对应的一屏，认不出的都算失败", () => {
    expect(extFailureKind(EXT_ERROR.NOT_DECIDABLE)).toBe("notDecidable");
    expect(extFailureKind(EXT_ERROR.DECISION_IN_PROGRESS)).toBe("running");
    expect(extFailureKind(EXT_ERROR.DECISION_CONFLICT)).toBe("conflict");
    expect(extFailureKind(EXT_ERROR.WRITE_UNCONFIRMED)).toBe("unconfirmed");
    expect(extFailureKind(EXT_ERROR.SYNC_NETWORK)).toBe("failed");
    expect(extFailureKind("SOMETHING_ELSE")).toBe("failed");
  });

  it("类型文案后缀：合并请求叫 review，只有审批和审查算要决定的", () => {
    expect(extKindKey("change_request")).toBe("review");
    expect(extKindKey("approval")).toBe("approval");
    expect(extKindKey(null)).toBe("task");
    expect(isDecisionKind("approval")).toBe(true);
    expect(isDecisionKind("change_request")).toBe(true);
    expect(isDecisionKind("issue")).toBe(false);
  });

  it("宿主收起原因的文案后缀", () => {
    expect(voidedReasonKey("ext_decided", "reject")).toBe("ext_decided.reject");
    expect(voidedReasonKey("ext_decided", null)).toBe("ext_decided.other");
    expect(voidedReasonKey("superseded", null)).toBe("superseded");
    expect(voidedReasonKey(null, null)).toBe("expired");
  });
});
