/**
 * 「同步到」单选（Q307）：第一项「内置（不外发）」，其后每个平台一项。已启用的显示「GitHub ·
 * owner/repo」「飞书项目 · 空间」；没连接或没启用的灰显，旁边的「去连接」打开连接向导
 *（`useSyncRouteConnect`），连好回来自动选中。新建弹窗、待接入卡片共用；任务详情右栏用收成一行的
 * `SyncRouteSelect`。
 */
import { useEffect, useId } from "react";
import { useTranslation } from "react-i18next";
import { ISSUE_I18N_NS } from "../constants";
import { ISSUE_SYNC_ROUTE_BUILTIN, ISSUE_SYNC_ROUTE_I18N_PREFIX as R } from "./constants";
import { useIssueSyncStore } from "./issueSyncStore";
import { routeOptions, type SyncRouteOption } from "./syncRouteLogic";
import { useRouteLabel } from "./useRouteLabel";
import { useSyncRouteConnect } from "./useSyncRouteConnect";

const ROW_CLASS = "flex items-center gap-2 text-caption";
const LABEL_ON_CLASS = "flex items-center gap-1.5 text-fg";
const LABEL_OFF_CLASS = "flex items-center gap-1.5 text-fg-subtle";
const LINK_CLASS = "rounded px-1 text-caption text-info hover:underline";

export interface SyncRoutePickerProps {
  /** 选中值：`builtin` 或 `平台:目标`。 */
  value: string;
  onChange: (value: string, options: SyncRouteOption[]) => void;
  disabled?: boolean;
  testId?: string;
  /** 「去连接」打开的向导里预选的仓库（`所有者/仓库名`）。 */
  repoHint?: string;
}

export function SyncRoutePicker({
  value,
  onChange,
  disabled = false,
  testId = "sync-route-picker",
  repoHint,
}: SyncRoutePickerProps) {
  const { t } = useTranslation(ISSUE_I18N_NS);
  const name = useId();
  const platforms = useIssueSyncStore((s) => s.platforms);
  const loaded = useIssueSyncStore((s) => s.loaded);
  const options = routeOptions(platforms);
  const label = useRouteLabel();
  const connect = useSyncRouteConnect(onChange, repoHint);

  useEffect(() => {
    if (!loaded) void useIssueSyncStore.getState().refresh();
  }, [loaded]);

  const radio = (optionValue: string, enabled: boolean) => (
    <input
      type="radio"
      name={name}
      value={optionValue}
      checked={value === optionValue}
      disabled={disabled || !enabled}
      onChange={() => onChange(optionValue, options)}
    />
  );

  return (
    <fieldset className="space-y-1" data-testid={testId}>
      <legend className="text-caption text-fg-secondary">{t(`${R}.label`)}</legend>
      <div role="radiogroup" className="flex flex-wrap items-center gap-x-4 gap-y-1">
        <label className={`${ROW_CLASS} ${LABEL_ON_CLASS}`}>
          {radio(ISSUE_SYNC_ROUTE_BUILTIN, true)}
          {t(`${R}.builtin`)}
        </label>
        {options.map((option) => (
          <span key={option.platform} className={ROW_CLASS}>
            <label
              className={option.enabled ? LABEL_ON_CLASS : LABEL_OFF_CLASS}
              data-testid={`sync-route-option-${option.platform}`}
            >
              {radio(option.value, option.enabled)}
              {label(option)}
            </label>
            {!option.enabled && (
              <button
                type="button"
                className={LINK_CLASS}
                onClick={() => connect(option.platform)}
                data-testid={`sync-route-connect-${option.platform}`}
              >
                {t(`${R}.connect`)}
              </button>
            )}
          </span>
        ))}
      </div>
    </fieldset>
  );
}
