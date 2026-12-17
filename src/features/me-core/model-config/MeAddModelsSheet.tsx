import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { RingSpinner } from "../../../shared/ui/RingSpinner";
import { logger } from "../../../platform/log";
import { listModels } from "../meCoreApi";
import { ME_DOT_TONE, MeStatusDot } from "../MeStatusDot";
import { syncSavedModels } from "./meCapabilitySync";
import { ME_BTN_PRIMARY, ME_BTN_SECONDARY, ME_HINT, ME_LINK } from "./meConfigStyles";
import { discoveryErrorText } from "./meDiscoveryText";
import { mePresetApi } from "./mePresetApi";
import { bulkInputOf } from "./mePresetSetup";
import type { MeSuggestedModel } from "./mePresetTypes";
import { MeSelectModelsStep } from "./MeSelectModelsStep";
import { useUpstreamModels } from "./useUpstreamModels";

/**
 * 「添加模型」（inline-v4 选择模式）：在同一块里把已添加的列表换成上游还没加的模型，
 * 搜索、全选当前结果、手动添加和首次接入第二步是同一个组件；底部「已选 N 个」「取消」「添加」。
 * 打开就拉一次（顺带补价格和能力字段，原来的「刷新模型列表」并进来）；拉不到时一行红字，仍可手动添加。
 */
export function MeAddModelsSheet({
  providerId,
  logo,
  suggestions,
  onGone,
  onChanged,
  onDone,
}: {
  providerId: string;
  logo: string | null | undefined;
  suggestions: MeSuggestedModel[];
  /** 拉到列表时报出上游已没有的已配模型。 */
  onGone: (modelIds: string[]) => void;
  onChanged: () => void;
  onDone: () => void;
}) {
  const { t } = useTranslation("settings");
  const { state, reload } = useUpstreamModels({ providerId, onChanged });
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [manual, setManual] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // 父组件可能每次渲染都传新函数；只在拿到新结果时报一次。
  const goneRef = useRef(onGone);
  goneRef.current = onGone;
  useEffect(() => {
    if (state.phase === "ok") goneRef.current(state.diff.gone.map((model) => model.model_id));
  }, [state]);

  const added = state.phase === "ok" ? state.diff.added : [];
  const picked = added.filter((item) => selected.has(item.id));
  const pickedIds = new Set(picked.map((item) => item.id));
  const manualPicked = manual.filter((id) => selected.has(id) && !pickedIds.has(id));
  const count = picked.length + manualPicked.length;

  const toggle = (id: string) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      await mePresetApi().bulkCreateModels(providerId, [
        ...picked.map(bulkInputOf),
        ...manualPicked.map((name) => ({ provider_model_name: name })),
      ]);
      // 列表自带价的，刚加的模型当场写上服务商价（批量写入接口不收价格）；失败只记日志。
      if (picked.some((item) => item.upstream_pricing)) {
        try {
          const mine = (await listModels()).filter((model) => model.provider_id === providerId);
          await syncSavedModels(picked, mine);
        } catch (reason) {
          logger.warn("[me-core] price after add failed", { providerId, reason });
        }
      }
      onChanged();
      onDone();
    } catch (reason) {
      const message = reason instanceof Error ? reason.message : String(reason);
      setError(t("meCore.form.failed", { message }));
    } finally {
      setBusy(false);
    }
  };

  if (state.phase === "loading") {
    return (
      <div className={`flex h-9 items-center gap-2 ${ME_HINT}`}>
        <RingSpinner size={14} />
        {t("meCore.cfg.model.loading")}
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-2" data-testid="me-add-models">
      {state.phase === "failed" ? (
        <div className="flex items-center gap-3">
          <MeStatusDot tone={ME_DOT_TONE.ERROR} role="alert" className="min-w-0 flex-1">
            {discoveryErrorText(t, state.error)}
          </MeStatusDot>
          <button type="button" className={`${ME_LINK} text-caption`} onClick={() => void reload()}>
            {t("meCore.cfg.retry")}
          </button>
        </div>
      ) : null}
      {state.phase === "ok" && !added.length && !manual.length ? (
        <p className={ME_HINT}>{t("meCore.cfg.diff.same")}</p>
      ) : null}
      <MeSelectModelsStep
        logo={logo}
        models={added}
        truncated={false}
        selected={selected}
        onToggle={toggle}
        onSelectMany={(ids) => setSelected((prev) => new Set([...prev, ...ids]))}
        manual={manual}
        onAddManual={(id) => {
          setManual((prev) => (prev.includes(id) ? prev : [id, ...prev]));
          setSelected((prev) => new Set(prev).add(id));
        }}
        suggestions={suggestions}
        manualFirst={state.phase === "failed"}
      />
      <div className="flex items-center gap-2 pt-1">
        {error ? (
          <span className="mr-auto min-w-0 truncate" title={error}>
            <MeStatusDot tone={ME_DOT_TONE.ERROR} role="alert">
              {error}
            </MeStatusDot>
          </span>
        ) : (
          <span className={`mr-auto ${ME_HINT}`}>{t("meCore.cfg.add.selected", { count })}</span>
        )}
        <button type="button" className={ME_BTN_SECONDARY} onClick={onDone} disabled={busy}>
          {t("meCore.form.cancel")}
        </button>
        <button
          type="button"
          className={ME_BTN_PRIMARY}
          onClick={() => void save()}
          disabled={busy || !count}
          data-testid="me-add-models-save"
        >
          {t(busy ? "meCore.form.saving" : "meCore.cfg.diff.add")}
        </button>
      </div>
    </div>
  );
}
