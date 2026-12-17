import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Layers, Plus } from "../../shared/ui/icons";
import { formatList } from "../../i18n/formatters";
import type { SkillBundleSummary } from "../../platform/skillInstall";
import { ActionButton } from "../../shared/ui/ActionButton";
import { ACTION_BUTTON_VARIANT } from "../../shared/ui/actionButtonConstants";
import { InlineAlert } from "../../shared/ui/InlineAlert";
import { ModalShell } from "../../shared/ui/ModalShell";
import { SELECTION_SELECTED_CLASS } from "../../shared/ui/selection";
import { BundleLeaveNotice } from "./BundleLeaveNotice";
import { BundleNameField } from "./BundleRenameDialog";
import { leavingBundles } from "./skillBundles";

const ICON_SIZE = 14;
const OPTION_CLASS =
  "flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-body transition-colors disabled:cursor-not-allowed disabled:opacity-50";
const OPTION_IDLE_CLASS = "text-fg-secondary hover:bg-surface-hover";

/** 目标：新建（`null`）或已有合集 id。 */
type MergeTarget = string | null;

interface BundleMergeDialogProps {
  skillUuids: readonly string[];
  /** 本次要并入的 Skill 显示名（与 `skillUuids` 同序）。 */
  skillNames: readonly string[];
  bundles: readonly SkillBundleSummary[];
  busy: boolean;
  /** 上一次并入失败的原因（如宿主拒绝 `SKILL_BUNDLE_MEMBER_INELIGIBLE`）；弹窗会挡住页面顶部提示。 */
  errorMessage?: string;
  onCancel: () => void;
  onCreate: (name: string) => void;
  onAdd: (bundleId: string) => void;
}

/** 「并入合集…」：新建手动合集，或并入已有合集；确认前写清哪些 Skill 会离开原合集。 */
export function BundleMergeDialog({
  skillUuids,
  skillNames,
  bundles,
  busy,
  errorMessage,
  onCancel,
  onCreate,
  onAdd,
}: BundleMergeDialogProps) {
  const { t } = useTranslation("skills");
  const [target, setTarget] = useState<MergeTarget>(null);
  const [name, setName] = useState("");
  const leaving = useMemo(
    () => leavingBundles(skillUuids, bundles, target),
    [skillUuids, bundles, target],
  );
  const alreadyIn = (bundle: SkillBundleSummary) => {
    const members = new Set(bundle.members.map((member) => member.skillUuid));
    return skillUuids.every((uuid) => members.has(uuid));
  };
  const canConfirm = !busy && (target !== null || name.trim().length > 0);
  const confirm = () => {
    if (!canConfirm) return;
    if (target === null) onCreate(name.trim());
    else onAdd(target);
  };
  const optionClass = (active: boolean) =>
    `${OPTION_CLASS} ${active ? SELECTION_SELECTED_CLASS : OPTION_IDLE_CLASS}`;

  return (
    <ModalShell
      title={t("bundle.merge.title", { count: skillUuids.length })}
      onClose={onCancel}
      footer={
        <>
          <ActionButton variant={ACTION_BUTTON_VARIANT.GHOST} onClick={onCancel} disabled={busy}>
            {t("uninstall.cancel")}
          </ActionButton>
          <ActionButton
            variant={ACTION_BUTTON_VARIANT.PRIMARY}
            onClick={confirm}
            disabled={!canConfirm}
          >
            {t("bundle.merge.confirm")}
          </ActionButton>
        </>
      }
    >
      <div className="space-y-3">
        <p className="break-all text-caption text-fg-muted">{formatList(skillNames)}</p>
        <div role="radiogroup" aria-label={t("bundle.merge.targetLabel")} className="space-y-1">
          <button
            type="button"
            role="radio"
            aria-checked={target === null}
            onClick={() => setTarget(null)}
            className={optionClass(target === null)}
          >
            <Plus size={ICON_SIZE} />
            {t("bundle.merge.createNew")}
          </button>
          {bundles.map((bundle) => (
            <button
              key={bundle.bundleId}
              type="button"
              role="radio"
              aria-checked={target === bundle.bundleId}
              disabled={alreadyIn(bundle)}
              onClick={() => setTarget(bundle.bundleId)}
              className={optionClass(target === bundle.bundleId)}
            >
              <Layers size={ICON_SIZE} />
              <span className="min-w-0 flex-1 truncate">{bundle.name}</span>
              <span className="text-caption text-fg-subtle">
                {t("bundle.badge", { count: bundle.memberCount })}
              </span>
            </button>
          ))}
        </div>
        {target === null && <BundleNameField value={name} onChange={setName} onSubmit={confirm} />}
        <BundleLeaveNotice leaving={leaving} />
        {errorMessage && (
          <InlineAlert tone="danger" role="alert" className="rounded-xl">
            {t("bundle.actionFailed", { message: errorMessage })}
          </InlineAlert>
        )}
      </div>
    </ModalShell>
  );
}
