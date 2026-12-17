import { describe, expect, it } from "vitest";

import {
  isReturnedRequest,
  normalizeRecordUuid,
  parseBudgetRequestConflictDetails,
} from "./budgetRequest";

const UUID = "0123456789abcdef0123456789abcdef";

describe("parseBudgetRequestConflictDetails（0044）", () => {
  it("非对象 / 缺 record_uuid / record_uuid 不是 32 位 hex 返回 null", () => {
    expect(parseBudgetRequestConflictDetails(null)).toBeNull();
    expect(parseBudgetRequestConflictDetails([])).toBeNull();
    expect(parseBudgetRequestConflictDetails(UUID)).toBeNull();
    expect(parseBudgetRequestConflictDetails({ record_uuid: "  " })).toBeNull();
    expect(parseBudgetRequestConflictDetails({ record_uuid: "rec-1" })).toBeNull();
    expect(parseBudgetRequestConflictDetails({ record_uuid: `${UUID}0` })).toBeNull();
  });

  it("record_uuid 大写 / 带空白时统一成小写", () => {
    expect(normalizeRecordUuid(`  ${UUID.toUpperCase()} `)).toBe(UUID);
    expect(normalizeRecordUuid(123)).toBeNull();
    expect(parseBudgetRequestConflictDetails({ record_uuid: UUID.toUpperCase() })?.recordUuid).toBe(
      UUID,
    );
  });

  describe("normalizeRecordUuid：兼容 UB 接受的多种写法", () => {
    const HYPHENATED = "01234567-89ab-cdef-0123-456789abcdef";

    it("大写 → 小写 32 位 hex", () => {
      expect(normalizeRecordUuid(UUID.toUpperCase())).toBe(UUID);
    });

    it("标准 8-4-4-4-12 连字符（含大写、首尾空白）→ 去掉连字符", () => {
      expect(normalizeRecordUuid(HYPHENATED)).toBe(UUID);
      expect(normalizeRecordUuid(` ${HYPHENATED.toUpperCase()}  `)).toBe(UUID);
      expect(parseBudgetRequestConflictDetails({ record_uuid: HYPHENATED })?.recordUuid).toBe(UUID);
    });

    it("连字符位置不对 → 拒绝", () => {
      expect(normalizeRecordUuid("0123456789-abcdef-0123-4567-89abcdef")).toBeNull();
      expect(normalizeRecordUuid("0123-4567-89ab-cdef-0123456789abcdef")).toBeNull();
      expect(normalizeRecordUuid("01234567-89abcdef-0123-456789abcdef")).toBeNull();
      expect(normalizeRecordUuid(`-${UUID}`)).toBeNull();
    });

    it("长度不对 → 拒绝", () => {
      expect(normalizeRecordUuid(UUID.slice(1))).toBeNull();
      expect(normalizeRecordUuid(`${UUID}0`)).toBeNull();
      expect(normalizeRecordUuid("01234567-89ab-cdef-0123-456789abcde")).toBeNull();
      expect(normalizeRecordUuid("01234567-89ab-cdef-0123-456789abcdef0")).toBeNull();
    });
  });

  it("只有 record_uuid 时其余字段给默认值", () => {
    expect(parseBudgetRequestConflictDetails({ record_uuid: UUID })).toEqual({
      recordUuid: UUID,
      recordStatus: "running",
      returnedToInitiator: null,
      currentNodeKeys: [],
      requestedAmount: null,
      yyyymm: null,
      updatedAt: null,
      reason: null,
      reviewerComment: null,
    });
  });

  it("解析 reason / comment（审批意见），非字符串忽略", () => {
    const parsed = parseBudgetRequestConflictDetails({
      record_uuid: UUID,
      reason: "  项目冲刺  ",
      comment: "金额过大，请拆分",
      updated_at: "2026-05-01T08:00:00Z",
    });
    expect(parsed?.reason).toBe("项目冲刺");
    expect(parsed?.reviewerComment).toBe("金额过大，请拆分");
    expect(parsed?.updatedAt).toBe("2026-05-01T08:00:00Z");
    const invalid = parseBudgetRequestConflictDetails({
      record_uuid: UUID,
      reason: 1,
      comment: {},
    });
    expect(invalid?.reason).toBeNull();
    expect(invalid?.reviewerComment).toBeNull();
  });

  it("数字字段接受整数字符串，拒绝布尔 / 非正数", () => {
    const parsed = parseBudgetRequestConflictDetails({
      record_uuid: UUID,
      requested_amount: "500",
      yyyymm: true,
    });
    expect(parsed?.requestedAmount).toBe(500);
    expect(parsed?.yyyymm).toBeNull();
    expect(
      parseBudgetRequestConflictDetails({ record_uuid: UUID, requested_amount: -1 })
        ?.requestedAmount,
    ).toBeNull();
  });

  it("current_node_keys 过滤非字符串并限长", () => {
    const parsed = parseBudgetRequestConflictDetails({
      record_uuid: UUID,
      current_node_keys: ["start", 1, "", "approve", ...Array.from({ length: 10 }, () => "x")],
    });
    expect(parsed?.currentNodeKeys.slice(0, 2)).toEqual(["start", "approve"]);
    expect(parsed?.currentNodeKeys.length).toBeLessThanOrEqual(8);
  });
});

describe("isReturnedRequest：running + start + returned_to_initiator=true 三条同时成立", () => {
  const returned = {
    record_uuid: UUID,
    record_status: "running",
    current_node_keys: ["start"],
    returned_to_initiator: true,
  };

  it("三条都满足 → 已退回", () => {
    expect(isReturnedRequest(parseBudgetRequestConflictDetails(returned))).toBe(true);
  });

  it("任何一条不满足 → 不是已退回", () => {
    const cases = [
      { ...returned, returned_to_initiator: "true" },
      { ...returned, returned_to_initiator: false },
      { ...returned, current_node_keys: ["approve"] },
      { ...returned, current_node_keys: [] },
      { ...returned, record_status: "failed" },
    ];
    for (const value of cases) {
      expect(isReturnedRequest(parseBudgetRequestConflictDetails(value))).toBe(false);
    }
    expect(isReturnedRequest(null)).toBe(false);
  });
});
