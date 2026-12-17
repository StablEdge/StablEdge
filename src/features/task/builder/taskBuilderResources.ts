/**
 * 任务搭建 Agent 可引用的本机资源：可选模型、远端控制投递目标、agent 节点工具白名单。
 *
 * 这些值在画布里是下拉框选的；不随上下文下发的话，Agent 只能反问用户去抄 key / ID。
 * 任一来源读取失败就给空列表——缺了它 Agent 仍可搭图，只是回到反问。
 */
import { isAuthorizedModelKey } from "../../../stores/modelCatalog";
import { useModelStore } from "../../../stores/modelStore";
import { useToolCatalogStore } from "../../../stores/toolCatalogStore";
import { loadIngressAccounts, PROACTIVE_SEND } from "../../remote-control/ingress/ingressAccounts";

export type TaskBuilderResources = {
  /** 用户本轮在用的模型；agent 节点未指定模型时默认用它。 */
  default_model_key: string;
  models: { model_key: string; name: string }[];
  remote_targets: {
    provider: string;
    account_id: string;
    peers: { peer_id: string; label: string | null }[];
  }[];
  agent_tools: { name: string; summary: string }[];
};

async function remoteTargets(): Promise<TaskBuilderResources["remote_targets"]> {
  const { accounts } = await loadIngressAccounts(PROACTIVE_SEND);
  return accounts.map((account) => ({
    provider: account.provider,
    account_id: account.account_id,
    peers: (account.outbound_peer_allowlist ?? []).map((peer) => ({
      peer_id: peer.peer_id,
      label: peer.label ?? null,
    })),
  }));
}

async function agentTools(): Promise<TaskBuilderResources["agent_tools"]> {
  await useToolCatalogStore.getState().load();
  return useToolCatalogStore
    .getState()
    .options.map((option) => ({ name: option.name, summary: option.summary }));
}

export async function loadTaskBuilderResources(
  defaultModelKey: string,
): Promise<TaskBuilderResources> {
  const [remote, tools] = await Promise.all([remoteTargets(), agentTools()]);
  return {
    default_model_key: defaultModelKey,
    models: useModelStore
      .getState()
      .models.filter((model) => isAuthorizedModelKey([model], model.key))
      .map((model) => ({ model_key: model.key, name: model.displayName || model.label })),
    remote_targets: remote,
    agent_tools: tools,
  };
}
