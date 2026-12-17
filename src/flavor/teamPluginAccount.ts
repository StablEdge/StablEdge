/**
 * 团队版专有模块表·插件账号：StablEdge Me 的空实现（Me 没有账号额度，插件 `account.*` 不注册）。
 * me 档构建时 vite.config.ts 把 `flavor/teamPluginAccount` 指到这里，导出开源树时替换 `teamPluginAccount.ts`。
 */
import type { TeamPluginAccount } from "./teamTables.types";

const noop = () => undefined;

export const TEAM_PLUGIN_ACCOUNT = {
  installPluginAccount: () => noop,
} satisfies TeamPluginAccount;
