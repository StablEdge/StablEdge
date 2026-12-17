/**
 * 收进待办的「研判模型」行：默认跟随「模型 › Agent」，可单独选一个模型。
 *
 * 没有可用模型时整行标红并给「选模型」入口；选中的模型被下架时标为失效，宿主会回落到 Agent 模型
 * （`issue_intake_model.resolve_judge_model_key`）。模型清单复用对话用的 `useModelStore`。
 */
import { useEffect } from "react";
import { useTranslation } from "react-i18next";
import { emitUiEvent } from "../../../../platform/emit";
import { EVENT } from "../../../../platform/events";
import { logger } from "../../../../platform/log";
import { InlineAlert } from "../../../../shared/ui/InlineAlert";
import { useModelStore } from "../../../../stores/modelStore";
import {
  INTAKE_SETTINGS_I18N_NS,
  INTAKE_SETTINGS_I18N_PREFIX,
} from "../../../issues/intake/constants";
import { JUDGE_MODEL_FOLLOW, judgeModelState } from "../../../issues/intake/judgeModel";
import type { SettingsTab } from "../../navigation";
import {
  SettingsActionButton,
  SettingsSelectRow,
  type SettingsOption,
} from "../../ui/SettingsRows";

const P = `${INTAKE_SETTINGS_I18N_PREFIX}.judgeModel`;
/** 「智能体 › 模型」（旧 key `"model"` 仍由导航的 legacy 映射兜底）。 */
const MODEL_TAB: SettingsTab = "agent.model";

function openModelSettings(): void {
  emitUiEvent(EVENT.UI.OPEN_SETTINGS, { tab: MODEL_TAB }).catch((error: unknown) =>
    logger.warn("[intake] 打开模型设置失败:", error),
  );
}

export function IntakeJudgeModelRow({
  value,
  onChange,
}: {
  value: string;
  onChange: (key: string) => void;
}) {
  const { t } = useTranslation(INTAKE_SETTINGS_I18N_NS);
  const models = useModelStore((state) => state.models);
  const agentKey = useModelStore((state) => state.assignments.agent);
  const catalogStatus = useModelStore((state) => state.catalogStatus);
  const loadModels = useModelStore((state) => state.loadModels);

  useEffect(() => {
    if (catalogStatus === "idle") void loadModels();
  }, [catalogStatus, loadModels]);

  const state = judgeModelState({
    loaded: catalogStatus !== "idle",
    availableKeys: models.map((model) => model.key),
    value,
  });
  const nameOf = (key: string) => models.find((model) => model.key === key)?.displayName ?? key;
  const followLabel = agentKey
    ? t(`${P}.followCurrent`, { name: nameOf(agentKey) })
    : t(`${P}.follow`);
  const options: Array<SettingsOption<string>> = [
    { value: JUDGE_MODEL_FOLLOW, label: followLabel },
    ...models.map((model) => ({ value: model.key, label: model.displayName })),
  ];
  if (state.kind === "stale") {
    options.push({ value: state.key, label: state.key, badge: t(`${P}.staleBadge`) });
  }

  return (
    <>
      <SettingsSelectRow<string>
        title={t(`${P}.title`)}
        description={t(`${P}.desc`)}
        value={value}
        options={options}
        onChange={onChange}
        ariaLabel={t(`${P}.title`)}
      />
      {state.kind === "noModel" && (
        <div className="px-4 pb-3">
          <InlineAlert
            tone="danger"
            role="alert"
            actions={
              <SettingsActionButton inline onClick={openModelSettings}>
                {t(`${P}.pickModel`)}
              </SettingsActionButton>
            }
          >
            {t(`${P}.noModel`)}
          </InlineAlert>
        </div>
      )}
      {state.kind === "stale" && (
        <div className="px-4 pb-3">
          <InlineAlert tone="warning">{t(`${P}.stale`)}</InlineAlert>
        </div>
      )}
    </>
  );
}
