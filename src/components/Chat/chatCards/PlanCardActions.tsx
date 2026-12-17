import { useState } from "react";
import { useTranslation } from "react-i18next";
import {
  CHAT_BUTTON_GHOST_CLASS,
  CHAT_BUTTON_PRIMARY_CLASS,
  CHAT_FIELD_CLASS,
} from "../../../features/chat/surface/chatSurfaceStyles";

const REVISE_INPUT_ROWS = 3;

export type PlanCardActionsProps = {
  canExecute: boolean;
  onExecute: () => void;
  /** 提交非空修改说明；由方案卡转成带 `intent=revise` 的 plan 请求。 */
  onRevise: (instruction: string) => void;
};

/**
 * 待确认方案卡底部的「执行方案 / 修改方案」。点修改时在卡内展开修改输入框，
 * 修改要求随请求发出，不再往输入框里预填固定句。
 */
export function PlanCardActions({ canExecute, onExecute, onRevise }: PlanCardActionsProps) {
  const { t } = useTranslation("chat");
  const [revising, setRevising] = useState(false);
  const [instruction, setInstruction] = useState("");
  const trimmed = instruction.trim();

  if (!revising) {
    return (
      <div className="flex items-center gap-2 px-4 py-2.5">
        <button onClick={onExecute} disabled={!canExecute} className={CHAT_BUTTON_PRIMARY_CLASS}>
          {t("plan.execute")}
        </button>
        <button onClick={() => setRevising(true)} className={CHAT_BUTTON_GHOST_CLASS}>
          {t("plan.revise")}
        </button>
      </div>
    );
  }

  return (
    <div className="space-y-2 px-4 py-2.5">
      <textarea
        autoFocus
        rows={REVISE_INPUT_ROWS}
        value={instruction}
        onChange={(e) => setInstruction(e.target.value)}
        placeholder={t("plan.revisePlaceholder")}
        className={`${CHAT_FIELD_CLASS} resize-none`}
      />
      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={() => onRevise(trimmed)}
          disabled={!trimmed}
          className={CHAT_BUTTON_PRIMARY_CLASS}
        >
          {t("plan.reviseSubmit")}
        </button>
        <button
          type="button"
          onClick={() => setRevising(false)}
          className={CHAT_BUTTON_GHOST_CLASS}
        >
          {t("plan.reviseCancel")}
        </button>
      </div>
    </div>
  );
}
