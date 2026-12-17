import { Plug } from "../../../shared/ui/icons";
import { useTranslation } from "react-i18next";
import type { WorkspaceInfo } from "../../../generated/commands";
import { FIELD_COMPACT_INPUT_CLASS } from "../../../shared/ui/fieldControlStyles";
import {
  COMPOSITE_MAX_MEMBERS,
  COMPOSITE_MIN_MEMBERS,
  COMPOSITE_ROLE_DESCRIPTION_MAX_CHARS,
  WORKSPACE_KIND_SSH,
} from "./constants";
import type { CompositeMemberDrafts } from "./compositeMemberDrafts";

export interface CompositeMemberPickerProps {
  candidates: WorkspaceInfo[];
  drafts: CompositeMemberDrafts;
  onToggle: (uuid: string) => void;
  onRoleChange: (uuid: string, roleDescription: string) => void;
}

/**
 * 联调组成员勾选清单 + 每人的职责描述。
 *
 * 新建联调组和事后改成员用的是同一份清单：两处若各写一遍，勾选上限、SSH 标记、职责长度
 * 这些细节迟早会漂移，而用户看到的是同一件事。
 */
export function CompositeMemberPicker({
  candidates,
  drafts,
  onToggle,
  onRoleChange,
}: CompositeMemberPickerProps) {
  const { t } = useTranslation("workspace");

  return (
    <div className="space-y-1">
      <span className="text-caption text-fg-subtle">
        {t("sidebar.compositeMembers", {
          min: COMPOSITE_MIN_MEMBERS,
          max: COMPOSITE_MAX_MEMBERS,
        })}
      </span>
      {candidates.length < COMPOSITE_MIN_MEMBERS ? (
        <div className="rounded-md border border-line bg-surface-elevated px-3 py-3 text-caption text-fg-muted">
          {t("sidebar.compositeNotEnoughProjects", { min: COMPOSITE_MIN_MEMBERS })}
        </div>
      ) : (
        <div className="space-y-2">
          {candidates.map((workspace) => {
            const draft = drafts[workspace.uuid];
            const selected = draft?.selected ?? false;
            return (
              <div
                key={workspace.uuid}
                className={`space-y-2 rounded-lg border px-3 py-2 transition-colors ${
                  selected
                    ? "border-brand-500/50 bg-brand-500/5"
                    : "border-line bg-surface-elevated"
                }`}
              >
                <div className="flex items-center gap-2">
                  <input
                    id={`composite-member-${workspace.uuid}`}
                    type="checkbox"
                    checked={selected}
                    onChange={() => onToggle(workspace.uuid)}
                    className="shrink-0 accent-brand-500"
                  />
                  <label
                    htmlFor={`composite-member-${workspace.uuid}`}
                    className="min-w-0 flex-1 cursor-pointer"
                  >
                    <span className="block truncate text-body text-fg">{workspace.name}</span>
                    {workspace.kind === WORKSPACE_KIND_SSH && (
                      <span className="inline-flex items-center gap-1 text-micro text-info">
                        <Plug size={10} /> SSH
                      </span>
                    )}
                    <span
                      className="block truncate text-micro text-fg-muted"
                      title={workspace.path}
                    >
                      {workspace.path}
                    </span>
                  </label>
                </div>
                {selected && (
                  <input
                    value={draft?.roleDescription ?? ""}
                    onChange={(event) => onRoleChange(workspace.uuid, event.target.value)}
                    maxLength={COMPOSITE_ROLE_DESCRIPTION_MAX_CHARS}
                    placeholder={t("sidebar.compositeRolePlaceholder")}
                    className={FIELD_COMPACT_INPUT_CLASS}
                  />
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
