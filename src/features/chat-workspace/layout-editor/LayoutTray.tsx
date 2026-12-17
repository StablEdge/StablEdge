import type { PointerEvent } from "react";
import { useTranslation } from "react-i18next";
import type { ChatPaneHiddenFlags } from "../chatPaneVisibility";
import { CHAT_PANE_ORDER } from "../constants";
import { useChatPaneLabels } from "../useChatPaneLabels";
import {
  LAYOUT_KIND_DOT_CLASS,
  LAYOUT_TRAY_CHIP_CLASS,
  LAYOUT_TRAY_CLASS,
  LAYOUT_TRAY_LIFT_CLASS,
} from "./constants";
import type { DraftPaneKind } from "./layoutDraftOps";
import { LAYOUT_TRAY_ATTR, type LayoutDragState } from "./useLayoutDrag";

function isDraftPaneKind(kind: string, hidden: ChatPaneHiddenFlags): kind is DraftPaneKind {
  return kind in hidden;
}

/**
 * 编辑页底部托盘「未显示：」：列出被隐藏的板块。
 *
 * 磁贴拖进来就是隐藏（整条稍稍提亮并提示松手结果）；从这里拖回画布按落点显示，
 * 只点一下则回到它原来的位置。
 */
export function LayoutTray({
  hidden,
  drag,
  dragLabel,
  onChipPointerDown,
  onRestore,
}: {
  hidden: ChatPaneHiddenFlags;
  drag: LayoutDragState | null;
  dragLabel: string | null;
  onChipPointerDown: (event: PointerEvent<HTMLElement>, kind: DraftPaneKind, label: string) => void;
  onRestore: (kind: DraftPaneKind) => void;
}) {
  const { t } = useTranslation("workspace");
  const paneLabels = useChatPaneLabels();
  const hiddenKinds = CHAT_PANE_ORDER.filter(
    (kind): kind is DraftPaneKind => isDraftPaneKind(kind, hidden) && hidden[kind],
  );
  const over = drag?.target?.type === "tray";

  return (
    <div
      {...{ [LAYOUT_TRAY_ATTR]: "" }}
      className={`${LAYOUT_TRAY_CLASS} ${over ? LAYOUT_TRAY_LIFT_CLASS : ""}`}
    >
      <span className="shrink-0 text-caption text-fg-muted">{t("layoutEditor.trayLabel")}</span>
      {over && dragLabel ? (
        <span className="truncate text-caption text-fg">
          {t("layoutEditor.trayDropHint", { label: dragLabel })}
        </span>
      ) : hiddenKinds.length === 0 ? (
        <span className="truncate text-caption text-fg-subtle">{t("layoutEditor.trayEmpty")}</span>
      ) : (
        hiddenKinds.map((kind) => {
          const label = paneLabels[kind];
          const dragging = drag?.source.type === "tray" && drag.source.kind === kind;
          return (
            <button
              key={kind}
              type="button"
              title={t("layoutEditor.trayChipHint")}
              onPointerDown={(event) => onChipPointerDown(event, kind, label)}
              onClick={() => onRestore(kind)}
              className={`${LAYOUT_TRAY_CHIP_CLASS} ${dragging ? "opacity-40" : ""}`}
            >
              <span aria-hidden="true" className={LAYOUT_KIND_DOT_CLASS} />
              {label}
            </button>
          );
        })
      )}
    </div>
  );
}
