/**
 * 任务详情里的「同步到」（Q307）：显示并修改这条任务同步到哪，收成一行下拉（`SyncRouteSelect`）。改掉一个已有远端对象的平台时，
 * 先提示「远端 #N 会保留，不再更新」再确认——宿主不关、不删、不评论远端，映射保留，选回来时复用。
 * 只读任务（云端镜像、钩子来源等）只显示不改。
 */
import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import type { IssueDetail } from "../../../generated/commands";
import { EVENT } from "../../../platform/events";
import { listenHostEvent } from "../../../platform/listen";
import { InlineAlert } from "../../../shared/ui/InlineAlert";
import { SETTINGS_INLINE_ACTION_BUTTON_CLASS } from "../../settings/ui/settingsStyles";
import { ISSUE_I18N_NS } from "../constants";
import { todoInfoOf } from "../todoInfo";
import { ISSUE_SYNC_ROUTE_I18N_PREFIX as R } from "./constants";
import { syncErrorKey } from "./issueSyncLogic";
import { useIssueSyncStore } from "./issueSyncStore";
import {
  keptMirrors,
  routesOfValue,
  routeStateOf,
  valueOfRoutes,
  type IssueSyncRouteMirror,
  type SyncRouteOption,
} from "./syncRouteLogic";
import { SyncRouteSelect } from "./SyncRouteSelect";

export interface SyncRouteDetailRowProps {
  detail: IssueDetail;
}

interface Pending {
  value: string;
  options: SyncRouteOption[];
  kept: IssueSyncRouteMirror[];
}

export function SyncRouteDetailRow({ detail }: SyncRouteDetailRowProps) {
  const { t } = useTranslation(ISSUE_I18N_NS);
  const issueId = detail.issue.id;
  const readOnly = todoInfoOf(detail)?.readOnly === true;
  const [current, setCurrent] = useState<string | null>(null);
  const [mirrors, setMirrors] = useState<IssueSyncRouteMirror[]>([]);
  const [pending, setPending] = useState<Pending | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);

  const apply = (raw: unknown) => {
    const state = routeStateOf(raw);
    setCurrent(valueOfRoutes(state.routes));
    setMirrors(state.mirrors);
  };

  const load = useCallback(async () => {
    try {
      apply(await useIssueSyncStore.getState().routeGet(issueId));
    } catch (e) {
      setError(e);
    }
  }, [issueId]);

  useEffect(() => {
    void load();
    const off = listenHostEvent(EVENT.HOST.ISSUE_SYNC_CHANGED, () => void load());
    return () => {
      void off.then((unlisten) => unlisten());
    };
  }, [load]);

  const save = async (value: string, options: SyncRouteOption[]) => {
    setBusy(true);
    setError(null);
    try {
      apply(await useIssueSyncStore.getState().routeSet(issueId, routesOfValue(value, options)));
      setPending(null);
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };

  const change = (value: string, options: SyncRouteOption[]) => {
    if (current === null) return;
    // 选回原来那一项：撤掉待确认的修改。
    if (value === current) {
      setPending(null);
      return;
    }
    const kept = keptMirrors(mirrors, current, value);
    if (kept.length > 0) setPending({ value, options, kept });
    else void save(value, options);
  };

  if (current === null) return null;
  return (
    <section className="space-y-1" data-testid="issue-sync-route">
      <SyncRouteSelect
        value={pending?.value ?? current}
        onChange={change}
        disabled={busy || readOnly}
        testId="issue-sync-route-picker"
      />
      {pending && (
        <InlineAlert tone="warning">
          <span className="flex flex-wrap items-center gap-2" data-testid="issue-sync-route-kept">
            {pending.kept.map((mirror) => (
              <span key={`${mirror.platform}:${mirror.target}`}>
                {t(`${R}.keptRemote`, { id: mirror.externalId })}
              </span>
            ))}
            <button
              type="button"
              className={SETTINGS_INLINE_ACTION_BUTTON_CLASS}
              disabled={busy}
              onClick={() => void save(pending.value, pending.options)}
            >
              {t(`${R}.confirm`)}
            </button>
            <button
              type="button"
              className={SETTINGS_INLINE_ACTION_BUTTON_CLASS}
              disabled={busy}
              onClick={() => setPending(null)}
            >
              {t(`${R}.cancel`)}
            </button>
          </span>
        </InlineAlert>
      )}
      {error !== null && (
        <InlineAlert tone="danger" role="alert">
          {t(syncErrorKey(error))}
        </InlineAlert>
      )}
    </section>
  );
}
