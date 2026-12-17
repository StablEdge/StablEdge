import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { inferenceBlockReason } from "../../../entities/quota/desktopEntitlement";
import { BUILD_CAPS } from "../../../platform/buildFlavor";
import { useEnterpriseEntitlementStore } from "../../../stores/enterpriseEntitlementStore";
import {
  useMeDisabledProviderLabel,
  useRefreshMeDisabledProviders,
} from "../../me-core/meDisabledProviders";
import {
  isAuthorizedModelKey,
  resolveThreadModelKey,
  useModelStore,
} from "../../../stores/modelStore";
import {
  isModelBlockReason,
  meModelUnavailableText,
  refreshModelForSend,
  resolveComposerBlockReason,
  sendDisabledReasonText,
  type ComposerBlockReason,
} from "../composerBlockReason";

const CATALOG_EMPTY = "empty";

interface ModelRefreshFailure {
  reason: ComposerBlockReason;
  catalogStatus: string;
}

/**
 * 输入框能不能发（从 ChatThreadView 拆出）：企业授权闸门、模型目录状态，以及模型不可用时
 * 「发送前刷新模型」的结果。模型类阻塞不锁发送按钮，发送时先刷新一次再决定。
 */
export function useComposerBlockState(threadId: string | null) {
  const { t } = useTranslation("chat");
  const modelCatalogStatus = useModelStore((s) => s.catalogStatus);
  const modelErrorCode = useModelStore((s) => s.lastErrorCode);
  const selectedModelAvailable = useModelStore((s) =>
    isAuthorizedModelKey(s.models, resolveThreadModelKey(s, threadId)),
  );
  const canUseAgent = useEnterpriseEntitlementStore((s) => s.canUseAgent);
  const canStartInference = useEnterpriseEntitlementStore((s) => s.canStartInference);
  const accountingPending = useEnterpriseEntitlementStore((s) => s.accountingPending);
  const lastErrorCode = useEnterpriseEntitlementStore((s) => s.lastErrorCode);
  // 用量结算挂起不进入闸门：计费是异步补投的，不能因为它把发送锁死（见 inferenceBlockReason）。
  const entitlementBlockReason = inferenceBlockReason({
    canUseAgent,
    canStartInference,
    lastErrorCode,
  });
  const blockReason = resolveComposerBlockReason(
    entitlementBlockReason,
    modelCatalogStatus,
    selectedModelAvailable,
    modelErrorCode,
  );

  const modelBlocked = isModelBlockReason(blockReason);
  const [modelRefreshFailure, setModelRefreshFailure] = useState<ModelRefreshFailure | null>(null);
  useEffect(() => {
    if (!modelBlocked) setModelRefreshFailure(null);
  }, [modelBlocked]);
  const recoverModel = useCallback(async () => {
    const result = await refreshModelForSend(threadId);
    if (result.ok) {
      setModelRefreshFailure(null);
      return { modelKey: result.modelKey, effort: result.effort };
    }
    setModelRefreshFailure({ reason: result.reason, catalogStatus: result.catalogStatus });
    return null;
  }, [threadId]);

  // Me 的空目录就是「还没添加供应商」或「服务商被停用了」：不等点发送，提示条一直挂着。
  const meNoModels = BUILD_CAPS.LOCAL_MODEL_CORE && modelCatalogStatus === CATALOG_EMPTY;
  useRefreshMeDisabledProviders(meNoModels);
  const meDisabled = useMeDisabledProviderLabel();
  const sendDisabledReason = modelBlocked
    ? undefined
    : sendDisabledReasonText(t, blockReason, modelCatalogStatus, meDisabled);
  const modelRefreshFailureText = modelRefreshFailure
    ? sendDisabledReasonText(
        t,
        modelRefreshFailure.reason,
        modelRefreshFailure.catalogStatus,
        meDisabled,
      )
    : meNoModels
      ? meModelUnavailableText(t, CATALOG_EMPTY, meDisabled)
      : undefined;

  return {
    canUseAgent,
    accountingPending,
    blockReason,
    modelBlocked,
    recoverModel,
    sendDisabledReason,
    modelRefreshFailureText,
  };
}
