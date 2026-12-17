import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Search } from "../../shared/ui/icons";
import type { SkillInfo } from "../../components/Skills/skillTypes";
import { skillDisplayName } from "../../components/Skills/skillTypes";
import type { SkillBundleSummary } from "../../platform/skillInstall";
import { ActionButton } from "../../shared/ui/ActionButton";
import { ACTION_BUTTON_VARIANT } from "../../shared/ui/actionButtonConstants";
import { FIELD_TEXT_INPUT_CLASS } from "../../shared/ui/fieldControlStyles";
import { InlineAlert } from "../../shared/ui/InlineAlert";
import { ModalShell } from "../../shared/ui/ModalShell";
import { BundleLeaveNotice } from "./BundleLeaveNotice";
import { BundleNameField } from "./BundleRenameDialog";
import { BUNDLE_MEMBER_CHIP_CLASS } from "./skillBundleConstants";
import { leavingBundles, skillCanJoinBundle } from "./skillBundles";

const ICON_SIZE = 14;

interface PickerOption {
  uuid: string;
  name: string;
  /** 原名（自定义名不同于原名时一起参与搜索）。 */
  rawName: string;
  bundleName: string | null;
}

interface BundleCreateDialogProps {
  /** 已装载的全部 Skill（任何来源都能选）。 */
  skills: readonly SkillInfo[];
  bundles: readonly SkillBundleSummary[];
  /** 预先勾上的 Skill（卡片拖到卡片上时是这两张；从按钮打开时是当前多选）。 */
  initialSelected: readonly string[];
  busy: boolean;
  /** 上一次新建失败的原因；弹窗会挡住页面顶部提示。 */
  errorMessage?: string;
  onCancel: () => void;
  onCreate: (name: string, skillUuids: string[]) => void;
}

function toOptions(
  skills: readonly SkillInfo[],
  bundles: readonly SkillBundleSummary[],
  initialSelected: readonly string[],
): PickerOption[] {
  const owner = new Map<string, string>();
  for (const bundle of bundles) {
    for (const member of bundle.members) owner.set(member.skillUuid, bundle.name);
  }
  const options = skills.flatMap((skill) =>
    skillCanJoinBundle(skill) && skill.uuid
      ? [
          {
            uuid: skill.uuid,
            name: skillDisplayName(skill),
            rawName: skill.name,
            bundleName: owner.get(skill.uuid) ?? null,
          },
        ]
      : [],
  );
  // 预先勾上的排在最前面，打开就看得到。
  const preset = new Set(initialSelected);
  return [
    ...options.filter((option) => preset.has(option.uuid)),
    ...options.filter((option) => !preset.has(option.uuid)),
  ];
}

/** 「新建合集」：起名 + 勾选 Skill（可搜索）；确认前写清哪些 Skill 会离开原合集。 */
export function BundleCreateDialog({
  skills,
  bundles,
  initialSelected,
  busy,
  errorMessage,
  onCancel,
  onCreate,
}: BundleCreateDialogProps) {
  const { t } = useTranslation("skills");
  const [name, setName] = useState("");
  const [query, setQuery] = useState("");
  const [picked, setPicked] = useState<Set<string>>(() => new Set(initialSelected));
  // 只在打开时排一次序，勾选过程中列表不跳。
  const [options] = useState(() => toOptions(skills, bundles, initialSelected));
  const needle = query.trim().toLocaleLowerCase();
  const visible = needle
    ? options.filter((option) =>
        `${option.name}\n${option.rawName}`.toLocaleLowerCase().includes(needle),
      )
    : options;
  const selected = options.filter((option) => picked.has(option.uuid)).map((o) => o.uuid);
  const leaving = leavingBundles(selected, bundles, null);
  const canConfirm = !busy && name.trim().length > 0 && selected.length > 0;
  const confirm = () => {
    if (canConfirm) onCreate(name.trim(), selected);
  };
  const toggle = (uuid: string) =>
    setPicked((current) => {
      const next = new Set(current);
      if (next.has(uuid)) next.delete(uuid);
      else next.add(uuid);
      return next;
    });

  return (
    <ModalShell
      title={t("bundle.create.title")}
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
            data-testid="bundle-create-confirm"
          >
            {t("bundle.create.confirm", { count: selected.length })}
          </ActionButton>
        </>
      }
    >
      <div className="space-y-3">
        <BundleNameField value={name} onChange={setName} onSubmit={confirm} />
        <div className="relative">
          <Search
            size={ICON_SIZE}
            className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-fg-subtle"
          />
          <input
            type="search"
            value={query}
            aria-label={t("bundle.create.searchLabel")}
            placeholder={t("bundle.create.searchPlaceholder")}
            onChange={(event) => setQuery(event.target.value)}
            className={`${FIELD_TEXT_INPUT_CLASS} pl-8`}
          />
        </div>
        <p className="text-caption text-fg-muted">
          {t("bundle.create.selected", { count: selected.length })}
        </p>
        <ul className="max-h-64 space-y-1 overflow-y-auto" data-testid="bundle-create-options">
          {visible.map((option) => (
            <li key={option.uuid}>
              <label className="flex items-center gap-2 text-body text-fg-secondary">
                <input
                  type="checkbox"
                  checked={picked.has(option.uuid)}
                  onChange={() => toggle(option.uuid)}
                />
                <span className="min-w-0 flex-1 truncate">{option.name}</span>
                {option.bundleName && (
                  <span className={`shrink-0 ${BUNDLE_MEMBER_CHIP_CLASS}`}>
                    {option.bundleName}
                  </span>
                )}
              </label>
            </li>
          ))}
        </ul>
        {visible.length === 0 && (
          <p className="text-caption text-fg-subtle">{t("bundle.create.noMatch")}</p>
        )}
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
