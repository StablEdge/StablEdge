/**
 * 能力页 › CLI 的宿主命令封装：写命令统一带账号作用域令牌，组件不直接拼 args。
 * 写命令都返回最新的全量列表（W4a 契约 §1）。
 */
import type { TFunction } from "i18next";
import type { CliToolInput, CliToolPatch } from "../../../generated/commands";
import { requireAccountScopeToken } from "../../../platform/accountScope";
import { CMD } from "../../../platform/commands";
import { CommandError, invokeCmd } from "../../../platform/invoke";
import { CLI_ERROR_I18N_PREFIX, KNOWN_CLI_ERROR_CODES } from "./constantsErrors";

const scope = () => requireAccountScopeToken();

export const cliApi = {
  list: () => invokeCmd(CMD.CLI_LIST),
  listAvailable: () => invokeCmd(CMD.CLI_LIST_AVAILABLE),
  scan: () => invokeCmd(CMD.CLI_SCAN, { scopeToken: scope() }),
  add: (input: CliToolInput) => invokeCmd(CMD.CLI_ADD, { input, scopeToken: scope() }),
  update: (name: string, input: CliToolPatch) =>
    invokeCmd(CMD.CLI_UPDATE, { name, input, scopeToken: scope() }),
  setEnabled: (name: string, enabled: boolean) =>
    invokeCmd(CMD.CLI_SET_ENABLED, { name, enabled, scopeToken: scope() }),
  remove: (name: string) => invokeCmd(CMD.CLI_REMOVE, { name, scopeToken: scope() }),
  redetect: (name: string | null) => invokeCmd(CMD.CLI_REDETECT, { name, scopeToken: scope() }),
};

/** 命令失败时给界面的一句话：CLI 专属错误码用固定文案，其余用宿主的 message，不回显参数。 */
export function cliErrorText(error: unknown, t: TFunction): string {
  if (CommandError.is(error) && KNOWN_CLI_ERROR_CODES.has(error.code)) {
    return t(`${CLI_ERROR_I18N_PREFIX}${error.code}`);
  }
  if (error instanceof Error && error.message) return error.message;
  return String(error);
}
