import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Plus } from "../../../shared/ui/icons";
import { RingSpinner } from "../../../shared/ui/RingSpinner";
import { Switch } from "../../../shared/ui/Switch";
import type { MeModel } from "../meCoreTypes";
import { meModelRowNames } from "../meModelAttrs";
import { testResultText } from "../meProviderStatus";
import { ME_DOT_TONE, MeStatusDot } from "../MeStatusDot";
import { ME_HINT, ME_LINK } from "./meConfigStyles";
import { savedModelTags } from "./meDiscoveryText";
import { MeModelLine, MeModelViewport } from "./MeModelLines";
import { matchesSearch } from "./meModelSearch";
import { MeModelSearchBox } from "./MeModelSearchBox";
import type { MeModelTest } from "./useModelTests";

/** 「测试」平时藏着，悬停这一行或键盘聚焦到行里时才出（设计会话 12-14 定）。 */
const REVEAL =
  "opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 focus-visible:opacity-100";

function TestResults({ test }: { test: MeModelTest }) {
  const { t } = useTranslation("settings");
  if (test.phase === "running") return null;
  return (
    <div className="flex flex-wrap gap-x-4 gap-y-1 pb-2 pl-9 pr-2" role="status">
      {test.phase === "noEnabledKey" ? (
        <span className={ME_HINT}>{t("meCore.cfg.manage.noEnabledKey")}</span>
      ) : (
        test.results.map(({ keyRef, n, result }) => {
          const text = `${n ? `${t("meCore.keys.label", { n })} ` : ""}${testResultText(t, result)}`;
          return result.ok ? (
            <span key={keyRef} className={ME_HINT}>
              {text}
            </span>
          ) : (
            <MeStatusDot key={keyRef} tone={ME_DOT_TONE.ERROR}>
              {text}
            </MeStatusDot>
          );
        })
      )}
    </div>
  );
}

/**
 * 服务商下已添加的模型（inline-v4 日常管理）：上面一行是总数、搜索、「添加模型」，下面是连续列表，
 * 最多露 8 行、只在列表里滚。一行写 logo、名字、真实能力标签，右边是悬停才出的「测试」和启用开关；
 * 点名字进模型详情（上下文、价格都在详情里），测试和开关不进详情。
 */
export function MeManagedModels({
  logo,
  models,
  goneIds,
  dimmed,
  canAdd,
  canTest,
  tests,
  busyId,
  onTest,
  onToggle,
  onOpen,
  onAdd,
}: {
  logo: string | null | undefined;
  models: MeModel[];
  /** 上次「添加模型」拉列表时上游已经没有的模型。 */
  goneIds: ReadonlySet<string>;
  /** 服务商停用了：模型照样列出来，整体置灰。 */
  dimmed: boolean;
  canAdd: boolean;
  canTest: boolean;
  tests: Record<string, MeModelTest>;
  /** 正在改启用状态的模型。 */
  busyId: string | null;
  onTest: (modelId: string) => void;
  onToggle: (model: MeModel) => void;
  onOpen: (modelId: string) => void;
  onAdd: () => void;
}) {
  const { t } = useTranslation("settings");
  const [query, setQuery] = useState("");
  const shown = models.filter((model) =>
    matchesSearch(query, model.display_name, model.model_id, meModelRowNames(model).apiName),
  );

  return (
    <div className="flex flex-col gap-2" data-testid="me-managed-models">
      <div className="flex items-center gap-3">
        <span className="shrink-0 text-caption tabular-nums text-fg-subtle">
          {query ? `${shown.length} / ` : ""}
          {t("meCore.provider.modelsLabel", { count: models.length })}
        </span>
        {models.length ? (
          <MeModelSearchBox
            value={query}
            onChange={setQuery}
            testId="me-provider-model-search"
            className="min-w-0 max-w-xs flex-1"
          />
        ) : null}
        <span className="flex-1" />
        {canAdd ? (
          <button
            type="button"
            className={`inline-flex items-center gap-1 ${ME_LINK} text-caption`}
            onClick={onAdd}
            data-testid="me-models-add"
          >
            <Plus size={14} />
            {t("meCore.cfg.manage.add")}
          </button>
        ) : null}
      </div>

      {!models.length ? (
        <p className={`py-2 ${ME_HINT}`}>{t("meCore.cfg.manage.empty")}</p>
      ) : !shown.length ? (
        <p className={`py-2 ${ME_HINT}`}>{t("meCore.provider.modelSearchEmpty")}</p>
      ) : (
        <div className={dimmed ? "opacity-60" : ""}>
          <MeModelViewport
            label={t("meCore.provider.modelsLabel", { count: models.length })}
            testId="me-provider-models"
          >
            {shown.map((model) => {
              const { title } = meModelRowNames(model);
              const test = tests[model.model_id];
              const tags = savedModelTags(t, model);
              if (goneIds.has(model.model_id)) tags.push(t("meCore.cfg.diff.gone"));
              return (
                <MeModelLine
                  key={model.model_id}
                  logo={logo}
                  muted={!model.enabled}
                  testId={`me-model-row-${model.model_id}`}
                  name={
                    <button
                      type="button"
                      className="max-w-full truncate text-left underline-offset-4 hover:underline focus-visible:underline focus-visible:outline-none"
                      onClick={() => onOpen(model.model_id)}
                      data-testid={`me-model-open-${model.model_id}`}
                    >
                      {title}
                    </button>
                  }
                  tags={tags}
                  trailing={
                    <>
                      {canTest ? (
                        <button
                          type="button"
                          className={`inline-flex h-7 items-center gap-1 rounded-md px-2 text-caption text-fg-secondary transition hover:bg-chat-inset hover:text-fg ${test ? "" : REVEAL}`}
                          aria-expanded={Boolean(test && test.phase !== "running")}
                          onClick={() => onTest(model.model_id)}
                          data-testid={`me-model-test-${model.model_id}`}
                        >
                          {test?.phase === "running" ? <RingSpinner size={12} /> : null}
                          {t("meCore.provider.test")}
                        </button>
                      ) : null}
                      <Switch
                        size="sm"
                        checked={model.enabled}
                        disabled={busyId === model.model_id}
                        onChange={() => onToggle(model)}
                        ariaLabel={t("meCore.cfg.manage.enable", { name: title })}
                      />
                    </>
                  }
                >
                  {test ? <TestResults test={test} /> : null}
                </MeModelLine>
              );
            })}
          </MeModelViewport>
        </div>
      )}
    </div>
  );
}
