import { Tooltip } from "antd";
import { Check } from "../../shared/ui/icons";
import { useTranslation } from "react-i18next";
import type { ChatModel } from "../../stores/modelStore";
import { isToolCapable } from "../../stores/modelCatalog";
import { formatNumber, getLocale } from "../../i18n";
import { CHAT_DROPDOWN_CHECK, CHAT_DROPDOWN_OPTION, cascaderRowTone } from "./dropdownStyles";
import { ACCESS_SCOPE_DEDICATED, ModelCapBadges } from "./modelSelectorBranding";
import { formatContextWindow } from "./modelSelectorFormatting";
import { modelRowNames } from "./modelCascaderGroups";

export interface ModelOptionRowProps {
  model: ChatModel;
  selected: boolean;
  hovered: boolean;
  onHover: (key: string) => void;
  onPick: (model: ChatModel) => void;
}

/** 级联第二列的一个可选模型行：名称、能力标识、上下文窗口与选中勾。 */
export function ModelOptionRow({
  model: m,
  selected,
  hovered,
  onHover,
  onPick,
}: ModelOptionRowProps) {
  const { t } = useTranslation("chat");
  const locale = getLocale();
  const contextWindow = formatContextWindow(m.contextWindowTokens);
  const names = modelRowNames(m);
  return (
    <div
      data-cascader-row="model"
      data-selected={selected || undefined}
      onMouseEnter={() => onHover(m.key)}
      onClick={() => onPick(m)}
      className={`group ${CHAT_DROPDOWN_OPTION} cursor-pointer justify-between ${cascaderRowTone(selected, hovered)}`}
    >
      <div className="flex items-center gap-1.5 min-w-0 flex-1">
        <span className="min-w-0 flex flex-col">
          <span className={`truncate ${selected ? "text-fg" : ""}`} title={names.title}>
            {names.title}
          </span>
          {/* 友好名为主、API 原名作副标题（P-015，只在带 source 的目录里出现）。 */}
          {names.apiName && (
            <span
              className="truncate text-micro text-fg-subtle"
              title={names.apiName}
              data-testid="model-cascader-api-name"
            >
              {names.apiName}
            </span>
          )}
        </span>
        <ModelCapBadges
          multimodal={m.isMultimodal}
          dedicated={m.accessScope === ACCESS_SCOPE_DEDICATED}
          chatOnly={!isToolCapable(m)}
          eyeClassName={selected ? "text-brand-500" : "text-brand-300 group-hover:text-brand-500"}
        />
      </div>
      <div className="flex items-center gap-1.5 shrink-0 ml-2">
        {selected && <Check size={14} className={CHAT_DROPDOWN_CHECK} />}
        {contextWindow && (
          <Tooltip
            title={t("usage.maxContextTooltip", {
              count: formatNumber(m.contextWindowTokens!, locale),
              tokensLabel: t("usage.tokens"),
            })}
            placement="top"
          >
            <span className="text-micro text-fg-subtle tabular-nums cursor-help">
              {contextWindow}
            </span>
          </Tooltip>
        )}
      </div>
    </div>
  );
}

/**
 * 当前选中的 key 已不在目录里（模型已下架）：在第二列顶部原样列出，标「已下架」，
 * 不可点——用户只能改选下面仍在架的模型。
 */
export function DelistedModelRow({ modelKey }: { modelKey: string }) {
  const { t } = useTranslation("chat");
  return (
    <div
      data-cascader-row="model"
      data-testid="model-cascader-delisted"
      aria-disabled="true"
      className={`${CHAT_DROPDOWN_OPTION} cursor-not-allowed justify-between text-fg-subtle`}
    >
      <span className="min-w-0 truncate line-through" title={modelKey}>
        {modelKey}
      </span>
      <span className="ml-2 shrink-0 text-micro text-warning">{t("model.delisted.badge")}</span>
    </div>
  );
}
