/**
 * 联调组抽屉头行尾的「小眼睛」：闭眼（默认）收起成员项目，睁眼显示。
 * 点击与按键都不冒泡到抽屉头，不会顺带展开 / 收起抽屉；闭眼时不显示成员数。
 */
import { useTranslation } from "react-i18next";
import { Eye, EyeOff } from "../../../shared/ui/icons";
import {
  SIDEBAR_DRAWER_ACTION_BUTTON_CLASS,
  SIDEBAR_DRAWER_ACTION_ICON_SIZE,
} from "../../../components/Layout/workspaceSidebar/constants";

interface CompositeMembersToggleProps {
  shown: boolean;
  onToggle: () => void;
}

export function CompositeMembersToggle({ shown, onToggle }: CompositeMembersToggleProps) {
  const { t } = useTranslation("workspace");
  const label = shown ? t("sidebar.compositeHideMembers") : t("sidebar.compositeShowMembers");
  const Icon = shown ? Eye : EyeOff;
  return (
    <button
      type="button"
      data-testid="workspace-drawer-composite-members"
      aria-pressed={shown}
      title={label}
      aria-label={label}
      onClick={(e) => {
        e.stopPropagation();
        onToggle();
      }}
      onKeyDown={(e) => e.stopPropagation()}
      className={SIDEBAR_DRAWER_ACTION_BUTTON_CLASS}
    >
      <Icon size={SIDEBAR_DRAWER_ACTION_ICON_SIZE} />
    </button>
  );
}
