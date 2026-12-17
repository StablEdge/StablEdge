import { Tooltip } from "antd";
import { ArrowLeftRight } from "../../shared/ui/icons";
import { useTranslation } from "react-i18next";
import { useModelStore } from "../../stores/modelStore";
import { MODEL_SWITCH_DIVIDER_ATTR } from "../../features/chat/question-nav/jumpTarget";

/** 对话中途换了模型：标出由哪个模型切到哪个模型。只用于显示，不进入 Agent 上下文。 */
export function ModelSwitchDivider({ from, to }: { from: string; to: string }) {
  const { t } = useTranslation("chat");
  const fromName = useModelStore((s) => s.models.find((m) => m.key === from)?.displayName) || from;
  const toName = useModelStore((s) => s.models.find((m) => m.key === to)?.displayName) || to;

  return (
    <div
      className="flex items-center gap-3 rounded-md text-caption text-fg-subtle select-none"
      data-testid="model-switch-divider"
      {...{ [MODEL_SWITCH_DIVIDER_ATTR]: "" }}
    >
      <div className="h-px flex-1 bg-line" />
      <Tooltip title={t("modelSwitch.hint")}>
        <span className="inline-flex min-w-0 cursor-default items-center gap-1">
          <ArrowLeftRight size={12} className="shrink-0" />
          <span className="truncate">{t("modelSwitch.label", { from: fromName, to: toName })}</span>
        </span>
      </Tooltip>
      <div className="h-px flex-1 bg-line" />
    </div>
  );
}
