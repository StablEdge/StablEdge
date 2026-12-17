/**
 * Flow 画布的节点注册表注入点（设计 §4.3：画布通用件归 Flow 域）。
 *
 * `BaseFlowNode` 等画布展示件只通过 [`FlowNodeRegistryProvider`] 获取
 * 场景域注册表。通用画布层不持有任何产品域默认注册表。
 */
import { createContext, useContext } from "react";
import type { NodeTypeDefinition, PortDefinition } from "../../../types/workflow";

export interface FlowNodeRegistry {
  getDef(type: string): NodeTypeDefinition | undefined;
  getEffectiveOutputs(type: string, config: Record<string, unknown>): PortDefinition[];
  /** 翻译节点定义里存的 i18n key（`nodeType.*` / `port.*`）。 */
  translateLabel(labelKey: string, options?: Record<string, unknown>): string;
}

const FlowNodeRegistryContext = createContext<FlowNodeRegistry | null>(null);

export const FlowNodeRegistryProvider = FlowNodeRegistryContext.Provider;

export function useFlowNodeRegistry(): FlowNodeRegistry {
  const registry = useContext(FlowNodeRegistryContext);
  if (!registry) {
    throw new Error("FlowNodeRegistryProvider is required");
  }
  return registry;
}
