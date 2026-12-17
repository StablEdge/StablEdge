import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  usePromptCacheTtlStore,
  type PromptCacheTtl,
} from "../../../../stores/promptCacheTtlStore";
import { InlineAlert } from "../../../../shared/ui/InlineAlert";
import { SettingsSection, SettingsSelectRow } from "../../ui/SettingsRows";
import { SettingsLoadFailed } from "../../ui/SettingsLoadFailed";
import { SettingsLearnMore } from "../../ui/SettingsLearnMore";

/**
 * @param options 各角色指派的模型在目录里可选的缓存时长（并集，P-013）。
 *
 * 一档都没有时整节隐藏——摆了就是假控件。`auto` 在目录里没有档位，客户端算不出它最终
 * 路由到哪里。请求侧不受此影响，sidecar 一律带上 TTL，由 DAB 在真正路由到支持的站点时消费。
 *
 * 12-01：只有一行，不再挂小节标题和复述行标题的说明；行标题写全「Claude 提示词缓存时长」，
 * 两档怎么选收进了解更多。
 */
export function PromptCacheTtlSection({ options }: { options: readonly PromptCacheTtl[] }) {
  const { t } = useTranslation("settings");
  const value = usePromptCacheTtlStore((state) => state.value);
  const loaded = usePromptCacheTtlStore((state) => state.loaded);
  const loading = usePromptCacheTtlStore((state) => state.loading);
  const saving = usePromptCacheTtlStore((state) => state.saving);
  const storeError = usePromptCacheTtlStore((state) => state.error);
  const load = usePromptCacheTtlStore((state) => state.load);
  const setValue = usePromptCacheTtlStore((state) => state.setValue);
  const [failure, setFailure] = useState<string | null>(null);

  useEffect(() => {
    void load();
  }, [load]);

  const persist = async (prompt_cache_ttl: PromptCacheTtl) => {
    setFailure(null);
    try {
      await setValue(prompt_cache_ttl);
    } catch (error) {
      setFailure(t("model.promptCacheTtl.saveFailed", { error: String(error) }));
    }
  };

  if (options.length === 0) return null;

  return (
    <>
      <SettingsSection>
        {!loaded && !loading && storeError ? (
          <SettingsLoadFailed error={storeError} onRetry={() => void load()} />
        ) : (
          <SettingsSelectRow<PromptCacheTtl>
            title={t("model.promptCacheTtl.title")}
            description={
              <SettingsLearnMore title={t("model.promptCacheTtl.title")}>
                {t("model.promptCacheTtl.desc")}
              </SettingsLearnMore>
            }
            value={value}
            disabled={saving || loading || !loaded}
            options={options.map((option) => ({
              value: option,
              label: t(`model.promptCacheTtl.option.${option}`),
            }))}
            onChange={(next) => void persist(next)}
          />
        )}
      </SettingsSection>
      {failure && (
        <InlineAlert tone="danger" role="alert">
          {failure}
        </InlineAlert>
      )}
    </>
  );
}
