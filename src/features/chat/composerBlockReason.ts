/**
 * 发送闸门原因 → 输入框禁用提示文案（纯函数，便于单测与复用）。
 */
import type { TFunction } from "i18next";
import { DAB_ERROR_CODE } from "../../entities/errors";
import type { InferenceBlockReason } from "../../entities/quota/desktopEntitlement";
import { BUILD_CAPS } from "../../platform/buildFlavor";
import {
  isAuthorizedModelKey,
  resolveThreadModelKey,
  useModelStore,
} from "../../stores/modelStore";
import { resolveThreadEffort } from "../../stores/threadEffort";
import type { MeDisabledProviders } from "../me-core/meDisabledProviders";

export type ComposerBlockReason =
  | Exclude<InferenceBlockReason, null>
  | "model_unavailable"
  | "model_unselected"
  | null;

/**
 * `modelErrorCode` 是模型目录最后一次失败的码：个人对话没放开（Q-305）时目录也是 403，
 * 这时按「个人对话未开放」锁发送，不显示「模型策略不可用」。
 */
export function resolveComposerBlockReason(
  entitlementBlockReason: InferenceBlockReason,
  modelCatalogStatus: string,
  selectedModelAvailable: boolean,
  modelErrorCode: string | null = null,
): ComposerBlockReason {
  if (entitlementBlockReason) return entitlementBlockReason;
  if (modelErrorCode === DAB_ERROR_CODE.PERSONAL_CHAT_NOT_ENABLED) {
    return "personal_chat_not_enabled";
  }
  if (modelCatalogStatus === "unavailable" || modelCatalogStatus === "empty") {
    return "model_unavailable";
  }
  return selectedModelAvailable ? null : "model_unselected";
}

/** 模型目录类原因只是本地快照过期，刷新一次目录就可能解开，不应把发送按钮锁死。 */
export function isModelBlockReason(reason: ComposerBlockReason): boolean {
  return reason === "model_unavailable" || reason === "model_unselected";
}

export type ModelRefreshResult =
  | { ok: true; modelKey: string; effort: string | null }
  | { ok: false; reason: ComposerBlockReason; catalogStatus: string };

/**
 * 发送前重拉模型目录并按最新快照重新解析本对话的模型：目录会剔除已下线模型的
 * 对话记录，对话随之回退到默认模型。
 */
export async function refreshModelForSend(threadId: string | null): Promise<ModelRefreshResult> {
  await useModelStore.getState().loadModels();
  const state = useModelStore.getState();
  const modelKey = resolveThreadModelKey(state, threadId);
  const reason = resolveComposerBlockReason(
    null,
    state.catalogStatus,
    isAuthorizedModelKey(state.models, modelKey),
    state.lastErrorCode,
  );
  if (reason) return { ok: false, reason, catalogStatus: state.catalogStatus };
  return {
    ok: true,
    modelKey,
    effort: resolveThreadEffort(state, threadId, modelKey),
  };
}

export function sendDisabledReasonText(
  t: TFunction,
  blockReason: ComposerBlockReason,
  modelCatalogStatus: string,
  meDisabledProviders: MeDisabledProviders | null = null,
): string | undefined {
  switch (blockReason) {
    case "quota_exhausted":
      return t("input.quotaExhausted");
    case "company_balance_insufficient":
      return t("errors.codes.companyBalanceInsufficient");
    case "entitlement_unavailable":
      return t("input.entitlementUnavailable");
    case "agent_access_denied":
      return t("input.agentAccessDenied");
    case "product_disabled":
      return t("quota.errors.productDisabled");
    case "personal_chat_not_enabled":
      return t("composer.personalChatNotEnabled");
    case "real_name_required":
      return t("errors.codes.realNameRequired");
    case "personal_balance_insufficient":
      return t("errors.codes.personalBalanceInsufficient");
    case "no_available_models":
      return t("errors.codes.noAvailableModels");
    case "user_not_usable":
      return t("errors.codes.userNotUsable");
    case "model_unavailable":
      if (BUILD_CAPS.LOCAL_MODEL_CORE) {
        return meModelUnavailableText(t, modelCatalogStatus, meDisabledProviders);
      }
      return t(
        modelCatalogStatus === "empty"
          ? "errors.codes.modelNotAssigned"
          : "errors.codes.modelPolicyUnavailable",
      );
    case "model_unselected":
      return t("input.selectModel");
    default:
      return undefined;
  }
}

/**
 * 本地模型核心（Me）没有「分配给你」「模型策略」：目录为空就是还没添加供应商和 Key，
 * 读不到目录就是核心还没就绪。文案与右上角、模型页共用 settings 里的 meCore 键。
 * 目录为空但有服务商被停用时（`disabledProviders` 是它们连起来的名字和家数），说「X 已停用」而不是
 * 「去添加」（P-006）；家数选单复数，英文「A and B are disabled」。
 */
export function meModelUnavailableText(
  t: TFunction,
  modelCatalogStatus: string,
  disabledProviders: MeDisabledProviders | null = null,
): string {
  if (modelCatalogStatus !== "empty") return t("meCore.providers.notReady", { ns: "settings" });
  if (disabledProviders) {
    return t("meCore.status.providerDisabled", {
      ns: "settings",
      names: disabledProviders.names,
      count: disabledProviders.count,
    });
  }
  return t("meCore.status.noModels", { ns: "settings" });
}
