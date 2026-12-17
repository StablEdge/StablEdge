/**
 * 个人账号（Q-305）发送闸门：后台没放开个人对话时，模型目录同样 403，按「个人对话未开放」锁发送，
 * 不显示「模型策略不可用」，也不当成模型类原因（那类会在发送前重拉目录）。
 */
import type { TFunction } from "i18next";
import { describe, expect, it } from "vitest";
import { DAB_ERROR_CODE } from "../../entities/errors";
import { inferenceBlockReason } from "../../entities/quota/desktopEntitlement";
import {
  isModelBlockReason,
  resolveComposerBlockReason,
  sendDisabledReasonText,
} from "./composerBlockReason";

const t = ((key: string) => key) as unknown as TFunction;

describe("inferenceBlockReason · 个人账号", () => {
  it("个人账号的拒绝码各有自己的原因，不混成额度用尽或无权限", () => {
    const cases: Array<[string, boolean, string]> = [
      [DAB_ERROR_CODE.PERSONAL_CHAT_NOT_ENABLED, false, "personal_chat_not_enabled"],
      [DAB_ERROR_CODE.REAL_NAME_REQUIRED, true, "real_name_required"],
      [DAB_ERROR_CODE.PERSONAL_BALANCE_INSUFFICIENT, true, "personal_balance_insufficient"],
      [DAB_ERROR_CODE.NO_AVAILABLE_MODELS, true, "no_available_models"],
      [DAB_ERROR_CODE.USER_NOT_USABLE, false, "user_not_usable"],
      [DAB_ERROR_CODE.USER_IDENTITY_REQUIRED, false, "user_not_usable"],
    ];
    for (const [lastErrorCode, canUseAgent, reason] of cases) {
      expect(inferenceBlockReason({ canUseAgent, canStartInference: false, lastErrorCode })).toBe(
        reason,
      );
    }
  });

  it("快照已经放行时，残留的码不挡发送", () => {
    expect(
      inferenceBlockReason({
        canUseAgent: true,
        canStartInference: true,
        lastErrorCode: DAB_ERROR_CODE.REAL_NAME_REQUIRED,
      }),
    ).toBeNull();
  });
});

describe("resolveComposerBlockReason · 个人账号", () => {
  it("目录因个人对话未开放失败：锁发送，不报模型策略不可用", () => {
    const reason = resolveComposerBlockReason(
      null,
      "unavailable",
      false,
      DAB_ERROR_CODE.PERSONAL_CHAT_NOT_ENABLED,
    );
    expect(reason).toBe("personal_chat_not_enabled");
    expect(isModelBlockReason(reason)).toBe(false);
    expect(sendDisabledReasonText(t, reason, "unavailable")).toBe(
      "composer.personalChatNotEnabled",
    );
  });

  it("权益给出的原因优先于目录", () => {
    expect(resolveComposerBlockReason("real_name_required", "ready", true, null)).toBe(
      "real_name_required",
    );
  });

  it("其它目录失败照旧是模型类原因", () => {
    expect(resolveComposerBlockReason(null, "unavailable", false, "PROVIDER_ERROR")).toBe(
      "model_unavailable",
    );
  });

  it("每个个人原因都有输入框禁用文案", () => {
    const expected: Array<[Parameters<typeof sendDisabledReasonText>[1], string]> = [
      ["real_name_required", "errors.codes.realNameRequired"],
      ["personal_balance_insufficient", "errors.codes.personalBalanceInsufficient"],
      ["no_available_models", "errors.codes.noAvailableModels"],
      ["user_not_usable", "errors.codes.userNotUsable"],
    ];
    for (const [reason, key] of expected) {
      expect(sendDisabledReasonText(t, reason, "ready")).toBe(key);
    }
  });
});
