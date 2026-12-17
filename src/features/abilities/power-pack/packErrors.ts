/** 功力包命令错误 → 界面文案（`skills:powerPack.errors.<CODE>`，见 docs/error-codes.md §50）。 */
import type { TFunction } from "i18next";
import { CommandError } from "../../../platform/invoke";
import { PACK_I18N_ERROR } from "../../chat/power-pack/constants";

const PACK_ERROR_PREFIX = "POWER_PACK_";
const GENERIC_KEY = `${PACK_I18N_ERROR}generic`;

export function packErrorText(t: TFunction, error: unknown): string {
  const code = CommandError.is(error) ? error.code : "";
  return t(code.startsWith(PACK_ERROR_PREFIX) ? `${PACK_I18N_ERROR}${code}` : GENERIC_KEY, {
    ns: "skills",
  });
}
