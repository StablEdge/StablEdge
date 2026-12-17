import { Plus, Trash2 } from "../../../../shared/ui/icons";
import { useTranslation } from "react-i18next";
import {
  CONDITION_LOGICAL_OPERATORS,
  CONDITION_OPERATORS,
  type ConditionClause,
} from "../../../flow/nodes/defs/nodeSpec";
import type { ConditionRunnerConfig } from "../../../flow/nodes/defs/condition";
import { INPUT_CLASS, LABEL_CLASS } from "../fieldStyles";
import { TaskVariableRefInput, type TaskVariableContext } from "./TaskVariableRefInput";

const RIGHTLESS_OPERATORS = new Set(["empty", "not_empty"]);

export function ConfigFieldsCondition({
  config,
  onChange,
  variableContext,
}: {
  config: Record<string, unknown>;
  onChange: (patch: Record<string, unknown>) => void;
  variableContext: TaskVariableContext;
}) {
  const { t } = useTranslation("tasks");
  const typed = config as ConditionRunnerConfig;
  const clauses = typed.conditions ?? [];

  const updateClause = (index: number, patch: Partial<ConditionClause>) => {
    onChange({
      conditions: clauses.map((clause, clauseIndex) =>
        clauseIndex === index ? { ...clause, ...patch } : clause,
      ),
    });
  };

  return (
    <div className="flex flex-col gap-3">
      <div>
        <label className={LABEL_CLASS}>{t("form.conditionLogic")}</label>
        <select
          value={typed.logical_operator ?? "and"}
          onChange={(event) => onChange({ logical_operator: event.target.value })}
          className={INPUT_CLASS}
        >
          {CONDITION_LOGICAL_OPERATORS.map((operator) => (
            <option key={operator} value={operator}>
              {t(operator === "and" ? "form.conditionAnd" : "form.conditionOr")}
            </option>
          ))}
        </select>
      </div>

      <div className="flex items-center justify-between">
        <label className={LABEL_CLASS}>{t("form.conditionClauses")}</label>
        <button
          type="button"
          onClick={() =>
            onChange({
              conditions: [...clauses, { left: "", operator: "is", right: "" }],
            })
          }
          className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-caption text-task-accent hover:bg-task-accent/10"
        >
          <Plus size={13} />
          {t("form.conditionAdd")}
        </button>
      </div>

      {clauses.length === 0 && (
        <p className="text-caption text-fg-subtle">{t("form.conditionEmpty")}</p>
      )}

      {clauses.map((clause, index) => (
        <div key={index} className="space-y-2 rounded-lg border border-line p-2.5">
          <div className="flex items-center gap-1.5">
            <TaskVariableRefInput
              value={clause.left}
              onChange={(left) => updateClause(index, { left })}
              variableContext={variableContext}
              placeholder={t("form.conditionLeftPlaceholder")}
              className="min-w-0 flex-1 font-mono text-caption"
            />
            <button
              type="button"
              onClick={() =>
                onChange({ conditions: clauses.filter((_, clauseIndex) => clauseIndex !== index) })
              }
              title={t("action.delete")}
              className="shrink-0 rounded-md p-2 text-fg-subtle hover:bg-danger-soft hover:text-danger"
            >
              <Trash2 size={14} />
            </button>
          </div>
          <select
            value={clause.operator}
            onChange={(event) =>
              updateClause(index, {
                operator: event.target.value as ConditionClause["operator"],
              })
            }
            className={INPUT_CLASS}
          >
            {CONDITION_OPERATORS.map((operator) => (
              <option key={operator} value={operator}>
                {t(`form.conditionOperator.${operator}`)}
              </option>
            ))}
          </select>
          {!RIGHTLESS_OPERATORS.has(clause.operator) && (
            <TaskVariableRefInput
              value={clause.right}
              onChange={(right) => updateClause(index, { right })}
              variableContext={variableContext}
              placeholder={t("form.conditionRightPlaceholder")}
              className="font-mono text-caption"
            />
          )}
        </div>
      ))}

      <div>
        <label className={LABEL_CLASS}>{t("form.maxPasses")}</label>
        <input
          type="number"
          min={1}
          value={typed.max_passes}
          onChange={(event) =>
            onChange({ max_passes: event.target.value === "" ? 5 : Number(event.target.value) })
          }
          className={INPUT_CLASS}
        />
      </div>
    </div>
  );
}
