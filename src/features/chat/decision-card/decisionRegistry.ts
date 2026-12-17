import type { ComponentType } from "react";
import type { LucideIcon } from "../../../shared/ui/icons";

/**
 * 「待你确认」卡的注册表。每种卡只声明自己是谁、叫什么、正文长什么样；
 * 分派、待确定面板的镜像摘要、导航条文字都从这里取，不再写 if 链。
 *
 * 提问家族登记在 `components/Chat/chatCards/questionDecisionKinds.tsx`，
 * 审批家族登记在 `components/Chat/chatCards/approvalDecisionKinds.tsx`。
 *
 * `P` 是卡片的原始入参（工具确认的 part、提问的 spec……），由各家族的分派入口决定。
 */
export type DecisionKind<P> = {
  /** 全局唯一，如 `shell`、`mcp_tool`、`credential`。 */
  kind: string;
  /** 这张卡认不认这份入参。按注册顺序匹配，先到先得。 */
  match: (input: P) => boolean;
  /**
   * 卡头图标固定的卡才给，值必须和卡头实际画的一致。卡头图标随入参变的不给
   * （如审批通用卡按工具名取），由家族自己的取图标函数决定，保证卡头和别处同源。
   */
  icon?: LucideIcon;
  /** 卡头标题的 i18n 键（chat 命名空间）。 */
  titleKey: string;
  /** 同一种卡按载荷分标题时给（如安装 MCP / CLI）；没给就用 `titleKey`。取键走 `decisionTitleKey`。 */
  titleKeyOf?: (input: P) => string;
  /** 卡头摘要；镜像行和导航条也用这一句，三处措辞一致。 */
  summary: (input: P) => string;
  /**
   * 结局行标题的 i18n 键，说做了什么（「执行命令」），而不是卡头的「代码执行确认」；
   * 没给就用卡头标题。取键走 `decisionOutcomeKey`。
   */
  outcomeKey?: string;
  /** 正文，挂在外壳上。 */
  Body?: ComponentType<{ input: P }>;
  /** 结局行展开后看的原内容；没给就用 `Body`，两个都没有就不能展开。 */
  Detail?: ComponentType<{ input: P }>;
  /** 整张卡（内部自己用 DecisionCard 外壳），用于有自己状态和宿主命令的专用卡。 */
  Card?: ComponentType<P>;
  /** 能否出现在「上一条 / 下一条」导航里。 */
  navigable: boolean;
  /** 能否在待确定面板里批量作答。 */
  batchable: boolean;
};

export type DecisionRegistry<P> = {
  register: (entry: DecisionKind<P>) => void;
  resolve: (input: P) => DecisionKind<P> | null;
  /**
   * 一批入参里挑一张卡：按注册顺序过每种卡，取第一个被它认下的入参。
   * 顺序即优先级，同一批里出现多种时取注册在前的那种。
   */
  pick: (inputs: readonly P[]) => { entry: DecisionKind<P>; input: P } | null;
  kinds: () => readonly string[];
};

/** 这张卡对这份入参的卡头标题键。 */
export function decisionTitleKey<P>(entry: DecisionKind<P>, input: P): string {
  return entry.titleKeyOf?.(input) ?? entry.titleKey;
}

/** 这张卡结束后结局行的标题键。 */
export function decisionOutcomeKey<P>(entry: DecisionKind<P>, input: P): string {
  return entry.outcomeKey ?? decisionTitleKey(entry, input);
}

/** 每个家族（提问、审批）各建一份注册表；同一家族里 kind 重复直接报错，免得后注册的被静默吞掉。 */
export function createDecisionRegistry<P>(family: string): DecisionRegistry<P> {
  const entries: DecisionKind<P>[] = [];
  return {
    register(entry) {
      if (entries.some((item) => item.kind === entry.kind)) {
        throw new Error(`[decision-card] ${family}: duplicate kind "${entry.kind}"`);
      }
      entries.push(entry);
    },
    resolve(input) {
      return entries.find((item) => item.match(input)) ?? null;
    },
    pick(inputs) {
      for (const entry of entries) {
        const input = inputs.find((item) => entry.match(item));
        if (input !== undefined) return { entry, input };
      }
      return null;
    },
    kinds() {
      return entries.map((item) => item.kind);
    },
  };
}
