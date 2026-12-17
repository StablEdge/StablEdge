import { CONDITION_LOGICAL_OPERATORS, defineNodeSpec, type ConfigOf } from "./nodeSpec";
import { port } from "./ports";

export const conditionDef = defineNodeSpec({
  type: "condition",
  label: "nodeType.condition",
  category: "control",
  icon: "GitBranch",
  inputs: [port("data")],
  // `exceeded` 曾声明在这里但全仓无任何代码产出它（runner 只返回 true / false），
  // 用户从它拉出的边永远不激活，F1 删除。
  outputs: [port("true"), port("false")],
  configFields: {
    logical_operator: {
      kind: "enum",
      options: CONDITION_LOGICAL_OPERATORS,
      default: "and",
      wireKey: "logicalOperator",
      wireOptional: true,
      wireEnum: true,
    },
    conditions: {
      kind: "clauses",
      default: [],
      wireOptional: true,
    },
    max_passes: {
      kind: "number",
      wireKey: "maxPasses",
      default: 5,
      wireOptional: true,
      nullable: true,
    },
  },
  maxExecutions: 50,
});

export type ConditionRunnerConfig = ConfigOf<typeof conditionDef>;
