import { useCallback, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ArrowLeft } from "../../shared/ui/icons";
import { ME_MODALITY, type MeModel, type MeProvider, type MeProviderType } from "./meCoreTypes";
import { MeKeyPool } from "./MeKeyPool";
import { MeModelDetailPage } from "./MeModelDetailPage";
import { defaultCurrencyOf, meModelRowNames } from "./meModelAttrs";
import { ME_PROVIDER_STATUS_DOT, providerStatusKey } from "./MeProviderCard";
import { providerDisplayName } from "./meProviderName";
import { MeProviderRow } from "./MeProviderRow";
import { MeStatusDot } from "./MeStatusDot";
import { MeModal } from "./model-config/MeModal";
import type { MePreset } from "./model-config/mePresetTypes";
import { savedUpstreamPriceOf } from "./model-config/meUpstreamPrice";
import { ProviderLogo } from "./model-config/providerLogos";

/**
 * 服务商详情（P-018 #3，点卡片打开）。P-024 起分两页：
 * - 服务商页：头部右边「N 把已启用」「配置 Key」浮层，正文是模型连续列表，
 *   下面是服务地址和「管理服务商」（inline-v4）；
 * - 模型详情页：点模型行切过来，左上角返回箭头回服务商页；有没保存的修改时第一次返回只提示。
 * 删掉服务商以后列表里没有这一家了，外面会自动关掉窗口；删掉模型后回到服务商页。
 */
export function MeProviderDetail({
  provider,
  type,
  models,
  preset,
  onChanged,
  onClose,
}: {
  provider: MeProvider;
  type: MeProviderType | undefined;
  models: MeModel[];
  preset?: MePreset;
  onChanged: () => void;
  onClose: () => void;
}) {
  const { t, i18n } = useTranslation("settings");
  const voice = type?.modalities.includes(ME_MODALITY.VOICE) ?? false;
  const [modelId, setModelId] = useState<string | null>(null);
  const [blocked, setBlocked] = useState(false);
  const dirtyRef = useRef(false);
  const onDirty = useCallback((dirty: boolean) => {
    dirtyRef.current = dirty;
    if (!dirty) setBlocked(false);
  }, []);
  const open = (id: string | null) => {
    dirtyRef.current = false;
    setBlocked(false);
    setModelId(id);
  };
  const back = () => (dirtyRef.current && !blocked ? setBlocked(true) : open(null));
  const model = models.find((item) => item.model_id === modelId);

  if (model) {
    const { title, apiName } = meModelRowNames(model);
    return (
      <MeModal
        title={title}
        // 显示名和接口名一样时不重复写（用户 12-17 Q-615）。
        subtitle={apiName === title ? undefined : apiName}
        icon={
          <button
            type="button"
            className="flex h-full w-full items-center justify-center rounded-xl transition-colors hover:bg-surface-hover hover:text-fg"
            aria-label={t("meCore.model.back")}
            title={t("meCore.model.back")}
            onClick={back}
            data-testid="me-model-back"
          >
            <ArrowLeft size={18} />
          </button>
        }
        onClose={onClose}
        testId={`me-provider-detail-${provider.id}`}
        fitContent
      >
        <MeModelDetailPage
          key={model.revision}
          model={model}
          defaultCurrency={defaultCurrencyOf(
            models,
            models.map(savedUpstreamPriceOf).find((item) => item !== null)?.currency,
          )}
          blocked={blocked}
          onDirty={onDirty}
          onSaved={onChanged}
          onDeleted={() => {
            open(null);
            onChanged();
          }}
        />
      </MeModal>
    );
  }

  const statusKey = providerStatusKey(provider);
  const dot = ME_PROVIDER_STATUS_DOT[statusKey];
  return (
    <MeModal
      title={providerDisplayName(provider, preset, i18n.language, type?.label)}
      icon={<ProviderLogo logo={preset?.logo} size="md" />}
      titleAside={
        <>
          {dot ? (
            <MeStatusDot tone={dot}>{t(`meCore.provider.status.${statusKey}`)}</MeStatusDot>
          ) : null}
          <span className="flex-1" />
          <MeKeyPool providerId={provider.id} canTest={!voice} onChanged={onChanged} />
        </>
      }
      onClose={onClose}
      testId={`me-provider-detail-${provider.id}`}
      fitContent
    >
      <MeProviderRow
        provider={provider}
        type={type}
        preset={preset}
        models={models}
        onChanged={onChanged}
        onOpenModel={(id) => open(id)}
      />
    </MeModal>
  );
}
