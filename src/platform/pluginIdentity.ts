import { CMD } from "./commands";
import { invokeCmd } from "./invoke";

export async function readPluginHostIdentity() {
  return invokeCmd(CMD.AUTH_GET_ACTIVE_IDENTITY);
}
