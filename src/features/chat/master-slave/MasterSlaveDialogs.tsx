import { useEffect, useRef, type KeyboardEvent } from "react";
import { useTranslation } from "react-i18next";
import { useChatStore } from "../../../stores/chatStore";
import { resolveThreadDisplayTitle } from "../../../stores/chatActions/threadTitle";
import {
  CONTEXT_MENU_OVERLAY_Z_CLASS,
  CONTEXT_MENU_TAB_WIDTH_CLASS,
  ContextMenuShell,
  contextMenuItemClass,
} from "../../../shared/ui/overlay";
import { ConfirmModal } from "../../../components/Layout/projectFiles/ConfirmModal";
import { canLink, slaveIdsOf } from "./threadLinkModel";
import { useThreadLinkStore } from "./threadLinkStore";
import { useMasterSlaveDialogStore } from "./masterSlaveDialogStore";
import { useCapsuleStore } from "./capsuleStore";
import { ThreadLinkNoticeToast } from "./ThreadLinkNoticeToast";
import { MENU_NAV_KEYS as NAV_KEYS, moveMenuFocus as moveFocus } from "./menuFocus";

/** 「设为…的从对话」列表最多列这么多个候选（按最近活动）。 */
export const LINK_PICKER_MAX_ITEMS = 20;

/** 选择主对话的二级列表：方向键 / Home / End 移动，Enter 选中，Esc 关闭。 */
function LinkPicker() {
  const { t } = useTranslation("chat");
  const request = useMasterSlaveDialogStore((s) => s.linkPicker);
  const close = useMasterSlaveDialogStore((s) => s.close);
  const groups = useThreadLinkStore((s) => s.groups);
  const threads = useChatStore((s) => s.threads);
  const listRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (request) requestAnimationFrame(() => moveFocus(listRef.current, NAV_KEYS.HOME));
  }, [request]);
  if (!request) return null;
  const candidates = [...threads]
    .filter((thread) => canLink(groups, request.threadId, thread.id).ok)
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .slice(0, LINK_PICKER_MAX_ITEMS);
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (moveFocus(listRef.current, e.key)) e.preventDefault();
  };
  return (
    <ContextMenuShell
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
      pointerAnchor={{ x: request.x, y: request.y }}
      className={`${CONTEXT_MENU_OVERLAY_Z_CLASS} ${CONTEXT_MENU_TAB_WIDTH_CLASS}`}
      floatingProps={{ "data-testid": "link-picker" }}
    >
      <div ref={listRef} onKeyDown={onKeyDown} aria-label={t("masterSlave.menu.linkToTitle")}>
        <div className="px-3 py-1.5 text-caption text-fg-subtle">
          {t("masterSlave.menu.linkToTitle")}
        </div>
        {candidates.length === 0 ? (
          <div className="px-3 py-2 text-caption text-fg-muted">
            {t("masterSlave.menu.linkToEmpty")}
          </div>
        ) : (
          candidates.map((thread) => (
            <button
              key={thread.id}
              type="button"
              role="menuitem"
              className={contextMenuItemClass()}
              onClick={() => {
                close();
                void useThreadLinkStore.getState().link(request.threadId, thread.id);
              }}
            >
              <span className="min-w-0 flex-1 truncate">
                {resolveThreadDisplayTitle(thread.title) || t("masterSlave.untitled")}
              </span>
            </button>
          ))
        )}
      </div>
    </ContextMenuShell>
  );
}

function UnlinkAllConfirm() {
  const { t } = useTranslation("chat");
  const masterId = useMasterSlaveDialogStore((s) => s.confirmUnlinkAll);
  const close = useMasterSlaveDialogStore((s) => s.close);
  const groups = useThreadLinkStore((s) => s.groups);
  const master = useChatStore((s) =>
    masterId ? s.threads.find((thread) => thread.id === masterId) : undefined,
  );
  if (!masterId) return null;
  const title = resolveThreadDisplayTitle(master?.title ?? "") || t("masterSlave.untitled");
  return (
    <ConfirmModal
      title={t("masterSlave.confirm.unlinkAllTitle")}
      message={t("masterSlave.confirm.unlinkAllMessage", {
        master: title,
        count: slaveIdsOf(groups, masterId).length,
      })}
      confirmLabel={t("masterSlave.confirm.unlinkAllConfirm")}
      onCancel={close}
      onConfirm={() => {
        close();
        void useThreadLinkStore
          .getState()
          .unlinkAll(masterId)
          .then((ok) => {
            if (ok) useCapsuleStore.getState().forget(masterId);
          });
      }}
    />
  );
}

/** 主从右键菜单的二级界面挂载点：每个标签栏挂一份，只有发起的那一栏渲染。 */
export function MasterSlaveDialogs({ ownerId }: { ownerId: string }) {
  const owner = useMasterSlaveDialogStore((s) => s.ownerId);
  return (
    <>
      <ThreadLinkNoticeToast ownerId={ownerId} />
      {owner === ownerId && (
        <>
          <LinkPicker />
          <UnlinkAllConfirm />
        </>
      )}
    </>
  );
}
