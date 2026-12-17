import { useEffect, useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { useModelStore } from "../../stores/modelStore";
import { promptCacheTtlOptions } from "../../stores/promptCacheTtlSupport";
import { deleteModel, patchModel } from "./meCoreApi";
import type { MeModel } from "./meCoreTypes";
import { MeBlockTitle as BlockTitle } from "./MeBlockTitle";
import {
  ME_ATTR_SOURCE,
  ME_ESTIMATED_CONTEXT_WINDOW,
  ME_OUTPUT_SOURCE,
  contextSourceOf,
  contextWindowOf,
  maxOutputOf,
  maxOutputSourceOf,
  modelAttrsPatchOf,
  outputDefaultOf,
  parseContextInput,
  parseMaxOutputInput,
  priceOf,
  priceSourceOf,
  tokensLabel,
  type MeAttrSource,
} from "./meModelAttrs";
import { ME_PRICE_SOURCE } from "./mePriceSource";
import { MeCurrencySelect, MePriceEditor } from "./MePriceEditor";
import { pricingFormOf, pricingOfForm, validatePricingForm } from "./mePricingForm";
import {
  ME_BLOCK,
  ME_BTN_PRIMARY,
  ME_HINT,
  ME_INPUT,
  ME_TEXT_BTN,
  ME_TEXT_BTN_DANGER,
} from "./model-config/meConfigStyles";
import { pricingOfUpstream, savedUpstreamPriceOf } from "./model-config/meUpstreamPrice";

/** 目录里这个模型的可选缓存时长有 1 小时：价格块多一列「缓存写入 1 小时」。 */
const CACHE_TTL_1H = "1h";

type Translate = ReturnType<typeof useTranslation>["t"];

/** 上下文、最大输出的来源灰字（官网 / 手填）；没有来源返回 null。 */
const sourceNote = (t: Translate, source: MeAttrSource | null): string | null =>
  source ? t(`meCore.attr.source.${source}`) : null;

/**
 * 模型详情页（P-024 ①③）：服务商详情窗的第二页，标题是模型名、副标题是 API 原名（返回箭头在窗口左上角）。
 * 上下文窗口、最大输出和价格一起填、一个「保存」；最底下「删除这个模型」要点两次，默认对话模型或在失败切换顺序里的先提醒。
 */
export function MeModelDetailPage({
  model,
  defaultCurrency,
  blocked,
  onDirty,
  onSaved,
  onDeleted,
}: {
  model: MeModel;
  defaultCurrency: string;
  /** 有没保存的修改时点了返回：提示再点一次会放弃。 */
  blocked: boolean;
  onDirty: (dirty: boolean) => void;
  onSaved: () => void;
  onDeleted: () => void;
}) {
  const { t } = useTranslation("settings");
  const window = contextWindowOf(model);
  const price = priceOf(model);
  const archived = savedUpstreamPriceOf(model);
  const cache1h = useModelStore((s) =>
    promptCacheTtlOptions(s.models.find((item) => item.key === model.model_id)).includes(
      CACHE_TTL_1H,
    ),
  );
  const [contextText, setContextText] = useState(window ? String(window) : "");
  const savedOutput = maxOutputOf(model);
  const [outputText, setOutputText] = useState(savedOutput ? String(savedOutput) : "");
  const [priceForm, setPriceForm] = useState(() =>
    pricingFormOf(price ? model.pricing : null, defaultCurrency),
  );
  /** 点了「改回服务商价格」后的表单快照；之后再改价格就不算改回了。 */
  const [restored, setRestored] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  /** 点过保存之前不提示「没填」类错误（刚加的档位、时段还没来得及填）。 */
  const [tried, setTried] = useState(false);
  const isDefault = useModelStore((s) => s.selectedModelKey === model.model_id);
  const inFallback = useModelStore((s) => s.fallbackModels.includes(model.model_id));

  const priceSnapshot = JSON.stringify(priceForm);
  const [initial] = useState({ context: contextText, output: outputText, price: priceSnapshot });
  const contextChanged = contextText.trim() !== initial.context;
  const outputChanged = outputText.trim() !== initial.output;
  /** 清空 = 删掉手填、回到默认。 */
  const outputCleared = outputChanged && outputText.trim() === "";
  const restoring = restored !== null && restored === priceSnapshot;
  const priceChanged = priceSnapshot !== initial.price || restoring;
  const dirty = contextChanged || outputChanged || priceChanged;
  const priceSource = priceChanged
    ? restoring
      ? ME_PRICE_SOURCE.UPSTREAM
      : ME_PRICE_SOURCE.MANUAL
    : priceSourceOf(model);
  // 有服务商价存档，而且现在（或正在改成的）价不是服务商价时，才有「改回服务商价格」。
  const canRestore = archived !== null && priceSource !== ME_PRICE_SOURCE.UPSTREAM;
  const restore = () => {
    if (!archived) return;
    const next = pricingFormOf(pricingOfUpstream(archived), defaultCurrency);
    setPriceForm(next);
    setRestored(JSON.stringify(next));
  };
  useEffect(() => onDirty(dirty), [dirty, onDirty]);

  const tokens = parseContextInput(contextText);
  const maxOutput = parseMaxOutputInput(outputText);
  const outputDefault = outputText.trim()
    ? null
    : outputDefaultOf(model, contextChanged ? tokens : null);
  const priceError = priceChanged && !restoring ? validatePricingForm(priceForm) : null;
  const shownPriceError =
    priceError && (tried || !priceError.code.endsWith("Required")) ? priceError : null;
  const valid =
    dirty &&
    (!contextChanged || tokens !== null) &&
    (!outputChanged || outputCleared || maxOutput !== null) &&
    !shownPriceError;

  const act = async (task: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await task();
    } catch (reason) {
      setError(reason instanceof Error && reason.message ? reason.message : String(reason));
      setBusy(false);
    }
  };

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!valid || busy) return;
    if (priceError) {
      setTried(true);
      return;
    }
    void act(async () => {
      const patch = modelAttrsPatchOf(model, {
        tokens: contextChanged ? tokens : null,
        maxOutput: outputChanged && !outputCleared ? maxOutput : null,
        clearMaxOutput: outputCleared,
        price: priceChanged && !restoring ? pricingOfForm(priceForm) : null,
        restorePrice: restoring && archived ? pricingOfUpstream(archived) : null,
      });
      await patchModel(model.model_id, patch);
      onSaved();
    });
  };

  const remove = () => {
    if (!confirmDelete) {
      setConfirmDelete(true);
      return;
    }
    void act(async () => {
      await deleteModel(model.model_id);
      onDeleted();
    });
  };

  return (
    <>
      <form
        onSubmit={submit}
        className="flex flex-col gap-6"
        data-testid={`me-model-detail-${model.model_id}`}
      >
        {/* 标签、输入框、提示同一行（用户 12-17 Q-615）。 */}
        <div className="flex flex-wrap items-center gap-3">
          <BlockTitle note={sourceNote(t, window ? contextSourceOf(model) : null)}>
            <label htmlFor="me-model-context">{t("meCore.attr.contextLabel")}</label>
          </BlockTitle>
          <input
            id="me-model-context"
            className={`${ME_INPUT} max-w-[12rem] tabular-nums`}
            value={contextText}
            onChange={(e) => setContextText(e.target.value)}
            placeholder={t("meCore.attr.contextPlaceholder")}
            inputMode="numeric"
            data-testid="me-model-attr-context-input"
          />
          <span className={ME_HINT}>
            {t("meCore.attr.contextHint", { estimate: tokensLabel(ME_ESTIMATED_CONTEXT_WINDOW) })}
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <BlockTitle
            note={sourceNote(
              t,
              savedOutput
                ? maxOutputSourceOf(model)
                : outputDefault?.kind === ME_OUTPUT_SOURCE.TABLE
                  ? ME_ATTR_SOURCE.OFFICIAL
                  : null,
            )}
          >
            <label htmlFor="me-model-max-output">{t("meCore.attr.maxOutputLabel")}</label>
          </BlockTitle>
          <input
            id="me-model-max-output"
            className={`${ME_INPUT} max-w-[12rem] tabular-nums`}
            value={outputText}
            onChange={(e) => setOutputText(e.target.value)}
            // 「默认：…」写进占位文字，不另起一行（用户 12-17 Q-615）。
            placeholder={
              outputDefault
                ? t(`meCore.attr.outputDefault.${outputDefault.kind}`, {
                    value: "tokens" in outputDefault ? tokensLabel(outputDefault.tokens) : "",
                  })
                : t("meCore.attr.maxOutputPlaceholder")
            }
            inputMode="numeric"
            data-testid="me-model-attr-output-input"
          />
        </div>
        <div className={ME_BLOCK}>
          <BlockTitle
            note={t(`meCore.price.source.${priceSource}`)}
            end={
              <MeCurrencySelect
                value={priceForm.currency}
                onChange={(currency) => setPriceForm({ ...priceForm, currency })}
              />
            }
          >
            {t("meCore.attr.price")}
          </BlockTitle>
          <MePriceEditor
            form={priceForm}
            onChange={setPriceForm}
            error={shownPriceError}
            cache1h={cache1h}
            actions={
              canRestore ? (
                <button
                  type="button"
                  className={ME_TEXT_BTN}
                  onClick={restore}
                  data-testid="me-model-price-restore"
                >
                  {t("meCore.price.restoreUpstream")}
                </button>
              ) : null
            }
          />
        </div>
        <div className="flex flex-col gap-2">
          {blocked ? (
            <div className="text-caption text-fg-secondary" role="status">
              {t("meCore.model.unsavedBack")}
            </div>
          ) : null}
          <div>
            <button type="submit" className={ME_BTN_PRIMARY} disabled={!valid || busy}>
              {t("meCore.attr.save")}
            </button>
          </div>
        </div>
      </form>
      <div className="flex flex-col items-start gap-2">
        {error ? <div className="text-caption text-danger">{error}</div> : null}
        {confirmDelete && isDefault ? (
          <p className={ME_HINT} role="note">
            {t("meCore.model.deleteWarnDefault")}
          </p>
        ) : null}
        {confirmDelete && inFallback ? (
          <p className={ME_HINT} role="note">
            {t("meCore.model.deleteWarnFallback")}
          </p>
        ) : null}
        <button
          type="button"
          className={confirmDelete ? ME_TEXT_BTN_DANGER : ME_TEXT_BTN}
          disabled={busy}
          onClick={remove}
          onBlur={() => setConfirmDelete(false)}
          data-testid="me-model-delete"
        >
          {t(confirmDelete ? "meCore.model.deleteConfirm" : "meCore.model.delete")}
        </button>
      </div>
    </>
  );
}
