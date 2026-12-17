import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { SkillBundleSummary } from "../../platform/skillInstall";
import { PreviewConfirmDialog } from "../../shared/ui/PreviewConfirmDialog";
import { BundleLeaveNotice } from "./BundleLeaveNotice";

export interface BundleMemberOption {
  uuid: string;
  name: string;
}

interface BundleRemoveMembersDialogProps {
  bundle: SkillBundleSummary;
  members: readonly BundleMemberOption[];
  /** 预先勾上的成员（右键批量移出时就是那一批）。 */
  initialSelected: readonly string[];
  busy: boolean;
  onCancel: () => void;
  onConfirm: (skillUuids: string[]) => void;
}

/** 「移出合集」：勾选要移出的成员；Skill 本身保留，变成散装。 */
export function BundleRemoveMembersDialog({
  bundle,
  members,
  initialSelected,
  busy,
  onCancel,
  onConfirm,
}: BundleRemoveMembersDialogProps) {
  const { t } = useTranslation("skills");
  const [picked, setPicked] = useState<Set<string>>(() => new Set(initialSelected));
  const count = picked.size;
  const toggle = (uuid: string) =>
    setPicked((current) => {
      const next = new Set(current);
      if (next.has(uuid)) next.delete(uuid);
      else next.add(uuid);
      return next;
    });

  return (
    <PreviewConfirmDialog
      title={t("bundle.remove.title")}
      cancelLabel={t("uninstall.cancel")}
      confirmLabel={t("bundle.remove.confirm", { count })}
      confirming={busy}
      onCancel={onCancel}
      onConfirm={() => {
        if (count > 0) onConfirm(members.map((m) => m.uuid).filter((uuid) => picked.has(uuid)));
      }}
    >
      <div className="space-y-3">
        <ul className="max-h-48 space-y-1 overflow-y-auto">
          {members.map((member) => (
            <li key={member.uuid}>
              <label className="flex items-center gap-2 text-body text-fg-secondary">
                <input
                  type="checkbox"
                  checked={picked.has(member.uuid)}
                  onChange={() => toggle(member.uuid)}
                />
                <span className="break-all">{member.name}</span>
              </label>
            </li>
          ))}
        </ul>
        <p className="text-caption text-fg-muted">{t("bundle.remove.keepHint")}</p>
        <BundleLeaveNotice
          leaving={count > 0 ? [{ bundle, count, emptied: count === bundle.members.length }] : []}
        />
      </div>
    </PreviewConfirmDialog>
  );
}
