/**
 * 设置 › Agent › 安全里「运行命令的默认规则」的常量：四条规则的顺序与取值、i18n key（`settings` 命名空间）、
 * 测试 id。规则本身由宿主执行（`issues::exec_cap_choice`），这里只是照着写给人看，改规则要两边一起改。
 */

export const DISPATCH_RULE_ID = {
  superior: "superior",
  allowlist: "allowlist",
  others: "others",
  external: "external",
} as const;
export type DispatchRuleId = (typeof DISPATCH_RULE_ID)[keyof typeof DISPATCH_RULE_ID];

export interface DispatchRule {
  id: DispatchRuleId;
  /** 这条规则的默认值：允许还是不允许。 */
  allowed: boolean;
  /** 只和同事派任务有关：个人账号没有同事，不显示。 */
  colleagueOnly: boolean;
  titleKey: string;
  descKey: string;
  /** 判定细则太长时收进「了解更多」（12-01：说明只留一行）。 */
  detailKey?: string;
}

export const DISPATCH_RULES: readonly DispatchRule[] = [
  {
    id: DISPATCH_RULE_ID.superior,
    allowed: true,
    colleagueOnly: true,
    titleKey: "agent.dispatchRules.superior.title",
    descKey: "agent.dispatchRules.superior.desc",
    detailKey: "agent.dispatchRules.superior.descDetail",
  },
  {
    id: DISPATCH_RULE_ID.allowlist,
    allowed: true,
    colleagueOnly: true,
    titleKey: "agent.dispatchRules.allowlist.title",
    descKey: "agent.dispatchRules.allowlist.desc",
    detailKey: "agent.dispatchRules.allowlist.descDetail",
  },
  {
    id: DISPATCH_RULE_ID.others,
    allowed: false,
    colleagueOnly: true,
    titleKey: "agent.dispatchRules.others.title",
    descKey: "agent.dispatchRules.others.desc",
  },
  {
    id: DISPATCH_RULE_ID.external,
    allowed: false,
    colleagueOnly: false,
    titleKey: "agent.dispatchRules.external.title",
    descKey: "agent.dispatchRules.external.desc",
  },
];

export const DISPATCH_RULES_KEY = {
  title: "agent.dispatchRules.title",
  desc: "agent.dispatchRules.desc",
  allow: "agent.dispatchRules.allow",
  deny: "agent.dispatchRules.deny",
} as const;

/** 每条规则一行，`data-rule` 是规则 id，`data-allowed` 是默认值。 */
export const DISPATCH_RULE_TEST_ID = "dispatch-rule";

export const DISPATCH_RULE_ICON_SIZE = 14;
