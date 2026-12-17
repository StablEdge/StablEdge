import { useEffect, useMemo } from "react";
import { useTranslation } from "react-i18next";
import { InlineAlert } from "../../../shared/ui/InlineAlert";
import { ISSUE_I18N_NS } from "../constants";
import { AllowlistAddPopover } from "./AllowlistAddPopover";
import { normalizeUserUuid, remainingAllowlistSlots } from "./allowlistLogic";
import { AllowlistPersonChip } from "./AllowlistPersonChip";
import { useDispatchAllowlistStore } from "./allowlistStore";
import { allowlistFailureText, allowlistFullText } from "./allowlistText";
import {
  ALLOWLIST_KEY,
  ALLOWLIST_LINK_CLASS,
  ALLOWLIST_NOTE_CLASS,
  ALLOWLIST_PEOPLE_CLASS,
  ALLOWLIST_TEST_ID,
} from "./uiConstants";

/**
 * 设置页里的白名单名单：每人显示还剩多久，可移出，已到期的可续期；末尾「添加同事」。
 *
 * 名单在宿主，这里进来时读一次，之后跟着同步域更新重读（订阅挂在 `useIssueHostEvents`）。
 * 加入、续期、移出都要联网，失败的原因显示在名单下方，名单保持原样；同一时间只写一条，
 * 写的过程中按钮都禁用。名额满了不能再加，已到期、已离开企业的也占名额，移出后才空出来。
 */
export function AllowlistPeople({ now }: { now?: number }) {
  const { t } = useTranslation(ISSUE_I18N_NS);
  const view = useDispatchAllowlistStore((state) => state.view);
  const loading = useDispatchAllowlistStore((state) => state.loading);
  const loadError = useDispatchAllowlistStore((state) => state.loadError);
  const pendingUserUuid = useDispatchAllowlistStore((state) => state.pendingUserUuid);
  const actionError = useDispatchAllowlistStore((state) => state.actionError);
  const refresh = useDispatchAllowlistStore((state) => state.refresh);
  const save = useDispatchAllowlistStore((state) => state.save);
  const remove = useDispatchAllowlistStore((state) => state.remove);
  const clearActionError = useDispatchAllowlistStore((state) => state.clearActionError);

  useEffect(() => {
    // 上次离开时留下的失败提示不带到这次。
    clearActionError();
    void refresh();
  }, [clearActionError, refresh]);

  const listed = useMemo(
    () => new Set((view?.entries ?? []).map((entry) => normalizeUserUuid(entry.userUuid))),
    [view],
  );

  if (!view) {
    if (loading || loadError === null) {
      return <p className={ALLOWLIST_NOTE_CLASS}>{t(ALLOWLIST_KEY.loading)}</p>;
    }
    return (
      <InlineAlert
        tone="danger"
        role="alert"
        className="mt-2"
        actions={
          <button type="button" className={ALLOWLIST_LINK_CLASS} onClick={() => void refresh()}>
            {t(ALLOWLIST_KEY.retry)}
          </button>
        }
      >
        {t(ALLOWLIST_KEY.loadFailed)}
      </InlineAlert>
    );
  }

  const busy = pendingUserUuid !== null;
  const full = remainingAllowlistSlots(view) === 0;

  return (
    <div data-testid={ALLOWLIST_TEST_ID.people}>
      <div className={ALLOWLIST_PEOPLE_CLASS}>
        {view.entries.map((entry) => (
          <AllowlistPersonChip
            key={entry.userUuid}
            entry={entry}
            busy={busy}
            now={now}
            onRenew={(expiresAt) => void save(entry.userUuid, expiresAt)}
            onRemove={() => void remove(entry.userUuid)}
          />
        ))}
        <AllowlistAddPopover
          listed={listed}
          disabled={busy || full}
          now={now}
          onAdd={(colleague, expiresAt) => void save(colleague.userUuid, expiresAt)}
        />
      </div>
      {full && <p className={ALLOWLIST_NOTE_CLASS}>{allowlistFullText(view.maxActive, t)}</p>}
      {actionError !== null && (
        <InlineAlert
          tone="danger"
          role="alert"
          className="mt-2"
          data-testid={ALLOWLIST_TEST_ID.error}
        >
          {allowlistFailureText(actionError, view.maxActive, t)}
        </InlineAlert>
      )}
    </div>
  );
}
