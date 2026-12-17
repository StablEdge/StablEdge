/**
 * 派发白名单的纯函数：同事标识比对不受连字符和大小写影响；条目状态；剩余名额；到期时刻取本机当天
 * 23:59:59；宿主错误码归成界面要区分的原因。
 */
import { describe, expect, it } from "vitest";
import { ERROR_CODE } from "../../../platform/errorCodes";
import { CommandError } from "../../../platform/invoke";
import {
  allowlistEntryStatus,
  allowlistFailureOf,
  allowlistRetryable,
  endOfLocalDay,
  expiresAfterDays,
  findAllowlistEntry,
  normalizeUserUuid,
  remainingAllowlistSlots,
} from "./allowlistLogic";
import {
  LIN_UUID,
  ZHOU_UUID,
  ZHOU_UUID_DASHED,
  allowlistEntry,
  allowlistView,
} from "./allowlistTestFixtures";
import { ALLOWLIST_ENTRY_STATUS, ALLOWLIST_ERROR_CODE, ALLOWLIST_FAILURE } from "./constants";

function hostError(code: string, retryable = false): CommandError {
  return new CommandError({ code, message: "x", retryable });
}

describe("同事标识比对", () => {
  it("去连字符、转小写", () => {
    expect(normalizeUserUuid(ZHOU_UUID_DASHED)).toBe(ZHOU_UUID);
    expect(normalizeUserUuid(ZHOU_UUID)).toBe(ZHOU_UUID);
  });

  it("名册里带连字符的写法也能找到名单里的那一条", () => {
    const view = allowlistView([allowlistEntry(), allowlistEntry({ userUuid: LIN_UUID })]);
    expect(findAllowlistEntry(view, ZHOU_UUID_DASHED)?.userUuid).toBe(ZHOU_UUID);
    expect(findAllowlistEntry(view, LIN_UUID)?.userUuid).toBe(LIN_UUID);
  });

  it("不在名单、名单还没读到都返回 null", () => {
    expect(findAllowlistEntry(allowlistView([]), ZHOU_UUID)).toBeNull();
    expect(findAllowlistEntry(null, ZHOU_UUID)).toBeNull();
  });

  it("已到期的条目也找得到（用于续期）", () => {
    const view = allowlistView([allowlistEntry({ expiresAt: 1, expired: true })]);
    expect(findAllowlistEntry(view, ZHOU_UUID)?.expired).toBe(true);
  });
});

describe("条目状态与名额", () => {
  it("有效、已到期、已离开企业", () => {
    expect(allowlistEntryStatus(allowlistEntry())).toBe(ALLOWLIST_ENTRY_STATUS.valid);
    expect(allowlistEntryStatus(allowlistEntry({ expired: true }))).toBe(
      ALLOWLIST_ENTRY_STATUS.expired,
    );
    expect(allowlistEntryStatus(allowlistEntry({ active: false }))).toBe(
      ALLOWLIST_ENTRY_STATUS.left,
    );
  });

  it("既到期又离开企业的按已离开企业", () => {
    expect(allowlistEntryStatus(allowlistEntry({ expired: true, active: false }))).toBe(
      ALLOWLIST_ENTRY_STATUS.left,
    );
  });

  it("已到期、已离开企业的仍占名额", () => {
    const entries = [
      allowlistEntry(),
      allowlistEntry({ userUuid: LIN_UUID, expired: true, active: false }),
    ];
    expect(remainingAllowlistSlots(allowlistView(entries, 3))).toBe(1);
    expect(remainingAllowlistSlots(allowlistView(entries, 2))).toBe(0);
  });

  it("上限被调小到比现有条目还少时，剩余名额是 0 不是负数", () => {
    const entries = [allowlistEntry(), allowlistEntry({ userUuid: LIN_UUID })];
    expect(remainingAllowlistSlots(allowlistView(entries, 1))).toBe(0);
  });
});

describe("到期时刻", () => {
  // 都用本机时区的构造函数，换时区跑结果不变。
  const at = (y: number, m: number, d: number, h = 0, min = 0, s = 0) =>
    new Date(y, m - 1, d, h, min, s).getTime();

  it("自己选的到期日取当天 23:59:59", () => {
    expect(endOfLocalDay(at(2026, 11, 20))).toBe(at(2026, 11, 20, 23, 59, 59));
    expect(endOfLocalDay(at(2026, 11, 20, 23, 59, 59))).toBe(at(2026, 11, 20, 23, 59, 59));
  });

  it("7 天：从今天起第 7 天的 23:59:59，与此刻几点无关", () => {
    const end = at(2026, 11, 22, 23, 59, 59);
    expect(expiresAfterDays(7, at(2026, 11, 15, 0, 0, 1))).toBe(end);
    expect(expiresAfterDays(7, at(2026, 11, 15, 18, 25))).toBe(end);
  });

  it("跨月、跨年", () => {
    expect(expiresAfterDays(7, at(2026, 11, 28, 9))).toBe(at(2026, 12, 5, 23, 59, 59));
    expect(expiresAfterDays(30, at(2026, 12, 15, 9))).toBe(at(2027, 1, 14, 23, 59, 59));
  });

  it("算出来的到期时刻总晚于当前", () => {
    const now = at(2026, 11, 15, 23, 59, 58);
    expect(expiresAfterDays(7, now)).toBeGreaterThan(now);
    expect(endOfLocalDay(now)).toBeGreaterThan(now);
  });
});

describe("失败原因", () => {
  it("四种业务错误各归一种原因", () => {
    expect(allowlistFailureOf(hostError(ALLOWLIST_ERROR_CODE.expiresInvalid))).toBe(
      ALLOWLIST_FAILURE.expiresInvalid,
    );
    expect(allowlistFailureOf(hostError(ALLOWLIST_ERROR_CODE.self))).toBe(ALLOWLIST_FAILURE.self);
    expect(allowlistFailureOf(hostError(ALLOWLIST_ERROR_CODE.notMember))).toBe(
      ALLOWLIST_FAILURE.notMember,
    );
    expect(allowlistFailureOf(hostError(ALLOWLIST_ERROR_CODE.full))).toBe(ALLOWLIST_FAILURE.full);
  });

  it("连不上后端归离线，可以重试；后端拒绝不可重试", () => {
    const offline = hostError(ALLOWLIST_ERROR_CODE.ubUnavailable, true);
    expect(allowlistFailureOf(offline)).toBe(ALLOWLIST_FAILURE.offline);
    expect(allowlistRetryable(offline)).toBe(true);
    const rejected = hostError(ALLOWLIST_ERROR_CODE.ubRejected);
    expect(allowlistFailureOf(rejected)).toBe(ALLOWLIST_FAILURE.rejected);
    expect(allowlistRetryable(rejected)).toBe(false);
  });

  it("同事标识不合法", () => {
    expect(allowlistFailureOf(hostError(ERROR_CODE.VALIDATION_FAILED))).toBe(
      ALLOWLIST_FAILURE.invalidUser,
    );
  });

  it("认不出的错误码、不是宿主错误的异常都归未知，且不算可重试", () => {
    expect(allowlistFailureOf(hostError("SOME_OTHER_HOST_CODE"))).toBe(ALLOWLIST_FAILURE.unknown);
    expect(allowlistFailureOf(new Error("boom"))).toBe(ALLOWLIST_FAILURE.unknown);
    expect(allowlistFailureOf(null)).toBe(ALLOWLIST_FAILURE.unknown);
    expect(allowlistRetryable(new Error("boom"))).toBe(false);
  });
});
