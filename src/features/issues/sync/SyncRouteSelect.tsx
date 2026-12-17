/**
 * 任务详情右栏的「同步到」（Q307），收成和属性一样的一行：`同步到  [内置（不外发） ▾]`。
 * 选项与 `SyncRoutePicker` 相同：第一项内置，其后每个平台一项；没连接或没启用的平台不能选、
 * 名字后面标「未连接」，下面给一个「去连接」：打开连接向导，连好回来自动选中（`useSyncRouteConnect`）。
 */
import { useEffect, useId } from "react";
import { useTranslation } from "react-i18next";
import { ISSUE_I18N_NS } from "../constants";
import { ISSUE_SYNC_ROUTE_BUILTIN, ISSUE_SYNC_ROUTE_I18N_PREFIX as R } from "./constants";
import { useIssueSyncStore } from "./issueSyncStore";
import type { SyncRoutePickerProps } from "./SyncRoutePicker";
import { routeOptions, soleDisconnected } from "./syncRouteLogic";
import { useRouteLabel } from "./useRouteLabel";
import { useSyncRouteConnect } from "./useSyncRouteConnect";

/** 与 `IssueProperties` 的行对齐：同样的行高、标签宽度。 */
const ROW_CLASS = "flex min-h-7 items-center gap-3";
const LABEL_CLASS = "w-20 shrink-0 text-caption text-fg-muted";
/** 右栏用的小号下拉：字号、行高跟属性行一致（通用的 `FIELD_SELECT_CLASS` 是正文字号，放这里偏大）。 */
const SELECT_CLASS = [
  "min-w-0 flex-1 rounded-md border border-line bg-surface-elevated",
  "px-2 py-1 text-caption text-fg",
  "outline-none transition-colors focus:border-brand-400",
  "disabled:cursor-not-allowed disabled:opacity-50",
].join(" ");
const LINK_CLASS = "rounded px-1 text-caption text-info hover:underline";

const CONNECT_TEST_ID = "sync-route-select-connect";

export function SyncRouteSelect({
  value,
  onChange,
  disabled = false,
  testId = "sync-route-select",
  repoHint,
}: SyncRoutePickerProps) {
  const { t } = useTranslation(ISSUE_I18N_NS);
  const id = useId();
  const platforms = useIssueSyncStore((s) => s.platforms);
  const loaded = useIssueSyncStore((s) => s.loaded);
  const options = routeOptions(platforms);
  const label = useRouteLabel();
  const connect = useSyncRouteConnect(onChange, repoHint);

  useEffect(() => {
    if (!loaded) void useIssueSyncStore.getState().refresh();
  }, [loaded]);

  // 当前值对应的平台后来断开了：下拉里没有这一项，补一个不能选的，免得显示成别的。
  const known =
    value === ISSUE_SYNC_ROUTE_BUILTIN ||
    options.some((option) => option.enabled && option.value === value);

  return (
    <div className="space-y-1">
      <div className={ROW_CLASS}>
        <label htmlFor={id} className={LABEL_CLASS}>
          {t(`${R}.label`)}
        </label>
        <select
          id={id}
          className={SELECT_CLASS}
          value={value}
          disabled={disabled}
          data-testid={testId}
          onChange={(event) => onChange(event.target.value, options)}
        >
          <option value={ISSUE_SYNC_ROUTE_BUILTIN}>{t(`${R}.builtin`)}</option>
          {options.map((option) => (
            <option key={option.platform} value={option.value} disabled={!option.enabled}>
              {option.enabled ? label(option) : t(`${R}.notConnected`, { platform: label(option) })}
            </option>
          ))}
          {!known && (
            <option value={value} disabled>
              {value}
            </option>
          )}
        </select>
      </div>
      {options.some((option) => !option.enabled) && (
        <div className="flex justify-end">
          <button
            type="button"
            className={LINK_CLASS}
            onClick={() => connect(soleDisconnected(options))}
            data-testid={CONNECT_TEST_ID}
          >
            {t(`${R}.connect`)}
          </button>
        </div>
      )}
    </div>
  );
}
