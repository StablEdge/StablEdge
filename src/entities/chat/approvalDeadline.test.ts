import { describe, expect, it } from "vitest";
import {
  approvalDeadlineAt,
  approvalDeadlineOf,
  isApprovalOverdue,
  releasedWhileAlive,
} from "./approvalDeadline";

const CREATED = 1_700_000_000_000;
const SECONDS = 360;
const DEADLINE = CREATED + SECONDS * 1000;

function card(metadata: Record<string, unknown>, createdAt: unknown = CREATED) {
  return { createdAt, metadata };
}

describe("approvalDeadlineAt", () => {
  it("截止时间 = createdAt + timeoutSeconds × 1000", () => {
    expect(approvalDeadlineAt(CREATED, SECONDS)).toBe(DEADLINE);
    expect(approvalDeadlineOf(card({ timeoutSeconds: SECONDS }))).toBe(DEADLINE);
  });

  it("缺 createdAt、秒数缺失 / 为 0 / 为负 / 非数字时不限时", () => {
    expect(approvalDeadlineAt(undefined, SECONDS)).toBeNull();
    expect(approvalDeadlineAt(0, SECONDS)).toBeNull();
    expect(approvalDeadlineAt(Number.NaN, SECONDS)).toBeNull();
    expect(approvalDeadlineAt(CREATED, undefined)).toBeNull();
    expect(approvalDeadlineAt(CREATED, 0)).toBeNull();
    expect(approvalDeadlineAt(CREATED, -5)).toBeNull();
    expect(approvalDeadlineAt(CREATED, "360")).toBeNull();
    expect(approvalDeadlineOf({ createdAt: CREATED })).toBeNull();
  });
});

describe("isApprovalOverdue", () => {
  const timed = card({ timeoutSeconds: SECONDS });

  it("截止前不过期，刚好到点即过期，之后一直过期", () => {
    expect(isApprovalOverdue(timed, DEADLINE - 1)).toBe(false);
    expect(isApprovalOverdue(timed, DEADLINE)).toBe(true);
    expect(isApprovalOverdue(timed, DEADLINE + 6 * 3600 * 1000)).toBe(true);
  });

  it("缺 createdAt、秒数为 0 或缺失：再久也不算过期", () => {
    const later = DEADLINE * 2;
    expect(isApprovalOverdue({ metadata: { timeoutSeconds: SECONDS } }, later)).toBe(false);
    expect(isApprovalOverdue(card({ timeoutSeconds: 0 }), later)).toBe(false);
    expect(isApprovalOverdue(card({}), later)).toBe(false);
  });

  it("不限时：不按时间判过期", () => {
    expect(isApprovalOverdue(timed, DEADLINE + 1, true)).toBe(false);
  });
});

describe("releasedWhileAlive", () => {
  it("只有落在 [createdAt, deadline) 里的「改成不限时」才撤掉这张卡的截止时间", () => {
    expect(releasedWhileAlive(undefined, CREATED, DEADLINE)).toBe(false);
    expect(releasedWhileAlive([CREATED], CREATED, DEADLINE)).toBe(true);
    expect(releasedWhileAlive([DEADLINE - 1], CREATED, DEADLINE)).toBe(true);
    // 创建之前改的（之后又改回限时），或截止时间之后才改的：卡照样按截止时间过期。
    expect(releasedWhileAlive([CREATED - 1, DEADLINE], CREATED, DEADLINE)).toBe(false);
  });
});
