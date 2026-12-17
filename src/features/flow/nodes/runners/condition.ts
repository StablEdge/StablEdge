import type { Node } from "@xyflow/react";
import type { WorkflowNodeData } from "../../../../types/workflow";
import { resolveTemplateValue, stringifyResolvedValue } from "../../engine/inputResolver";
import type { ExecContext } from "../../engine/types";
import type { ConditionClause, ConditionOperator } from "../defs/nodeSpec";
import type { ConditionRunnerConfig } from "../defs/condition";

function isEmpty(value: unknown): boolean {
  if (value === null || value === undefined || value === "") return true;
  if (Array.isArray(value)) return value.length === 0;
  if (typeof value === "object") return Object.keys(value).length === 0;
  return false;
}

function equal(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true;
  if (left !== null && typeof left === "object") {
    try {
      return JSON.stringify(left) === JSON.stringify(right);
    } catch {
      return false;
    }
  }
  return stringifyResolvedValue(left) === stringifyResolvedValue(right);
}

function contains(left: unknown, right: unknown): boolean {
  if (Array.isArray(left)) return left.some((item) => equal(item, right));
  if (left !== null && typeof left === "object") {
    return Object.prototype.hasOwnProperty.call(left, stringifyResolvedValue(right));
  }
  return stringifyResolvedValue(left).includes(stringifyResolvedValue(right));
}

export function evaluateConditionOperator(
  operator: ConditionOperator,
  left: unknown,
  right: unknown,
): boolean {
  switch (operator) {
    case "is":
      return equal(left, right);
    case "is_not":
      return !equal(left, right);
    case "contains":
      return contains(left, right);
    case "not_contains":
      return !contains(left, right);
    case "starts_with":
      return stringifyResolvedValue(left).startsWith(stringifyResolvedValue(right));
    case "ends_with":
      return stringifyResolvedValue(left).endsWith(stringifyResolvedValue(right));
    case "empty":
      return isEmpty(left);
    case "not_empty":
      return !isEmpty(left);
    case "eq":
    case "ne":
    case "gt":
    case "lt":
    case "ge":
    case "le": {
      const leftNumber = Number(left);
      const rightNumber = Number(right);
      if (!Number.isFinite(leftNumber) || !Number.isFinite(rightNumber)) return false;
      if (operator === "eq") return leftNumber === rightNumber;
      if (operator === "ne") return leftNumber !== rightNumber;
      if (operator === "gt") return leftNumber > rightNumber;
      if (operator === "lt") return leftNumber < rightNumber;
      if (operator === "ge") return leftNumber >= rightNumber;
      return leftNumber <= rightNumber;
    }
  }
}

function evaluateClause(
  clause: ConditionClause,
  fallbackData: unknown,
  outputs: Map<string, Record<string, unknown>>,
): boolean {
  const left = clause.left.trim() ? resolveTemplateValue(clause.left, outputs) : fallbackData;
  const right = resolveTemplateValue(clause.right, outputs);
  return evaluateConditionOperator(clause.operator, left, right);
}

export async function execCondition(
  node: Node<WorkflowNodeData>,
  inputs: Record<string, unknown>,
  ctx: ExecContext,
): Promise<Record<string, unknown>> {
  const config = node.data.config as ConditionRunnerConfig;
  const clauses = config.conditions ?? [];
  const matched =
    clauses.length === 0
      ? true
      : config.logical_operator === "or"
        ? clauses.some((clause) => evaluateClause(clause, inputs.data, ctx.outputs))
        : clauses.every((clause) => evaluateClause(clause, inputs.data, ctx.outputs));
  const activePort = matched ? "true" : "false";
  ctx.log(node.id, "info", `条件结果: ${activePort}`);
  return {
    [activePort]: inputs.data,
    __activePorts: [activePort],
  };
}
