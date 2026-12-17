import { useState, type MouseEvent } from "react";
import { useTranslation } from "react-i18next";
import { Trash2 } from "../../shared/ui/icons";
import { ContextMenuShell, contextMenuItemClass } from "../../shared/ui/overlay";
import { MEMBER_STATE, TEAM_ICON_SIZE } from "./constants";
import { AvatarStack } from "./RoleAvatar";
import type { TeamConversation, TeamRole } from "./types";

interface MenuState {
  id: string;
  x: number;
  y: number;
}

/** 办公室列表，按团队分组；给了 `onDelete` 时右键可删（示例对话不给）。 */
export function OfficeList({
  conversations,
  teams,
  roleById,
  activeId,
  onSelect,
  onDelete,
  busyIds,
}: {
  conversations: TeamConversation[];
  teams: { id: string; name: string; leadRoleId: string }[];
  roleById: Map<string, TeamRole>;
  activeId: string;
  onSelect: (conversationId: string) => void;
  onDelete?: (conversationId: string) => void;
  /** 这一轮还在跑的办公室，不能删。 */
  busyIds: ReadonlySet<string>;
}) {
  const { t } = useTranslation("pages");
  const [menu, setMenu] = useState<MenuState | null>(null);
  const openMenu = (event: MouseEvent<HTMLElement>, id: string) => {
    if (!onDelete) return;
    event.preventDefault();
    const rect = event.currentTarget.getBoundingClientRect();
    const fromKeyboard = event.clientX === 0 && event.clientY === 0;
    setMenu({
      id,
      x: fromKeyboard ? rect.left + 8 : event.clientX,
      y: fromKeyboard ? rect.bottom : event.clientY,
    });
  };
  const busy = menu ? busyIds.has(menu.id) : false;

  return (
    <div className="flex-1 space-y-4 overflow-y-auto px-2 pb-3">
      {menu && onDelete && (
        <ContextMenuShell
          open
          onOpenChange={(open) => {
            if (!open) setMenu(null);
          }}
          pointerAnchor={{ x: menu.x, y: menu.y }}
          className="z-50"
        >
          <button
            type="button"
            role="menuitem"
            disabled={busy}
            onClick={() => {
              setMenu(null);
              onDelete(menu.id);
            }}
            className={contextMenuItemClass({ danger: true })}
          >
            <Trash2 size={TEAM_ICON_SIZE} />
            {t(busy ? "agentTeam.conv.deleteBusy" : "agentTeam.conv.delete")}
          </button>
        </ContextMenuShell>
      )}
      {teams.map((team) => {
        const items = conversations.filter((item) => item.teamId === team.id);
        if (items.length === 0) return null;
        return (
          <div key={team.id}>
            <p className="px-3 pb-1 text-micro font-medium text-fg-subtle">{team.name}</p>
            {items.map((item) => {
              const working = item.members.filter((m) => m.state === MEMBER_STATE.WORKING);
              const people = item.members
                .filter((member) => member.state !== MEMBER_STATE.DISMISSED)
                .flatMap((member) => {
                  const role = roleById.get(member.roleId);
                  return role ? [{ roleId: role.id, name: role.name }] : [];
                });
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => onSelect(item.id)}
                  onContextMenu={(event) => openMenu(event, item.id)}
                  className={`w-full rounded-xl px-3 py-2.5 text-left transition-colors ${
                    item.id === activeId ? "bg-surface-active" : "hover:bg-surface-hover"
                  }`}
                >
                  <p className="flex items-center gap-2">
                    <span className="min-w-0 flex-1 truncate text-body text-fg">{item.title}</span>
                    <span className="shrink-0 text-micro text-fg-subtle">{item.updatedAt}</span>
                  </p>
                  <div className="mt-1.5 flex items-center justify-between">
                    <AvatarStack people={people} max={4} size="xs" />
                    {working.length > 0 && (
                      <span className="flex items-center gap-1 text-micro text-success">
                        <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-success" />
                        {t("agentTeam.office.busy", { count: working.length })}
                      </span>
                    )}
                  </div>
                </button>
              );
            })}
          </div>
        );
      })}
    </div>
  );
}
