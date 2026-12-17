import { useMemo, type MouseEvent } from "react";
import { useTranslation } from "react-i18next";
import { Plus } from "../../shared/ui/icons";
import type { SkillInfo } from "../../components/Skills/skillTypes";
import { skillDisplayName } from "../../components/Skills/skillTypes";
import { getModKeyLabel } from "../../i18n/modKey";
import { ActionButton } from "../../shared/ui/ActionButton";
import { InlineAlert } from "../../shared/ui/InlineAlert";
import { useAbilityHighlightCheck } from "../../stores/abilityHighlightStore";
import { TEAM_SKILL_UI } from "../../flavor/teamSkillUi";
import type { SkillRegistrations } from "../../flavor/teamTables.types";
import { LoadedSkillBatchMenu } from "./LoadedSkillBatchMenu";
import { LoadedSkillGrid } from "./LoadedSkillGrid";
import { SelectableLoadedSkill } from "./SelectableLoadedSkill";
import {
  LOADED_SKILL_AREA_ATTR,
  SKILL_DROP_AREA_CLASS,
  SKILL_DROP_KIND,
} from "./skillBundleConstants";
import { SkillBundleCard } from "./SkillBundleCard";
import { partitionSkillBundles } from "./skillBundles";
import { SkillDragGhost } from "./SkillDragGhost";
import {
  dropTargetAttrs,
  useSkillDragStore,
  type SkillDropAction,
  type SkillDropRemoveGroup,
} from "./skillDrop";
import { useLoadedSkillBatch, useLoadedSkillSelectionStore } from "./useLoadedSkillSelection";
import { useSkillBundles } from "./useSkillBundles";
import { useSkillCardDrag } from "./useSkillCardDrag";
import { skillPublishedLevel } from "./useSkillUninstall";

const ICON_SIZE = 14;

interface LoadedSkillsWithBundlesProps {
  skills: SkillInfo[];
  skillRegistrations: SkillRegistrations;
  onToggle: (name: string, enabled: boolean) => void | Promise<void>;
  onRequestUninstall: (skill: SkillInfo) => void;
  onOpen: (skill: SkillInfo) => void;
  /** 合集整组操作后重读 Skill 列表并广播（沿用页面现有刷新方式）。 */
  onSkillsChanged: () => void | Promise<unknown>;
}

function clearSelectionIf(ok: boolean) {
  if (ok) useLoadedSkillSelectionStore.getState().clear();
}

/**
 * 「已装载」技能网格：合集显示成堆叠卡片（展开后整行列出成员），其余散装 Skill 照旧。
 * 顶部先列出「已发布但本机原件缺失」的登记，让归属者决定去留。
 * 任何来源的 Skill 都能归进合集（只做归类）：Ctrl / ⌘ + 点击多选，右键「并入合集…」，
 * 拖到别的卡片 / 合集上，或用常驻的「新建合集」按钮挑选（Q403，用户 11-18）。
 */
export function LoadedSkillsWithBundles({
  skills,
  skillRegistrations,
  onToggle,
  onRequestUninstall,
  onOpen,
  onSkillsChanged,
}: LoadedSkillsWithBundlesProps) {
  const { t } = useTranslation("skills");
  const isHighlighted = useAbilityHighlightCheck();
  const bundleApi = useSkillBundles({ onSkillsChanged });
  const { bundles, loose } = useMemo(
    () => partitionSkillBundles(skills, bundleApi.bundles),
    [skills, bundleApi.bundles],
  );
  const batch = useLoadedSkillBatch();
  const byUuid = useMemo(
    () => new Map(skills.flatMap((s) => (s.uuid ? [[s.uuid, s] as const] : []))),
    [skills],
  );
  const nameOf = (uuid: string) => {
    const skill = byUuid.get(uuid);
    return skill ? skillDisplayName(skill) : uuid;
  };

  const removeGroups = async (groups: readonly SkillDropRemoveGroup[]) => {
    for (const group of groups) {
      if (!(await bundleApi.removeMembers(group.bundle.bundleId, group.skillUuids))) return false;
    }
    return true;
  };
  const onDrop = (action: SkillDropAction) => {
    if (action.kind === "create") {
      batch.setDialog({ kind: "create", skillUuids: action.skillUuids });
    } else if (action.kind === "add") {
      void bundleApi.addMembers(action.bundle.bundleId, action.skillUuids).then(clearSelectionIf);
    } else if (action.kind === "remove") {
      void removeGroups(action.groups).then(clearSelectionIf);
    }
  };
  const drag = useSkillCardDrag({ bundles: bundleApi.bundles, onDrop });
  const dragging = useSkillDragStore((s) => s.drag !== null);
  const removing = useSkillDragStore((s) => s.drag?.action.kind === "remove");
  // 拖动中不选中文字；成员拖到空白处（松手即移出合集）时整片区域画虚线框。
  const areaClass = ["space-y-4", dragging && "select-none", removing && SKILL_DROP_AREA_CLASS]
    .filter(Boolean)
    .join(" ");
  const swallowClickAfterDrag = (event: MouseEvent<HTMLElement>) => {
    if (!drag.consumeClick()) return;
    event.preventDefault();
    event.stopPropagation();
  };
  const openCreate = () =>
    batch.setDialog({
      kind: "create",
      skillUuids: [...useLoadedSkillSelectionStore.getState().ids],
    });

  const renderSkill = (s: SkillInfo) => (
    <SelectableLoadedSkill
      key={s.name}
      onMenu={batch.setMenu}
      onDragStart={drag.start}
      skill={s}
      highlighted={isHighlighted("skill", s.name)}
      publishedLevel={skillPublishedLevel(skillRegistrations, s)}
      domainLabel={t("ability.tab.skills")}
      onToggle={onToggle}
      onDelete={() => onRequestUninstall(s)}
      onOpen={() => onOpen(s)}
    />
  );

  return (
    <div
      className={areaClass}
      {...{ [LOADED_SKILL_AREA_ATTR]: "" }}
      {...dropTargetAttrs(SKILL_DROP_KIND.area)}
      data-drop-over={removing ? "true" : undefined}
      onClickCapture={swallowClickAfterDrag}
    >
      <TEAM_SKILL_UI.OrphanedRegistrationsNotice
        items={skillRegistrations.orphaned}
        onDelete={skillRegistrations.deleteEnterprise}
        onDetach={skillRegistrations.detach}
      />
      <div className="flex items-center justify-between gap-3">
        <p className="min-w-0 truncate text-caption text-fg-subtle">
          {t("bundle.toolbar.hintMod", { mod: getModKeyLabel() })}
        </p>
        <ActionButton
          icon={<Plus size={ICON_SIZE} />}
          onClick={openCreate}
          disabled={bundleApi.busyId !== null}
          data-testid="bundle-create-button"
        >
          {t("bundle.toolbar.create")}
        </ActionButton>
      </div>
      {bundleApi.error && (
        <InlineAlert tone="danger" role="alert" className="rounded-xl">
          {t("bundle.actionFailed", { message: bundleApi.error.message })}
        </InlineAlert>
      )}
      <LoadedSkillGrid skills={skills}>
        {bundles.map(({ bundle, members }) => (
          <SkillBundleCard
            key={bundle.bundleId}
            bundle={bundle}
            members={members}
            busy={bundleApi.busyId === bundle.bundleId}
            renderMember={renderSkill}
            onSetEnabled={(enabled) => void bundleApi.setEnabled(bundle.bundleId, enabled)}
            onUninstall={() => bundleApi.uninstall(bundle.bundleId)}
            onRename={(name) => bundleApi.rename(bundle.bundleId, name)}
            onRemoveMembers={(uuids) => bundleApi.removeMembers(bundle.bundleId, uuids)}
            onDissolve={() => bundleApi.dissolve(bundle.bundleId)}
          />
        ))}
        {loose.map(renderSkill)}
      </LoadedSkillGrid>
      <LoadedSkillBatchMenu batch={batch} skills={skills} bundleApi={bundleApi} />
      <SkillDragGhost nameOf={nameOf} />
    </div>
  );
}
