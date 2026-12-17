import { useState } from "react";
import { Bot, Check, FileText, Globe, Pin, type LucideIcon } from "../../shared/ui/icons";
import { useTranslation } from "react-i18next";
import { useEditorStore } from "../../stores/editorStore";
import { BINDABLE_TAB_KINDS } from "../../stores/editorTabs";
import { EDITOR_TAB_BAR_ICON_BUTTON_CLASS } from "../../shared/ui/workspacePaneStyles";
import {
  CHAT_DROPDOWN_OPTION,
  CHAT_DROPDOWN_OPTION_HOVER,
  CHAT_DROPDOWN_PANEL,
} from "../Chat/dropdownStyles";
import { DropdownShell } from "../../shared/ui/overlay";

type BindableKind = (typeof BINDABLE_TAB_KINDS)[number];

const KIND_ICON: Record<BindableKind, LucideIcon> = {
  file: FileText,
  browser: Globe,
  sub_agent: Bot,
};

/**
 * 「把某类标签固定到本分屏」的下拉入口。
 *
 * 勾选某个种类后，该种类**新打开**的标签一律落到本分屏（例如固定终端后，之后所有
 * 终端都在这里开）；已打开的同类标签会一次性收拢过来。之后用户仍可把单个标签拖到
 * 别的分屏，只有下一个新标签才会再落回来。
 *
 * 种类同一时刻只能固定到一个分屏，所以在别处已固定的项这里显示为可「抢过来」。
 */
export function EditorPaneKindPinMenu({ paneId }: { paneId: string }) {
  const { t } = useTranslation("editor");
  const tabKindPane = useEditorStore((s) => s.tabKindPane);
  const setTabKindPane = useEditorStore((s) => s.setTabKindPane);
  const [open, setOpen] = useState(false);

  const pinnedHere = BINDABLE_TAB_KINDS.filter((kind) => tabKindPane[kind] === paneId);

  return (
    <div className="relative">
      <DropdownShell
        open={open}
        onOpenChange={setOpen}
        placement="bottom-end"
        role="menu"
        offset={4}
        className={`min-w-[208px] overflow-y-auto ${CHAT_DROPDOWN_PANEL}`}
        trigger={({ ref, getReferenceProps }) => (
          <button
            {...getReferenceProps()}
            ref={ref}
            type="button"
            className={`${EDITOR_TAB_BAR_ICON_BUTTON_CLASS} ${
              pinnedHere.length > 0 ? "text-brand-600" : ""
            }`}
            title={t("split.pinKinds")}
            aria-label={t("split.pinKinds")}
            aria-haspopup="menu"
            aria-expanded={open}
          >
            <Pin size={15} />
          </button>
        )}
      >
        <p className="px-3 py-1.5 text-caption leading-snug text-fg-muted">{t("split.pinHint")}</p>
        {BINDABLE_TAB_KINDS.map((kind) => {
          const Icon = KIND_ICON[kind];
          const owner = tabKindPane[kind];
          const here = owner === paneId;
          return (
            <button
              key={kind}
              type="button"
              role="menuitemcheckbox"
              aria-checked={here}
              onClick={() => setTabKindPane(kind, here ? null : paneId)}
              className={`${CHAT_DROPDOWN_OPTION} ${CHAT_DROPDOWN_OPTION_HOVER}`}
            >
              <Icon size={14} className="shrink-0" />
              <span className="min-w-0 flex-1 truncate text-left">{t(`tabKind.${kind}`)}</span>
              {here ? (
                <Check size={14} className="shrink-0 text-brand-600" />
              ) : owner ? (
                <span className="shrink-0 text-caption text-fg-muted">
                  {t("split.pinnedElsewhere")}
                </span>
              ) : null}
            </button>
          );
        })}
      </DropdownShell>
    </div>
  );
}
