/** 联调组抽屉展开且小眼睛睁开时的成员项目清单（自 WorkspaceDrawer 拆出）。 */
import { Plug } from "../../../shared/ui/icons";
import type { CompositeMemberInfo } from "../../../generated/commands";
import {
  SIDEBAR_ROW_TITLE_INSET_CLASS,
  WORKSPACE_KIND_SSH,
} from "../../../components/Layout/workspaceSidebar/constants";

const MEMBER_SSH_ICON_SIZE = 10;

export function CompositeMemberList({ members }: { members: readonly CompositeMemberInfo[] }) {
  return (
    <div className={`space-y-0.5 py-1 pr-2 ${SIDEBAR_ROW_TITLE_INSET_CLASS}`}>
      {members.map((member) => (
        <div
          key={member.workspace_uuid}
          className="flex items-center gap-1.5 text-micro text-fg-history-inactive"
          title={
            member.role_description ? `${member.path}\n${member.role_description}` : member.path
          }
        >
          {member.kind === WORKSPACE_KIND_SSH && (
            <Plug size={MEMBER_SSH_ICON_SIZE} className="shrink-0 text-info" />
          )}
          <span className="truncate">{member.name}</span>
          {member.role_description && (
            <span className="min-w-0 truncate opacity-60">· {member.role_description}</span>
          )}
        </div>
      ))}
    </div>
  );
}
