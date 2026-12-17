import { useTranslation } from "react-i18next";
import { PROMPT_PIPELINE } from "../../../../generated/promptProtocol";
import type { PromptPipeline } from "../../../../stores/configStore";
import { InlineAlert } from "../../../../shared/ui/InlineAlert";
import { useHarnessEnabled } from "../agent/useHarnessEnabled";

/**
 * 系统提示词补充的管线页签（L11）。「复杂任务」管线只在「复杂任务编排」开着时才会用到：
 * 编排关了，这个页签标灰并注明「未生效」，但仍可点、可编辑；选中它时页签下方提示补充暂不
 * 生效、内容会保留。编排开关读不到时按开着处理。
 */
export function PromptPipelineTabs({
  pipelines,
  value,
  onChange,
}: {
  pipelines: readonly PromptPipeline[];
  value: PromptPipeline;
  onChange: (next: PromptPipeline) => void;
}) {
  const { t } = useTranslation("settings");
  const harnessOff = useHarnessEnabled() === false;
  const inactive = (item: PromptPipeline) => harnessOff && item === PROMPT_PIPELINE.COMPLEX;

  return (
    <>
      <div className="inline-flex flex-wrap gap-0.5 rounded-chat-control bg-chat-inset p-0.5">
        {pipelines.map((item) => (
          <button
            key={item}
            type="button"
            aria-pressed={value === item}
            className={`rounded-chat-control px-3 py-1 text-caption transition-colors ${
              value === item
                ? "bg-chat-selected font-medium text-chat-selected-fg"
                : "text-fg-muted hover:bg-chat-hover hover:text-fg-secondary"
            } ${inactive(item) ? "opacity-60" : ""}`}
            onClick={() => onChange(item)}
          >
            {t(`memoryPrompts.prompts.pipeline.${item}`)}
            {inactive(item) ? t("memoryPrompts.prompts.pipeline.inactive") : null}
          </button>
        ))}
      </div>
      {inactive(value) ? (
        <InlineAlert tone="info">{t("memoryPrompts.prompts.harnessOff")}</InlineAlert>
      ) : null}
    </>
  );
}
