import { useCallback, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { logger } from "../../../platform/log";
import { Check, Cpu } from "../../../shared/ui/icons";
import { RingSpinner } from "../../../shared/ui/RingSpinner";
import { useModelStore } from "../../../stores/modelStore";
import { listProviders } from "../meCoreApi";
import { ME_CORE_STATE, coreState, useMeCoreStatusStore } from "../meCoreStatusStore";
import type { MeProvider } from "../meCoreTypes";
import { providerDisplayName } from "../meProviderName";
import { mePresetApi } from "../model-config/mePresetApi";
import type { MeLocalService, MePreset } from "../model-config/mePresetTypes";
import { MePresetDrawer } from "../model-config/MePresetDrawer";
import { MePresetPicker } from "../model-config/MePresetPicker";
import { ProviderLogo } from "../model-config/providerLogos";

export const ME_ONBOARDING_MODEL_STEP_TEST_ID = "onboarding-me-model";

/** 引导里汇报给确认页的一行：已接入的服务商名和模型总数。 */
export interface MeOnboardingModelSummary {
  names: string[];
  modelCount: number;
}

/**
 * 首次配置的「接入模型」一步（StablEdge Me，用户 12-12 定：第 3 步，可以跳过）。
 * 服务商列表和设置 › 模型里「添加供应商」是同一份预设与同一个添加窗口（公共模态窗），
 * 保存后重读已接入的服务商并刷新模型目录；核心还在启动时只显示等待，不拦「下一步」。
 */
export function MeOnboardingModelStep({
  onSummaryChange,
}: {
  onSummaryChange: (summary: MeOnboardingModelSummary) => void;
}) {
  const { t, i18n } = useTranslation("onboarding");
  const ready = useMeCoreStatusStore((s) => coreState(s.status) === ME_CORE_STATE.READY);
  const loadModels = useModelStore((s) => s.loadModels);
  const [presets, setPresets] = useState<MePreset[]>([]);
  const [providers, setProviders] = useState<MeProvider[]>([]);
  const [localServices, setLocalServices] = useState<MeLocalService[]>([]);
  const [picked, setPicked] = useState<MePreset | null>(null);

  const reload = useCallback(async () => {
    try {
      const [nextPresets, nextProviders] = await Promise.all([
        mePresetApi().listPresets(),
        listProviders(),
      ]);
      setPresets(nextPresets ?? []);
      setProviders(nextProviders);
    } catch (error) {
      logger.warn("[me-core] onboarding provider list failed", { error });
    }
  }, []);

  useEffect(() => {
    if (!ready) return;
    void reload();
    mePresetApi()
      .listLocalServices()
      .then(setLocalServices)
      .catch((error: unknown) => logger.warn("[me-core] local service probe failed", { error }));
  }, [ready, reload]);

  const nameOf = useCallback(
    (provider: MeProvider) =>
      providerDisplayName(
        provider,
        presets.find((item) => item.id === provider.preset),
        i18n.language,
      ),
    [presets, i18n.language],
  );

  useEffect(() => {
    onSummaryChange({
      names: providers.map(nameOf),
      modelCount: providers.reduce((sum, item) => sum + item.model_count, 0),
    });
  }, [providers, nameOf, onSummaryChange]);

  const takenIds = useMemo(() => new Set(providers.map((item) => item.id)), [providers]);
  const addedPresets = useMemo(
    () => new Set(providers.map((item) => item.preset).filter((id): id is string => Boolean(id))),
    [providers],
  );
  const presetOf = (id: string | null | undefined) => presets.find((item) => item.id === id);

  return (
    <div data-testid={ME_ONBOARDING_MODEL_STEP_TEST_ID} className="space-y-5">
      <div className="mb-2 flex items-center gap-3">
        <Cpu size={20} className="text-brand-500" />
        <h2 className="text-subtitle font-medium text-fg">{t("model.title")}</h2>
      </div>
      {/* 没接入时不写说明，按钮已经说清楚（用户 12-17 Q-615）。 */}
      {providers.length > 0 ? (
        <p className="-mt-3 text-body text-fg-muted">{t("model.descDone")}</p>
      ) : null}

      {providers.map((provider) => (
        <div
          key={provider.id}
          className="flex items-center gap-3 rounded-xl bg-chat-inset px-4 py-3"
        >
          <ProviderLogo logo={presetOf(provider.preset)?.logo} size="md" />
          {/* 名字和模型数同一行（用户 12-17 Q-615）。 */}
          <div className="min-w-0 flex-1 truncate text-body font-medium text-fg">
            {nameOf(provider)}
          </div>
          <span className="shrink-0 text-caption text-fg-muted">
            {t("model.modelCount", { count: provider.model_count })}
          </span>
          <span className="flex items-center gap-1 text-caption text-fg-secondary">
            <Check size={14} />
            {t("model.connected")}
          </span>
        </div>
      ))}

      {!ready ? (
        <div className="flex items-center gap-2 text-caption text-fg-subtle">
          <RingSpinner size={14} />
          {t("model.coreStarting")}
        </div>
      ) : (
        <div className="space-y-3">
          <MePresetPicker
            presets={presets}
            localServices={localServices}
            addedPresets={addedPresets}
            onPick={setPicked}
          />
        </div>
      )}

      {picked ? (
        <MePresetDrawer
          key={picked.id}
          preset={picked}
          takenIds={takenIds}
          onClose={() => setPicked(null)}
          onSaved={() => {
            setPicked(null);
            void reload();
            void loadModels();
          }}
        />
      ) : null}
    </div>
  );
}
