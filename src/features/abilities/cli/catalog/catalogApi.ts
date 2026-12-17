/**
 * 推荐目录（0.4.7 P2）的宿主命令封装：安装与登录带账号作用域令牌，组件不直接拼 args。
 * 界面（设置页「推荐」区）在 P8 做；登录状态变化订阅 `EVENT.HOST.CLI_AUTH_CHANGED`。
 */
import type { CliLoginStep } from "../../../../generated/commands";
import { requireAccountScopeToken } from "../../../../platform/accountScope";
import { CMD } from "../../../../platform/commands";
import { invokeCmd } from "../../../../platform/invoke";

const scope = () => requireAccountScopeToken();

export const cliCatalogApi = {
  list: () => invokeCmd(CMD.CLI_CATALOG_LIST),
  plan: (catalogId: string) => invokeCmd(CMD.CLI_CATALOG_PLAN, { catalogId }),
  install: (catalogId: string) =>
    invokeCmd(CMD.CLI_CATALOG_INSTALL, { catalogId, scopeToken: scope() }),
  status: (catalogId: string) => invokeCmd(CMD.CLI_CATALOG_STATUS, { catalogId }),
  /** `step` 省略即登录；设备码类条目首次使用前传 `"setup"`（视图 `hasSetup` 为真时）。 */
  login: (catalogId: string, step: CliLoginStep | null = null) =>
    invokeCmd(CMD.CLI_CATALOG_LOGIN, { catalogId, step, scopeToken: scope() }),
};
