import { useState } from "react";
import { useTranslation } from "react-i18next";
import { BookOpen, ChevronDown, Compass, Info, MousePointerClick } from "../../shared/ui/icons";
import { DropdownShell } from "../../shared/ui/overlay/DropdownShell";
import {
  CHAT_DROPDOWN_OPTION,
  CHAT_DROPDOWN_OPTION_HOVER,
  CHAT_DROPDOWN_PANEL,
} from "../Chat/dropdownStyles";
import { HELP_TESTID } from "./constants";

interface HelpTitlebarMenuProps {
  menuHighlighted: boolean;
  onOpenHelpPage: () => void;
  onStartUsageGuide: () => void;
  /** 当前页的页面导览；当前页没有导览时不传，菜单项置灰。 */
  onStartPageTour?: () => void;
  onOpenAbout: () => void;
}

function MenuDivider() {
  return <div className="my-1 border-t border-line" role="separator" />;
}

/** 标题栏「帮助」下拉：整体导览 / 本页导览 / 使用说明 / 关于。 */
export function HelpTitlebarMenu({
  menuHighlighted,
  onOpenHelpPage,
  onStartUsageGuide,
  onStartPageTour,
  onOpenAbout,
}: HelpTitlebarMenuProps) {
  const { t } = useTranslation("help");
  const [open, setOpen] = useState(false);

  const close = () => setOpen(false);

  return (
    <div data-window-control="true">
      <DropdownShell
        open={open}
        onOpenChange={setOpen}
        role="menu"
        offset={4}
        className={`z-[220] min-w-[11rem] py-1 ${CHAT_DROPDOWN_PANEL}`}
        trigger={({ ref, getReferenceProps }) => (
          <button
            {...getReferenceProps()}
            ref={ref}
            type="button"
            data-testid={HELP_TESTID.MENU}
            aria-haspopup="menu"
            aria-expanded={open}
            className={`inline-flex h-7 items-center gap-0.5 rounded-md px-2 text-body font-medium transition-colors ${
              menuHighlighted || open
                ? "bg-surface-active text-sidebar-active"
                : "text-fg-muted hover:text-fg-secondary hover:bg-surface-hover"
            }`}
          >
            {t("menu.title")}
            <ChevronDown
              size={14}
              className={`shrink-0 transition-transform ${open ? "rotate-180" : ""}`}
            />
          </button>
        )}
      >
        <button
          type="button"
          role="menuitem"
          data-testid={HELP_TESTID.USAGE_GUIDE}
          onClick={() => {
            close();
            onStartUsageGuide();
          }}
          className={`${CHAT_DROPDOWN_OPTION} ${CHAT_DROPDOWN_OPTION_HOVER}`}
        >
          <Compass size={15} className="shrink-0 text-brand-500" />
          {t("menu.usageGuide")}
        </button>
        <button
          type="button"
          role="menuitem"
          data-testid={HELP_TESTID.PAGE_TOUR}
          disabled={!onStartPageTour}
          onClick={() => {
            close();
            onStartPageTour?.();
          }}
          className={`${CHAT_DROPDOWN_OPTION} ${CHAT_DROPDOWN_OPTION_HOVER} disabled:cursor-not-allowed disabled:opacity-40`}
        >
          <MousePointerClick size={15} className="shrink-0 text-fg-muted" />
          {t("menu.pageTour")}
        </button>
        <button
          type="button"
          role="menuitem"
          data-testid={HELP_TESTID.USER_MANUAL}
          onClick={() => {
            close();
            onOpenHelpPage();
          }}
          className={`${CHAT_DROPDOWN_OPTION} ${CHAT_DROPDOWN_OPTION_HOVER}`}
        >
          <BookOpen size={15} className="shrink-0 text-fg-muted" />
          {t("menu.userManual")}
        </button>

        <MenuDivider />

        <button
          type="button"
          role="menuitem"
          data-testid={HELP_TESTID.ABOUT}
          onClick={() => {
            close();
            onOpenAbout();
          }}
          className={`${CHAT_DROPDOWN_OPTION} ${CHAT_DROPDOWN_OPTION_HOVER}`}
        >
          <Info size={15} className="shrink-0 text-fg-muted" />
          {t("menu.about")}
        </button>
      </DropdownShell>
    </div>
  );
}
