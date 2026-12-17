import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import type { MeTestResult } from "../meCoreTypes";
import { MeSetupError } from "../meProviderSetup";
import { ME_DOT_TONE, MeStatusDot } from "../MeStatusDot";
import { suggestProviderId } from "../meSchemaFields";
import { ME_BTN_PRIMARY, ME_BTN_SECONDARY, ME_HINT, ME_LINK } from "./meConfigStyles";
import { MeConnectStep } from "./MeConnectStep";
import type { MePreset } from "./mePresetTypes";
import { bulkInputOf, defaultSelection, savePresetProvider } from "./mePresetSetup";
import { MeModal } from "./MeModal";
import { MeSelectModelsStep } from "./MeSelectModelsStep";
import { ProviderLogo } from "./providerLogos";
import { useDraftDiscovery } from "./useDraftDiscovery";

type Step = "connect" | "select";

/**
 * 添加一个服务商（api-first 稿，同一个弹窗分两步）：
 * 1. 连接：Key（本机免 Key 时标「可选」）、服务地址（默认只读，点「修改」才改），点「获取模型列表」；
 * 2. 选择模型：拿到列表自动切过来；拿不到时可以「手动添加」模型 ID 直接进这一步。
 * 「上一步」保留 Key、地址、勾选和手输；拿到列表后再改地址或 Key，列表和勾选清掉，手输的留着并提示核对。
 * 草稿 Key 走宿主钥匙串，取消时删掉。保存失败一行红字，弹窗不关。
 */
export function MePresetDrawer({
  preset,
  takenIds,
  onClose,
  onSaved,
}: {
  preset: MePreset;
  takenIds: ReadonlySet<string>;
  onClose: () => void;
  /** 供应商已建好；`warning` 是后面哪一步没成的说明，交给列表那一行接着处理。 */
  onSaved: (result: MeTestResult | null, warning?: string) => void;
}) {
  const { t } = useTranslation("settings");
  const providerId = useMemo(() => suggestProviderId(preset.id, takenIds), [preset.id, takenIds]);
  const [connectionId, setConnectionId] = useState(preset.connections[0]?.id ?? "");
  const connection =
    preset.connections.find((item) => item.id === connectionId) ?? preset.connections[0];
  const urlRequired = Boolean(connection?.base_url_required) || !connection?.base_url;
  const [baseUrl, setBaseUrl] = useState(connection?.base_url ?? "");
  const [editingUrl, setEditingUrl] = useState(false);
  const [urlBeforeEdit, setUrlBeforeEdit] = useState(baseUrl);
  const [secret, setSecret] = useState("");
  const [step, setStep] = useState<Step>("connect");
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [manual, setManual] = useState<string[]>([]);
  const [changed, setChanged] = useState(false);
  /** 这次获取成功后自动切到第二步（点了按钮、确认了信任、或本机免 Key 打开就拉）。 */
  const [advance, setAdvance] = useState(false);
  /** 上次拉列表时的地址和 Key：没改过再点按钮就直接进第二步，不重拉、不丢勾选。 */
  const [fetchedWith, setFetchedWith] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const discovery = useDraftDiscovery({ preset, connection, baseUrl, providerId });
  const { run, reset, view } = discovery;
  const hasModelList = Boolean(connection?.model_list);
  const keyRequired = preset.key.required;
  const canFetch = baseUrl.trim() !== "" && (!keyRequired || secret.trim() !== "");
  const current = `${baseUrl}\n${secret}`;

  const fetchList = () => {
    if (!canFetch) return;
    setChanged(false);
    if (!hasModelList) {
      setStep("select");
      return;
    }
    if (view.phase === "ok" && fetchedWith === current) {
      setStep("select");
      return;
    }
    setFetchedWith(current);
    setAdvance(true);
    void run(secret);
  };

  // 打开时、换接入方式时：不要 Key 的直接拉（本机服务），拉到就进第二步。
  useEffect(() => {
    if (hasModelList && !keyRequired && baseUrl.trim()) {
      setFetchedWith(`${baseUrl}\n`);
      setAdvance(true);
      void run("");
    }
    // 只在换接入方式时触发；地址和 Key 改了由用户点按钮重拉。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [connectionId]);

  // 拉到新列表时在同一次渲染里换默认勾选（手输的仍勾着），需要的话切到第二步。
  const [basis, setBasis] = useState(view);
  if (basis !== view) {
    setBasis(view);
    if (view.phase === "ok") {
      setSelected(new Set([...defaultSelection(preset, view.models), ...manual]));
      if (advance) setStep("select");
    }
    if (view.phase !== "loading") setAdvance(false);
  }

  /** 地址或 Key 变了：旧列表和勾选作废（手输的保留），拿到过列表或有手输时提示一句。 */
  const invalidate = () => {
    if (view.phase === "idle") return;
    reset();
    setFetchedWith(null);
    setChanged(view.phase === "ok" || manual.length > 0);
    setSelected(new Set(manual));
  };
  const changeSecret = (value: string) => {
    setSecret(value);
    invalidate();
  };
  const changeUrl = (value: string) => {
    setBaseUrl(value);
    invalidate();
  };
  const toggleEditUrl = () => {
    if (editingUrl && baseUrl !== urlBeforeEdit) changeUrl(urlBeforeEdit);
    if (!editingUrl) setUrlBeforeEdit(baseUrl);
    setEditingUrl(!editingUrl);
  };
  const pickConnection = (id: string) => {
    const next = preset.connections.find((item) => item.id === id);
    if (!next || id === connectionId) return;
    reset();
    setFetchedWith(null);
    setSelected(new Set(manual));
    setConnectionId(id);
    setBaseUrl(next.base_url);
    setUrlBeforeEdit(next.base_url);
    setEditingUrl(false);
  };
  const close = () => {
    discovery.discard();
    onClose();
  };
  const toggle = (id: string) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  const selectMany = (ids: string[]) => setSelected((prev) => new Set([...prev, ...ids]));
  const addManual = (id: string) => {
    setManual((prev) => (prev.includes(id) ? prev : [id, ...prev]));
    setSelected((prev) => new Set(prev).add(id));
  };

  const listed = view.phase === "ok" ? view.models : [];
  const picked = listed.filter((item) => selected.has(item.id) && !item.configured_as);
  const pickedNames = new Set(picked.map((item) => item.id));
  const manualPicked = manual.filter((id) => selected.has(id) && !pickedNames.has(id));
  const count = picked.length + manualPicked.length;

  const save = async () => {
    if (!connection || !count) return;
    setBusy(true);
    setError(null);
    const models = [
      ...picked.map(bulkInputOf),
      ...manualPicked.map((name) => ({ provider_model_name: name })),
    ];
    try {
      onSaved(
        await savePresetProvider({ preset, connection, providerId, baseUrl, secret, models }),
      );
    } catch (reason) {
      const message = reason instanceof Error ? reason.message : String(reason);
      if (reason instanceof MeSetupError && reason.step !== "provider") {
        onSaved(
          null,
          t(reason.step === "key" ? "meCore.form.keyFailed" : "meCore.form.partial", { message }),
        );
        return;
      }
      setError(t("meCore.form.failed", { message }));
    } finally {
      setBusy(false);
    }
  };

  const primaryLabel =
    view.phase === "trust"
      ? "meCore.cfg.connect.trust"
      : view.phase === "failed"
        ? "meCore.cfg.retry"
        : !hasModelList || (view.phase === "ok" && fetchedWith === current)
          ? "meCore.cfg.connect.next"
          : "meCore.cfg.connect.fetch";
  const connectFooter = (
    <>
      {view.phase === "failed" ? (
        <button
          type="button"
          className={`mr-auto ${ME_LINK}`}
          onClick={() => setStep("select")}
          data-testid="me-connect-manual"
        >
          {t("meCore.cfg.connect.manual")}
        </button>
      ) : null}
      <button type="button" className={ME_BTN_SECONDARY} onClick={close}>
        {t("meCore.form.cancel")}
      </button>
      <button
        type="button"
        className={ME_BTN_PRIMARY}
        disabled={!connection || !canFetch || view.phase === "loading"}
        onClick={() => {
          if (view.phase !== "trust") return fetchList();
          setAdvance(true);
          void discovery.trust(secret);
        }}
        data-testid="me-connect-submit"
      >
        {t(primaryLabel)}
      </button>
    </>
  );
  const selectFooter = (
    <>
      {error ? (
        <span className="mr-auto min-w-0 truncate" title={error}>
          <MeStatusDot tone={ME_DOT_TONE.ERROR} role="alert">
            {error}
          </MeStatusDot>
        </span>
      ) : (
        <span className={`mr-auto ${ME_HINT}`}>{t("meCore.cfg.add.selected", { count })}</span>
      )}
      <button
        type="button"
        className={ME_BTN_SECONDARY}
        onClick={() => setStep("connect")}
        disabled={busy}
      >
        {t("meCore.cfg.select.back")}
      </button>
      <button
        type="button"
        className={ME_BTN_PRIMARY}
        onClick={() => void save()}
        disabled={busy || !count}
        data-testid="me-select-save"
      >
        {t(busy ? "meCore.form.saving" : "meCore.cfg.save")}
      </button>
    </>
  );

  return (
    <MeModal
      title={t(step === "connect" ? "meCore.cfg.connect.title" : "meCore.cfg.select.title", {
        name: preset.label,
      })}
      icon={<ProviderLogo logo={preset.logo} size="md" />}
      onClose={close}
      testId="me-preset-drawer"
      fitContent
      footer={step === "connect" ? connectFooter : selectFooter}
    >
      {step === "connect" ? (
        <MeConnectStep
          preset={preset}
          connectionId={connectionId}
          onPickConnection={pickConnection}
          baseUrl={baseUrl}
          onBaseUrl={changeUrl}
          urlRequired={urlRequired}
          editingUrl={editingUrl}
          onToggleEditUrl={toggleEditUrl}
          secret={secret}
          onSecret={changeSecret}
          view={view}
          changed={changed}
          onSubmit={() => (view.phase === "trust" ? undefined : fetchList())}
        />
      ) : (
        <MeSelectModelsStep
          logo={preset.logo}
          models={listed}
          truncated={view.phase === "ok" && view.truncated}
          selected={selected}
          onToggle={toggle}
          onSelectMany={selectMany}
          manual={manual}
          onAddManual={addManual}
          suggestions={preset.suggested_models ?? []}
          manualFirst={listed.length === 0}
        />
      )}
    </MeModal>
  );
}
