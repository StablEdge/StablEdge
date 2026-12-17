import type { ConnectorAccountConfig, ConnectorProvider } from "../../generated/commands";
import type { AgentSlot, ChatModel } from "../../stores/modelStore";
import { isDelistedModelKey } from "../../stores/modelCatalog";

export interface DelistedRole {
  slot: AgentSlot;
  modelKey: string;
}

export interface DelistedConnection {
  provider: ConnectorProvider;
  accountId: string;
  modelKey: string;
}

export interface DelistedModels {
  roles: DelistedRole[];
  connections: DelistedConnection[];
}

/**
 * 设置里引用了、但已不在当前模型目录里的模型。
 *
 * 只在目录**确实加载成功**时有意义：目录为空或不可用（离线、授权失败）时每个设置都会被
 * 误判成下架，调用方必须先看 `catalogStatus === "ready"`。
 */
export function findDelistedModels(
  models: ChatModel[],
  assignments: Partial<Record<AgentSlot, string>>,
  accounts: ConnectorAccountConfig[],
): DelistedModels {
  const gone = (key: string | null | undefined): key is string => isDelistedModelKey(models, key);
  return {
    roles: (Object.entries(assignments) as [AgentSlot, string | undefined][]).flatMap(
      ([slot, modelKey]) => (gone(modelKey) ? [{ slot, modelKey }] : []),
    ),
    connections: accounts.flatMap((account) =>
      gone(account.model_key)
        ? [
            {
              provider: account.provider,
              accountId: account.account_id,
              modelKey: account.model_key,
            },
          ]
        : [],
    ),
  };
}

/** 同一组下架项只提示一次；组合变了（又下架一个、或修好了一个）才重新提示。 */
export function delistedSignature(delisted: DelistedModels): string {
  return [
    ...delisted.roles.map((role) => `role:${role.slot}:${role.modelKey}`),
    ...delisted.connections.map(
      (item) => `conn:${item.provider}:${item.accountId}:${item.modelKey}`,
    ),
  ]
    .sort()
    .join("|");
}
