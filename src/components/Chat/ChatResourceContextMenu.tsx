import { useEffect, useState } from "react";
import { Copy, TextCursorInput } from "../../shared/ui/icons";
import { useTranslation } from "react-i18next";
import { openChatFile } from "../../features/chat-peek/openFromChat";
import { OpenMenuItems } from "./chatCards/OpenMenuItems";
import { useFileOpenEntries, useLinkOpenEntries } from "./chatCards/openMenuEntries";
import { cachedPathKind, loadPathKind, type PathKind } from "./pathKind";
import {
  CONTEXT_MENU_DIVIDER_CLASS,
  CONTEXT_MENU_MIN_WIDTH_CLASS,
  CONTEXT_MENU_OVERLAY_Z_CLASS,
  ContextMenuShell,
  contextMenuItemClass,
} from "../../shared/ui/overlay";
import { insertIntoComposer } from "../../features/chat/composerInsert";
import { useComposerTargets } from "../../features/chat/composerTargets";
import type { CapturedExcerpt } from "../../features/side-ask/captureExcerpt";
import { askInSidePane, useCanSplitAside } from "../../features/side-ask/sideAsk";
import { UserQuestionIcon } from "../../features/side-ask/userQuestionIcon";
import { MediaMenuItems } from "../../features/media/menu/MediaMenuItems";
import type { ChatResourceTarget } from "./chatResourceTarget";
import { copyText } from "./messageText";

/** 右键时消息区里选中的文字，以及它所在对话（用于「复制到对话框」）。 */
export interface ChatSelectionTarget {
  text: string;
  threadId: string | null;
  /** 打开菜单时记下的片段引用；点菜单项时选区可能已经没了。 */
  excerpt?: CapturedExcerpt | null;
}

export interface ChatResourceMenuState {
  x: number;
  y: number;
  target: ChatResourceTarget | null;
  selection?: ChatSelectionTarget | null;
}

export function ChatResourceContextMenu({
  menu,
  close,
}: {
  menu: ChatResourceMenuState | null;
  close: () => void;
}) {
  const { t } = useTranslation(["chat", "workspace"]);
  const canSplitAside = useCanSplitAside();
  const targets = useComposerTargets();

  if (!menu) return null;
  const run = (action: () => Promise<unknown> | unknown) => () => {
    close();
    void action();
  };
  const { target, selection } = menu;

  return (
    <ContextMenuShell
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
      pointerAnchor={{ x: menu.x, y: menu.y }}
      boundaryPadding={8}
      className={`${CONTEXT_MENU_OVERLAY_Z_CLASS} ${CONTEXT_MENU_MIN_WIDTH_CLASS}`}
      floatingProps={{ "data-testid": "chat-resource-context-menu" }}
    >
      {selection && (
        <>
          <button
            type="button"
            role="menuitem"
            className={contextMenuItemClass()}
            onClick={run(() => copyText(selection.text))}
          >
            <Copy size={14} />
            {t("chat:selection.copy")}
          </button>
          {selection.threadId && targets.length <= 1 && (
            <button
              type="button"
              role="menuitem"
              className={contextMenuItemClass()}
              onClick={run(() =>
                insertIntoComposer(targets[0]?.threadId ?? selection.threadId!, selection.text),
              )}
            >
              <TextCursorInput size={14} />
              {t("chat:selection.copyToComposer")}
            </button>
          )}
          {/* 多个对话分屏时逐个列出，让用户选写进哪一个。 */}
          {selection.threadId &&
            targets.length > 1 &&
            targets.map((target) => (
              <button
                key={target.threadId}
                type="button"
                role="menuitem"
                className={contextMenuItemClass()}
                onClick={run(() => insertIntoComposer(target.threadId, selection.text))}
              >
                <TextCursorInput size={14} />
                <span className="min-w-0 truncate">
                  {t("chat:composerTarget.menuItem", {
                    pane: target.pane,
                    title: target.title || t("chat:tabs.defaultTitle"),
                  })}
                </span>
                {target.threadId === selection.threadId && (
                  <span className="shrink-0 text-micro text-fg-subtle">
                    {t("chat:composerTarget.source")}
                  </span>
                )}
              </button>
            ))}
          {selection.excerpt && (
            <button
              type="button"
              role="menuitem"
              className={contextMenuItemClass()}
              title={canSplitAside ? undefined : t("chat:composerTarget.askAsideTab")}
              onClick={run(() =>
                askInSidePane(selection.excerpt!, { threadId: selection.threadId }),
              )}
            >
              <UserQuestionIcon size={14} />
              {t("chat:selection.askAside")}
            </button>
          )}
          {target && <div className={CONTEXT_MENU_DIVIDER_CLASS} />}
        </>
      )}
      {target && <ResourceItems target={target} close={close} />}
    </ContextMenuShell>
  );
}

const RESOURCE_ICON_SIZE = 14;

/** 与 ↗ 菜单同一份打开方式，只换成右键面板外观。 */
function ResourceItems({ target, close }: { target: ChatResourceTarget; close: () => void }) {
  switch (target.kind) {
    case "media":
      return (
        <MediaMenuItems item={target.media.item} threadId={target.media.threadId} close={close} />
      );
    case "url":
      return <UrlItems href={target.value} close={close} />;
    default:
      return <PathItems path={target.value} close={close} />;
  }
}

function UrlItems({ href, close }: { href: string; close: () => void }) {
  return (
    <OpenMenuItems
      groups={useLinkOpenEntries(href)}
      close={close}
      itemClassName={contextMenuItemClass()}
      dividerClassName={CONTEXT_MENU_DIVIDER_CLASS}
      iconSize={RESOURCE_ICON_SIZE}
      menuItemRole
    />
  );
}

function PathItems({ path, close }: { path: string; close: () => void }) {
  const [kind, setKind] = useState<PathKind | undefined>(() => cachedPathKind(path));
  const isDirectory = kind === "dir";
  const { groups, load } = useFileOpenEntries({
    path,
    isDirectory,
    onOpenBuiltin: () => openChatFile(path, { direct: true }),
  });
  useEffect(() => {
    let active = true;
    void loadPathKind(path).then((next) => {
      if (active) setKind(next);
    });
    return () => {
      active = false;
    };
  }, [path]);
  // 文件 / 文件夹判定会改变外部程序的候选，判定出来后再探测一次。
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(load, [path, isDirectory]);
  return (
    <OpenMenuItems
      groups={groups}
      close={close}
      itemClassName={contextMenuItemClass()}
      dividerClassName={CONTEXT_MENU_DIVIDER_CLASS}
      iconSize={RESOURCE_ICON_SIZE}
      menuItemRole
    />
  );
}
