import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { McpToolView } from "../../../../generated/commands";
import { ToneTag, type ToneTagTone } from "../../../../shared/ui/ToneTag";
import { CHAT_BUTTON_GHOST_CLASS } from "../../../chat/surface/chatSurfaceStyles";
import {
  ALLOW_PICKER_VISIBLE_ROWS,
  TEST_ID_ALLOW_ROW,
  TOOL_HINT_TAG,
  type ToolHintTag,
} from "../constantsAllow";
import { toolHintTag } from "../mcpMayModify";

const TAG_TONE: Readonly<Record<ToolHintTag, ToneTagTone>> = {
  [TOOL_HINT_TAG.READ_ONLY]: "success",
  [TOOL_HINT_TAG.ADDITIVE]: "neutral",
  [TOOL_HINT_TAG.DESTRUCTIVE]: "warning",
  [TOOL_HINT_TAG.UNDECLARED]: "warning",
};
const ROW_CLASS = "flex items-center gap-2.5 border-t border-line px-2.5 py-1.5 first:border-t-0";

/**
 * 「只放行我勾选的工具」的勾选表（设计稿 ③b）：快捷勾选、已选计数、工具 / 说明 / 标注三列，
 * 多出的行收在「另外 N 个 · 展开」里。标注是服务器自报，只作参考。
 */
export function McpAllowToolsTable({
  tools,
  picked,
  onChange,
}: {
  tools: readonly McpToolView[];
  picked: ReadonlySet<string>;
  onChange: (next: Set<string>) => void;
}) {
  const { t } = useTranslation("chat");
  const [expanded, setExpanded] = useState(false);
  const visible = expanded ? tools : tools.slice(0, ALLOW_PICKER_VISIBLE_ROWS);
  const rest = tools.length - visible.length;
  const readOnly = tools.filter(
    (tool) => toolHintTag(tool.annotations) === TOOL_HINT_TAG.READ_ONLY,
  );
  const toggle = (name: string, on: boolean) => {
    const next = new Set(picked);
    if (on) next.add(name);
    else next.delete(name);
    onChange(next);
  };
  const quick = [
    { key: "pickReadOnly", names: readOnly.map((tool) => tool.name) },
    { key: "pickAll", names: tools.map((tool) => tool.name) },
    { key: "pickNone", names: [] },
  ];
  return (
    <div className="grid gap-1.5">
      <div className="flex flex-wrap items-center gap-1.5 text-caption text-fg-muted">
        {t("abilityInstall.followUp.quick")}
        {quick.map((item) => (
          <button
            key={item.key}
            type="button"
            onClick={() => onChange(new Set(item.names))}
            className={CHAT_BUTTON_GHOST_CLASS}
          >
            {t(`abilityInstall.followUp.${item.key}`)}
          </button>
        ))}
        <span className="ml-auto tabular-nums">
          {t("abilityInstall.followUp.selectedCount", {
            picked: picked.size,
            total: tools.length,
          })}
        </span>
      </div>
      <div className="overflow-hidden rounded-lg border border-line bg-surface text-caption">
        <div className={`${ROW_CLASS} text-micro text-fg-subtle`}>
          <span className="w-4 shrink-0" />
          <span className="w-44 shrink-0">{t("abilityInstall.followUp.colTool")}</span>
          <span className="min-w-0 flex-1">{t("abilityInstall.followUp.colDesc")}</span>
          <span className="shrink-0">{t("abilityInstall.followUp.colTag")}</span>
        </div>
        {visible.map((tool) => {
          const tag = toolHintTag(tool.annotations);
          return (
            <label
              key={tool.name}
              data-testid={TEST_ID_ALLOW_ROW}
              className={`${ROW_CLASS} cursor-pointer`}
            >
              <input
                type="checkbox"
                className="w-4 shrink-0"
                checked={picked.has(tool.name)}
                onChange={(event) => toggle(tool.name, event.target.checked)}
                aria-label={t("abilityInstall.followUp.selectTool", { name: tool.name })}
              />
              <span className="w-44 shrink-0 truncate font-mono text-fg">{tool.name}</span>
              <span className="min-w-0 flex-1 truncate text-fg-muted">
                {tool.description ?? tool.title ?? ""}
              </span>
              <ToneTag tone={TAG_TONE[tag]}>{t(`abilityInstall.followUp.tag.${tag}`)}</ToneTag>
            </label>
          );
        })}
        {rest > 0 && (
          <div className={`${ROW_CLASS} text-fg-muted`}>
            {t("abilityInstall.followUp.more", { rest })}
            <button
              type="button"
              onClick={() => setExpanded(true)}
              className={CHAT_BUTTON_GHOST_CLASS}
            >
              {t("abilityInstall.followUp.expand")}
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
