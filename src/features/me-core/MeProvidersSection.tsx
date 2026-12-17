import { useCallback, useContext, useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { InlineAlert } from "../../shared/ui/InlineAlert";
import { RingSpinner } from "../../shared/ui/RingSpinner";
import { useModelStore } from "../../stores/modelStore";
import { SettingsActionButton, SettingsSection } from "../settings/ui/SettingsRows";
import { meConfigErrorText } from "./meConfigErrorText";
import { useMeDisabledProvidersStore } from "./meDisabledProviders";
import { listModels, listProviders, listProviderTypes } from "./meCoreApi";
import { ME_CORE_STATE, coreState, useMeCoreStatusStore } from "./meCoreStatusStore";
import type { MeModel, MeProvider, MeProviderType } from "./meCoreTypes";
import { MeCoreStatusNotice } from "./MeCoreStatusNotice";
import { MeModelTabActionSlot } from "./MeModelPageTabs";
import { MeAddProviderFlow } from "./model-config/MeAddProviderFlow";
import { mePresetApi } from "./model-config/mePresetApi";
import type { MePreset } from "./model-config/mePresetTypes";
import { MeProviderCard } from "./MeProviderCard";
import { MeProviderDetail } from "./MeProviderDetail";
import { MeProviderForm } from "./MeProviderForm";
import { providerDisplayName } from "./meProviderName";

/**
 * 「模型与供应商」（StablEdge Me，挂在设置 › 模型页最上面）：列出供应商与状态，添加 / 测试 / 更换 Key /
 * 信任地址 / 停用 / 删除。任何写入后重读列表（revision 是整份文件的）并刷新模型目录。
 *
 * 添加走模型配置页 v3：核心有服务商预设时打开「添加模型服务商」抽屉；老核心没有预设接口（404）时
 * 退回按类型填表，还没有供应商时直接展开表单作为首次使用的向导。
 */
export function MeProvidersSection() {
  const { t, i18n } = useTranslation("settings");
  const ready = useMeCoreStatusStore((s) => coreState(s.status) === ME_CORE_STATE.READY);
  const loadModels = useModelStore((s) => s.loadModels);
  const [types, setTypes] = useState<MeProviderType[]>([]);
  /** null = 核心没有预设接口，走旧表单。 */
  const [presets, setPresets] = useState<MePreset[] | null>(null);
  const [providers, setProviders] = useState<MeProvider[] | null>(null);
  const [models, setModels] = useState<MeModel[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  /** 打开详情的服务商；删掉后列表里找不到它，详情自然关掉。 */
  const [openId, setOpenId] = useState<string | null>(null);
  const tabActionSlot = useContext(MeModelTabActionSlot);

  const reload = useCallback(async () => {
    try {
      const [nextTypes, nextProviders, nextPresets, nextModels] = await Promise.all([
        listProviderTypes(),
        listProviders(),
        mePresetApi().listPresets(),
        listModels(),
      ]);
      setTypes(nextTypes);
      setPresets(nextPresets);
      setProviders(nextProviders);
      setModels(nextModels);
      setLoadError(null);
    } catch (reason) {
      setLoadError(meConfigErrorText(t, reason));
    }
  }, [t]);

  useEffect(() => {
    if (ready) void reload();
  }, [ready, reload]);

  const changed = () => {
    void reload();
    void loadModels();
    // 输入框提示条里「X 已停用」跟着变。
    void useMeDisabledProvidersStore.getState().refresh();
  };
  // 测试结果只在详情窗里显示（P-024 ⑤），卡片下面只留保存时的警告。
  const added = (_result: unknown, warning?: string) => {
    setAdding(false);
    setNote(warning ?? null);
    changed();
  };
  const legacy = presets === null;
  const showForm = legacy && (adding || providers?.length === 0);
  const typeOf = (name: string) => types.find((item) => item.type === name);
  const presetOf = (id: string | null | undefined) => presets?.find((item) => item.id === id);
  const modelsOf = (id: string) => models.filter((model) => model.provider_id === id);
  const opened = providers?.find((item) => item.id === openId);
  const addButton = (
    <SettingsActionButton inline onClick={() => setAdding(true)}>
      {t("meCore.providers.add")}
    </SettingsActionButton>
  );

  return (
    // 页名、页签已经说清楚，不加小标题也不加说明（用户 12-17 Q-614 甲）。
    <SettingsSection>
      {/* 面板已经有内边距，里面不再缩进：页签、服务商行、提示左右对齐同一条线（P-029）。 */}
      <MeCoreStatusNotice className="mb-3 mt-1" />
      {!ready ? (
        // 上面的状态提示已经说了核心在启动，这里只转圈（用户 12-17 Q-615）。
        <div className="flex items-center pt-1 text-fg-subtle">
          <RingSpinner size={14} />
        </div>
      ) : loadError ? (
        <InlineAlert
          tone="warning"
          role="alert"
          className="mt-1"
          actions={
            <SettingsActionButton inline onClick={() => void reload()}>
              {t("meCore.providers.retry")}
            </SettingsActionButton>
          }
        >
          {t("meCore.providers.loadFailed", { message: loadError })}
        </InlineAlert>
      ) : providers === null ? (
        <div className="flex items-center gap-2 pt-1 text-caption text-fg-subtle">
          <RingSpinner size={14} />
        </div>
      ) : (
        // 卡片、提示和「添加供应商」放在同一个容器里，中间不出列表分隔线。
        <div className="flex flex-col gap-4 pt-1">
          {providers.length === 0 ? (
            <p className="text-body text-fg-secondary">{t("meCore.providers.empty")}</p>
          ) : null}
          {providers.length > 0 ? (
            <div className="flex flex-col gap-2" data-testid="me-provider-cards">
              {providers.map((provider) => (
                <MeProviderCard
                  key={provider.id}
                  provider={provider}
                  name={providerDisplayName(
                    provider,
                    presetOf(provider.preset),
                    i18n.language,
                    typeOf(provider.type)?.label,
                  )}
                  logo={presetOf(provider.preset)?.logo}
                  onOpen={() => setOpenId(provider.id)}
                />
              ))}
            </div>
          ) : null}
          {opened ? (
            <MeProviderDetail
              provider={opened}
              type={typeOf(opened.type)}
              models={modelsOf(opened.id)}
              preset={presetOf(opened.preset)}
              onChanged={changed}
              onClose={() => setOpenId(null)}
            />
          ) : null}
          {note ? (
            <p className="text-caption text-fg-subtle" role="status">
              {note}
            </p>
          ) : null}
          {showForm && types.length > 0 ? (
            <MeProviderForm
              types={types}
              takenIds={new Set(providers.map((item) => item.id))}
              onDone={added}
              onCancel={providers.length > 0 ? () => setAdding(false) : undefined}
            />
          ) : presets && adding ? (
            <MeAddProviderFlow
              presets={presets}
              providers={providers}
              onClose={() => setAdding(false)}
              onSaved={added}
            />
          ) : null}
          {showForm && types.length > 0 ? null : tabActionSlot ? (
            // 有页签栏时按钮放在页签那一排最右边。
            createPortal(addButton, tabActionSlot)
          ) : (
            <div>{addButton}</div>
          )}
        </div>
      )}
    </SettingsSection>
  );
}
