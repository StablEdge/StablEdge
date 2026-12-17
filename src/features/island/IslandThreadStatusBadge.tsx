import { useTranslation } from "react-i18next";
import type { IslandStatus } from "./islandStatus";
import {
  ISLAND_ROW_STATUS_CLASS,
  ISLAND_ROW_STATUS_DOT_BASE_CLASS,
  ISLAND_ROW_STATUS_DOT_CLASS,
  ISLAND_ROW_STATUS_LABEL_KEY,
} from "./islandSwitcherConstants";

/** 切换列表每行的状态（回复中 / 等你处理 / 未读）；空闲不占位。判据与小球状态环同一套。 */
export function IslandThreadStatusBadge({ status }: { status: IslandStatus }) {
  const { t } = useTranslation("shell");
  if (status === "idle") return null;
  return (
    <span className={ISLAND_ROW_STATUS_CLASS} data-status={status}>
      <span
        aria-hidden="true"
        className={`${ISLAND_ROW_STATUS_DOT_BASE_CLASS} ${ISLAND_ROW_STATUS_DOT_CLASS[status]}`}
      />
      {t(ISLAND_ROW_STATUS_LABEL_KEY[status])}
    </span>
  );
}
