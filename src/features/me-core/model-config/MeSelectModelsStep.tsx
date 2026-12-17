import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Plus } from "../../../shared/ui/icons";
import { ME_BTN_SECONDARY, ME_HINT, ME_INPUT, ME_LINK, ME_MONO } from "./meConfigStyles";
import { isChatModel, modelTags } from "./meDiscoveryText";
import { MeModelLine, MeModelViewport } from "./MeModelLines";
import { matchesSearch } from "./meModelSearch";
import { MeModelSearchBox } from "./MeModelSearchBox";
import type { MeDiscoveredModel, MeSuggestedModel } from "./mePresetTypes";

/** 模型 ID 只收常见字符（和 MH 的上游模型名规则一致的宽松子集），挡住粘错的整段文字。 */
const MODEL_ID_PATTERN = /^[\w.:/@+-]+$/;

const choosable = (model: MeDiscoveredModel) => isChatModel(model) && !model.configured_as;

/**
 * 首次接入第二步「选择模型」（api-first 稿）：上面一行是总数、搜索、全选当前结果、手动添加，
 * 下面是最多 8 行、只在内部滚动的连续列表。筛选时已勾的保留；「全选当前结果」只选筛出来的。
 * 手动添加的 ID 排在最前面并直接勾上。底部的已选数量和按钮由外面的弹窗画。
 */
export function MeSelectModelsStep({
  logo,
  models,
  truncated,
  selected,
  onToggle,
  onSelectMany,
  manual,
  onAddManual,
  suggestions,
  manualFirst,
}: {
  logo: string | null | undefined;
  models: MeDiscoveredModel[];
  truncated: boolean;
  selected: ReadonlySet<string>;
  onToggle: (id: string) => void;
  onSelectMany: (ids: string[]) => void;
  manual: string[];
  onAddManual: (id: string) => void;
  suggestions: MeSuggestedModel[];
  /** 没拿到列表（不支持或失败后选了手动添加）：一进来就打开手动输入。 */
  manualFirst: boolean;
}) {
  const { t } = useTranslation("settings");
  const [query, setQuery] = useState("");
  const [adding, setAdding] = useState(manualFirst);
  const [draft, setDraft] = useState("");
  const listed = new Set(models.map((model) => model.id));
  const extra = manual.filter((id) => !listed.has(id));
  const total = extra.length + models.length;
  const shownExtra = extra.filter((id) => matchesSearch(query, id));
  const shownModels = models.filter((model) => matchesSearch(query, model.id, model.label));
  const shownCount = shownExtra.length + shownModels.length;
  const shownChoosable = [...shownExtra, ...shownModels.filter(choosable).map((model) => model.id)];
  const pending = suggestions.filter((item) => !manual.includes(item.id) && !listed.has(item.id));

  const commit = (value: string) => {
    const id = value.trim();
    if (!MODEL_ID_PATTERN.test(id)) return;
    onAddManual(id);
    setDraft("");
    setQuery("");
  };

  return (
    <div className="flex flex-col gap-2" data-testid="me-select-models">
      <div className="flex items-center gap-3">
        <span className="shrink-0 text-caption tabular-nums text-fg-subtle">
          {query ? `${shownCount} / ` : ""}
          {t("meCore.provider.modelsLabel", { count: total })}
        </span>
        <MeModelSearchBox
          value={query}
          onChange={setQuery}
          testId="me-select-models-search"
          className="min-w-0 flex-1"
        />
        {shownChoosable.length > 1 ? (
          <button
            type="button"
            className={`${ME_LINK} text-caption`}
            onClick={() => onSelectMany(shownChoosable)}
          >
            {t("meCore.cfg.select.allShown")}
          </button>
        ) : null}
        <button
          type="button"
          className={`${ME_LINK} text-caption`}
          aria-expanded={adding}
          onClick={() => setAdding((value) => !value)}
          data-testid="me-select-models-manual"
        >
          {t("meCore.cfg.connect.manual")}
        </button>
      </div>

      {adding ? (
        <div className="flex flex-col gap-2">
          <div className="flex items-center gap-2">
            <input
              className={`${ME_INPUT} ${ME_MONO}`}
              placeholder={t("meCore.cfg.manual.placeholder")}
              value={draft}
              autoFocus
              onChange={(event) => setDraft(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter" && !event.nativeEvent.isComposing) {
                  event.preventDefault();
                  commit(draft);
                }
              }}
              data-testid="me-manual-model-input"
            />
            <button
              type="button"
              className={ME_BTN_SECONDARY}
              disabled={!MODEL_ID_PATTERN.test(draft.trim())}
              onClick={() => commit(draft)}
            >
              {t("meCore.cfg.select.addId")}
            </button>
          </div>
          {pending.length ? (
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-caption text-fg-subtle">
                {t("meCore.cfg.manual.suggested")}
              </span>
              {pending.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  className="inline-flex h-7 items-center gap-1 rounded-lg px-2 text-fg-secondary hover:bg-chat-inset"
                  onClick={() => commit(item.id)}
                >
                  <Plus size={14} />
                  <span className={ME_MONO}>{item.id}</span>
                </button>
              ))}
            </div>
          ) : null}
        </div>
      ) : null}

      {shownCount === 0 ? (
        total > 0 ? (
          <p className={`py-2 ${ME_HINT}`}>{t("meCore.provider.modelSearchEmpty")}</p>
        ) : null
      ) : (
        <MeModelViewport label={t("meCore.cfg.model.title")} testId="me-model-list">
          {shownExtra.map((id) => (
            <MeModelLine
              key={`manual:${id}`}
              as="label"
              logo={logo}
              name={<span className={ME_MONO}>{id}</span>}
              tags={[]}
              trailing={
                <input
                  type="checkbox"
                  className="h-4 w-4 shrink-0 accent-brand"
                  checked={selected.has(id)}
                  onChange={() => onToggle(id)}
                />
              }
            />
          ))}
          {shownModels.map((model) => {
            const disabled = !choosable(model);
            return (
              <MeModelLine
                key={model.id}
                as="label"
                logo={logo}
                name={model.label || model.id}
                tags={modelTags(t, model)}
                muted={disabled}
                trailing={
                  <input
                    type="checkbox"
                    className="h-4 w-4 shrink-0 accent-brand"
                    checked={Boolean(model.configured_as) || selected.has(model.id)}
                    disabled={disabled}
                    onChange={() => onToggle(model.id)}
                  />
                }
              />
            );
          })}
        </MeModelViewport>
      )}
      {truncated ? <p className={ME_HINT}>{t("meCore.cfg.model.truncated")}</p> : null}
    </div>
  );
}
