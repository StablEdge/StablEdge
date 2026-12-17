/** 「同步到」平台项的显示名（Q307）：`GitHub · owner/repo`；没有目标时只有平台名。 */
import { useTranslation } from "react-i18next";
import { ISSUE_I18N_NS } from "../constants";
import { ISSUE_SYNC_ROUTE_I18N_PREFIX as R } from "./constants";

export function useRouteLabel(): (option: { platform: string; target: string }) => string {
  const { t } = useTranslation(ISSUE_I18N_NS);
  return ({ platform, target }) => {
    const name = t(`${R}.platform.${platform}`);
    return target ? t(`${R}.optionLabel`, { platform: name, target }) : name;
  };
}
