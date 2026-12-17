/**
 * 节点级深度思考开关（agent / llm 两个节点共用）。
 *
 * 对话页那颗开关记在全局 store 里，任务不能跟着它走：任务是定时无人值守跑的，昨天跑通的
 * 图不该因为今天有人在对话页顺手关了思考就换一种跑法。所以这里写进节点 config。
 */
import { useTranslation } from "react-i18next";
import { THINKING_MODES } from "../../../flow/nodes/defs/nodeSpec";
import { INPUT_CLASS, LABEL_CLASS } from "../fieldStyles";

const OPTION_LABEL_KEYS: Record<(typeof THINKING_MODES)[number], string> = {
  auto: "form.thinkingAuto",
  off: "form.thinkingOff",
};

export function TaskThinkingField({
  value,
  onChange,
}: {
  value: unknown;
  onChange: (mode: string) => void;
}) {
  const { t } = useTranslation("tasks");
  return (
    <div>
      <label className={LABEL_CLASS}>{t("form.thinking")}</label>
      <select
        value={value === "off" ? "off" : "auto"}
        onChange={(event) => onChange(event.target.value)}
        className={INPUT_CLASS}
      >
        {THINKING_MODES.map((mode) => (
          <option key={mode} value={mode}>
            {t(OPTION_LABEL_KEYS[mode])}
          </option>
        ))}
      </select>
    </div>
  );
}
