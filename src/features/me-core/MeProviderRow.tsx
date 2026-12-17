import { useState } from "react";
import { useTranslation } from "react-i18next";
import { logger } from "../../platform/log";
import { isStaleConfigError, meConfigErrorText } from "./meConfigErrorText";
import { patchModel, patchProvider } from "./meCoreApi";
import { ME_MODALITY, type MeModel, type MeProvider, type MeProviderType } from "./meCoreTypes";
import { removeMeProvider } from "./meProviderSetup";
import { MeProviderTrustPanel } from "./MeProviderTrustPanel";
import { MeProviderUrlField } from "./MeProviderUrlField";
import { MeAddModelsSheet } from "./model-config/MeAddModelsSheet";
import { MeAnchoredPanel } from "./model-config/MeAnchoredPanel";
import { ME_HINT, ME_TEXT_BTN, ME_TEXT_BTN_DANGER } from "./model-config/meConfigStyles";
import { MeManagedModels } from "./model-config/MeManagedModels";
import type { MePreset } from "./model-config/mePresetTypes";
import { useModelTests } from "./model-config/useModelTests";

const MENU_ITEM =
  "flex h-8 w-full items-center rounded-lg px-2.5 text-left text-body text-fg-secondary transition-colors hover:bg-surface-hover hover:text-fg focus-visible:bg-surface-hover focus-visible:outline-none disabled:opacity-40";

/**
 * 服务商详情窗第一页的主体（inline-v4）：模型连续列表（「添加模型」在同一块里切成选择模式），
 * 列表下面是服务地址，最底下「管理服务商」收着停用和删除；删除还要再单独确认一次（设计会话 12-14 定）。
 * 每次写完都让列表重读（revision 会变）。
 */
export function MeProviderRow({
  provider,
  type,
  preset,
  models,
  onChanged,
  onOpenModel,
}: {
  provider: MeProvider;
  type: MeProviderType | undefined;
  preset?: MePreset;
  /** 这个供应商下的模型。 */
  models: MeModel[];
  onChanged: () => void;
  onOpenModel: (modelId: string) => void;
}) {
  const { t } = useTranslation("settings");
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [adding, setAdding] = useState(false);
  const [goneIds, setGoneIds] = useState<ReadonlySet<string>>(new Set());
  const [switching, setSwitching] = useState<string | null>(null);
  const voice = type?.modalities.includes(ME_MODALITY.VOICE) ?? false;
  const { tests, toggle: toggleTest } = useModelTests(provider.id);

  const run = async (task: () => Promise<string | null>) => {
    setBusy(true);
    setNote(null);
    try {
      setNote(await task());
      onChanged();
    } catch (reason) {
      logger.warn("[me-core] provider action failed", { provider: provider.id, error: reason });
      setNote(meConfigErrorText(t, reason));
      if (isStaleConfigError(reason)) onChanged();
    } finally {
      setBusy(false);
    }
  };

  const toggleModel = async (model: MeModel) => {
    setSwitching(model.model_id);
    await run(async () => (await patchModel(model.model_id, { enabled: !model.enabled }), null));
    setSwitching(null);
  };

  return (
    <>
      <MeProviderTrustPanel provider={provider} busy={busy} run={run} />
      <div className="flex flex-col gap-2" data-testid={`me-provider-${provider.id}`}>
        {!provider.enabled ? (
          <div className="flex items-center gap-3">
            <span className={ME_HINT} role="note">
              {t("meCore.provider.status.disabled")}
            </span>
            <button
              type="button"
              className={ME_TEXT_BTN}
              disabled={busy}
              onClick={() =>
                void run(async () => (await patchProvider(provider.id, { enabled: true }), null))
              }
            >
              {t("meCore.detail.enableProvider")}
            </button>
          </div>
        ) : null}
        {adding ? (
          <MeAddModelsSheet
            providerId={provider.id}
            logo={preset?.logo}
            suggestions={preset?.suggested_models ?? []}
            onGone={(ids) => setGoneIds(new Set(ids))}
            onChanged={onChanged}
            onDone={() => setAdding(false)}
          />
        ) : (
          <MeManagedModels
            logo={preset?.logo}
            models={models}
            goneIds={goneIds}
            dimmed={!provider.enabled}
            canAdd={!voice}
            canTest={!voice && provider.key_count > 0}
            tests={tests}
            busyId={switching}
            onTest={(id) => void toggleTest(id)}
            onToggle={(model) => void toggleModel(model)}
            onOpen={onOpenModel}
            onAdd={() => setAdding(true)}
          />
        )}
      </div>
      <MeProviderUrlField provider={provider} canTest={!voice} onChanged={onChanged} />
      <div className="flex flex-col gap-2">
        {note ? (
          <div className={ME_HINT} role="status">
            {note}
          </div>
        ) : null}
        {confirmDelete ? (
          <div className="flex items-center gap-4">
            <button
              type="button"
              className={ME_TEXT_BTN_DANGER}
              disabled={busy}
              autoFocus
              onClick={() => void run(async () => (await removeMeProvider(provider.id), null))}
              data-testid="me-provider-delete-confirm"
            >
              {models.length > 0
                ? t("meCore.provider.deleteConfirmModels", { count: models.length })
                : t("meCore.provider.deleteConfirm")}
            </button>
            <button type="button" className={ME_TEXT_BTN} onClick={() => setConfirmDelete(false)}>
              {t("meCore.form.cancel")}
            </button>
          </div>
        ) : (
          <div className="flex">
            <MeAnchoredPanel
              label={t("meCore.cfg.manage.provider")}
              triggerClassName={ME_TEXT_BTN}
              role="menu"
              placement="bottom-start"
              widthClassName="w-56"
              testId="me-provider-manage"
            >
              {(close) => (
                <>
                  {provider.enabled ? (
                    <button
                      type="button"
                      role="menuitem"
                      className={MENU_ITEM}
                      disabled={busy}
                      onClick={() => {
                        close();
                        void run(
                          async () => (await patchProvider(provider.id, { enabled: false }), null),
                        );
                      }}
                    >
                      {t("meCore.detail.disableProvider")}
                    </button>
                  ) : null}
                  <button
                    type="button"
                    role="menuitem"
                    className={MENU_ITEM}
                    disabled={busy}
                    onClick={() => {
                      close();
                      setConfirmDelete(true);
                    }}
                  >
                    {t("meCore.detail.deleteProvider")}
                  </button>
                </>
              )}
            </MeAnchoredPanel>
          </div>
        )}
      </div>
    </>
  );
}
