import { forwardRef, useEffect, useState, type ReactNode } from "react";
import { ICON_SLOT, SlotIcon } from "../../shared/ui/icons";
import { UserOutlined } from "@ant-design/icons";

export interface AccountMenuTriggerProps {
  sidebarOpen: boolean;
  open: boolean;
  displayName: string;
  avatarUrl: string;
  onToggle: () => void;
  /** 换掉头像位（Me 的用量框放用量图标）；不传时照旧画头像。 */
  leading?: ReactNode;
  /**
   * 换掉名称位（自带 flex-1）；不传时照旧写 displayName。传了以后按钮不再设 aria-label，
   * 读屏取按钮里的文字（跟着 label 走）；displayName 只作 title 和侧栏收起时的名称。
   */
  label?: ReactNode;
}

export const AccountMenuTrigger = forwardRef<HTMLButtonElement, AccountMenuTriggerProps>(
  function AccountMenuTrigger(
    { sidebarOpen, open, displayName, avatarUrl, onToggle, leading, label },
    ref,
  ) {
    const [avatarError, setAvatarError] = useState(false);
    useEffect(() => {
      setAvatarError(false);
    }, [avatarUrl]);

    const avatar = leading ? (
      leading
    ) : avatarUrl && !avatarError ? (
      <img
        src={avatarUrl}
        alt=""
        className="h-7 w-7 shrink-0 rounded-lg object-cover"
        onError={() => setAvatarError(true)}
      />
    ) : (
      <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-avatar-fallback">
        <UserOutlined className="text-caption" />
      </div>
    );

    if (!sidebarOpen) {
      return (
        <button
          ref={ref}
          type="button"
          onClick={onToggle}
          className="mx-auto flex h-10 w-10 items-center justify-center rounded-lg text-sidebar transition-colors hover:bg-surface-hover hover:text-sidebar-hover"
          title={displayName}
          aria-label={displayName}
          aria-expanded={open}
        >
          {avatar}
        </button>
      );
    }

    return (
      <button
        ref={ref}
        type="button"
        onClick={onToggle}
        className="group flex min-w-0 w-full items-center gap-3 rounded-lg px-3 py-2.5 text-body text-sidebar transition-colors hover:bg-surface-hover hover:text-sidebar-hover"
        title={displayName}
        aria-label={label ? undefined : displayName}
        aria-expanded={open}
      >
        {avatar}
        {label ?? (
          <span className="min-w-0 flex-1 truncate text-body font-medium">{displayName}</span>
        )}
        <SlotIcon
          slot={ICON_SLOT.NAV_ACCOUNT_MENU}
          size={14}
          className={`shrink-0 transition-transform ${open ? "" : "rotate-180"}`}
        />
      </button>
    );
  },
);
