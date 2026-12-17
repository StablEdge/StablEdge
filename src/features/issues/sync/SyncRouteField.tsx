/**
 * 新建弹窗与待接入卡片里的「同步到」（Q307）：自己持有单选值，选了才把路由交给外层。
 * 新建默认「内置（不外发）」；待接入卡片以 Agent 的建议为初值，并显示「将同步到：xxx」，本人接入前可改。
 */
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { ISSUE_I18N_NS } from "../constants";
import {
  ISSUE_SYNC_PLATFORM,
  ISSUE_SYNC_ROUTE_BUILTIN,
  ISSUE_SYNC_ROUTE_I18N_PREFIX as R,
} from "./constants";
import { useIssueSyncStore } from "./issueSyncStore";
import { routeOptions, routesOfValue, valueOfRoutes, type IssueSyncRoute } from "./syncRouteLogic";
import { SyncRoutePicker } from "./SyncRoutePicker";
import { useRouteLabel } from "./useRouteLabel";

export interface SyncRouteFieldProps {
  /** 本人改了选择时回调；没改过不回调（外层按「取默认」提交）。 */
  onChange: (routes: IssueSyncRoute[]) => void;
  /** 初值；不给为内置。 */
  initial?: readonly IssueSyncRoute[];
  /** 待接入卡片：选择下方显示「将同步到：xxx」。 */
  showSummary?: boolean;
  testId?: string;
}

export function SyncRouteField({
  onChange,
  initial = [],
  showSummary = false,
  testId,
}: SyncRouteFieldProps) {
  const { t } = useTranslation(ISSUE_I18N_NS);
  const [value, setValue] = useState(() => valueOfRoutes([...initial]));
  const platforms = useIssueSyncStore((s) => s.platforms);
  const label = useRouteLabel();
  const chosen = routesOfValue(value, routeOptions(platforms))[0];
  // 建议的平台后来没启用了：单选落不到可选项上，摘要照实显示建议值，接入时宿主按仍合法的取。
  const summaryRoute = chosen ?? (value === ISSUE_SYNC_ROUTE_BUILTIN ? undefined : initial[0]);
  // Agent 建议同步到的仓库：平台还没连时，「去连接」打开的向导里先替用户选上。
  const repoHint = initial.find((route) => route.platform === ISSUE_SYNC_PLATFORM.GITHUB)?.target;

  return (
    <div className="space-y-1">
      <SyncRoutePicker
        value={value}
        testId={testId}
        repoHint={repoHint}
        onChange={(next, options) => {
          setValue(next);
          onChange(routesOfValue(next, options));
        }}
      />
      {showSummary && (
        <p className="text-micro text-fg-subtle" data-testid="sync-route-summary">
          {t(`${R}.willSyncTo`, {
            target: summaryRoute ? label(summaryRoute) : t(`${R}.builtin`),
          })}
        </p>
      )}
    </div>
  );
}
