import { useEffect, useMemo, useState } from "react";
import { GitBranch, Layers } from "../../../shared/ui/icons";
import { useTranslation } from "react-i18next";
import type { ConvertMemberInput, NestedGitDetectionInfo } from "../../../generated/commands";
import {
  AppModal,
  AppModalBody,
  AppModalFooter,
  AppModalHeader,
} from "../../../shared/ui/AppModal";
import { InlineAlert } from "../../../shared/ui/InlineAlert";
import { COMPOSITE_MAX_MEMBERS, COMPOSITE_MIN_MEMBERS } from "./constants";

export interface ConvertToCompositeModalProps {
  detection: NestedGitDetectionInfo;
  saving: boolean;
  error?: string | null;
  onConfirm: (members: ConvertMemberInput[]) => void;
  onCancel: () => void;
}

/**
 * 把含多个独立 Git 仓库的本地项目转换为联调组。
 * 只展示检测出的候选，用户勾选后确认；不移动、不删除磁盘文件。
 */
export function ConvertToCompositeModal({
  detection,
  saving,
  error,
  onConfirm,
  onCancel,
}: ConvertToCompositeModalProps) {
  const { t } = useTranslation("workspace");
  const [selected, setSelected] = useState<Record<string, boolean>>(() =>
    Object.fromEntries(detection.candidates.map((candidate) => [candidate.path, true])),
  );
  const [roles, setRoles] = useState<Record<string, string>>({});

  useEffect(() => {
    setSelected(
      Object.fromEntries(detection.candidates.map((candidate) => [candidate.path, true])),
    );
  }, [detection]);

  const members = useMemo(
    () =>
      detection.candidates
        .filter((candidate) => selected[candidate.path])
        .map((candidate) => ({
          path: candidate.path,
          name: candidate.name,
          role_description: roles[candidate.path]?.trim() || "",
        })),
    [detection.candidates, roles, selected],
  );
  const canConfirm =
    !saving && members.length >= COMPOSITE_MIN_MEMBERS && members.length <= COMPOSITE_MAX_MEMBERS;

  const toggle = (path: string) => {
    setSelected((current) => {
      const nextSelected = !current[path];
      const selectedCount = Object.values({ ...current, [path]: nextSelected }).filter(
        Boolean,
      ).length;
      if (nextSelected && selectedCount > COMPOSITE_MAX_MEMBERS) return current;
      return { ...current, [path]: nextSelected };
    });
  };

  return (
    <AppModal
      variant="form"
      widthClassName="w-[520px]"
      heightClassName="max-h-[80vh]"
      onClose={onCancel}
    >
      <AppModalHeader
        title={t("sidebar.convertToCompositeTitle", { name: detection.workspace_name })}
        icon={<Layers size={18} className="text-info" />}
        closeLabel={t("sidebar.closeAria")}
      />
      <AppModalBody className="space-y-3">
        <p className="text-caption text-fg-muted">{t("sidebar.convertToCompositeHint")}</p>
        {detection.reason && (
          <InlineAlert tone="warning" className="break-all">
            {detection.reason}
          </InlineAlert>
        )}
        <ul className="space-y-2">
          {detection.candidates.map((candidate) => (
            <li key={candidate.path} className="rounded-lg border border-line bg-surface px-3 py-2">
              <label className="flex items-start gap-2">
                <input
                  type="checkbox"
                  className="mt-1"
                  checked={Boolean(selected[candidate.path])}
                  onChange={() => toggle(candidate.path)}
                />
                <span className="min-w-0 flex-1">
                  <span className="flex items-center gap-1.5 text-body text-fg">
                    <GitBranch size={12} className="shrink-0 text-fg-muted" />
                    <span className="truncate">{candidate.name}</span>
                    {candidate.is_workspace_root && (
                      <span className="text-micro text-fg-muted">
                        {t("sidebar.convertToCompositeRoot")}
                      </span>
                    )}
                  </span>
                  <span className="block truncate text-micro text-fg-muted" title={candidate.path}>
                    {candidate.path}
                  </span>
                  {selected[candidate.path] && (
                    <input
                      value={roles[candidate.path] ?? ""}
                      onChange={(event) =>
                        setRoles((current) => ({
                          ...current,
                          [candidate.path]: event.target.value,
                        }))
                      }
                      placeholder={t("sidebar.compositeRolePlaceholder")}
                      className="mt-2 w-full rounded-md bg-surface-elevated px-2 py-1 text-caption outline-none ring-1 ring-line"
                    />
                  )}
                </span>
              </label>
            </li>
          ))}
        </ul>
        {error && (
          <InlineAlert tone="danger" className="break-all">
            {t("sidebar.convertToCompositeFailed", { error })}
          </InlineAlert>
        )}
      </AppModalBody>
      <AppModalFooter>
        <button
          type="button"
          onClick={onCancel}
          className="rounded-lg px-4 py-2 text-body text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg"
        >
          {t("sidebar.cancel")}
        </button>
        <button
          type="button"
          onClick={() => canConfirm && onConfirm(members)}
          disabled={!canConfirm}
          className="rounded-lg bg-brand-500 px-4 py-2 text-body text-on-accent transition-colors hover:bg-brand-600 disabled:cursor-not-allowed disabled:opacity-50"
        >
          {saving ? t("sidebar.convertToCompositeSaving") : t("sidebar.convertToCompositeConfirm")}
        </button>
      </AppModalFooter>
    </AppModal>
  );
}
