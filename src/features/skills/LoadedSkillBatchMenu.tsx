import { useTranslation } from "react-i18next";
import { Layers, ListMinus } from "../../shared/ui/icons";
import type { SkillInfo } from "../../components/Skills/skillTypes";
import { skillDisplayName } from "../../components/Skills/skillTypes";
import {
  CONTEXT_MENU_COMPACT_WIDTH_CLASS,
  CONTEXT_MENU_Z_CLASS,
  ContextMenuShell,
  contextMenuItemClass,
} from "../../shared/ui/overlay";
import { BundleCreateDialog } from "./BundleCreateDialog";
import { BundleMergeDialog } from "./BundleMergeDialog";
import { BundleRemoveMembersDialog } from "./BundleRemoveMembersDialog";
import { commonBundleOf } from "./skillBundles";
import type { useSkillBundles } from "./useSkillBundles";
import {
  useLoadedSkillBatch,
  useLoadedSkillSelectionStore,
  type LoadedSkillBatchDialog,
} from "./useLoadedSkillSelection";

const ICON_SIZE = 14;

interface LoadedSkillBatchMenuProps {
  batch: ReturnType<typeof useLoadedSkillBatch>;
  skills: readonly SkillInfo[];
  bundleApi: ReturnType<typeof useSkillBundles>;
}

/** 已装载页右键菜单（「并入合集…」「移出合集」）及其弹窗，连同「新建合集」弹窗。 */
export function LoadedSkillBatchMenu({ batch, skills, bundleApi }: LoadedSkillBatchMenuProps) {
  const { t } = useTranslation("skills");
  const { menu, setMenu, dialog, setDialog } = batch;
  const byUuid = new Map(skills.flatMap((s) => (s.uuid ? [[s.uuid, s] as const] : [])));
  const nameOf = (uuid: string) => {
    const skill = byUuid.get(uuid);
    return skill ? skillDisplayName(skill) : uuid;
  };
  const owner = menu ? commonBundleOf(menu.skillUuids, bundleApi.bundles) : null;

  const open = (next: LoadedSkillBatchDialog) => {
    setMenu(null);
    setDialog(next);
  };
  const done = (ok: boolean) => {
    if (!ok) return;
    setDialog(null);
    useLoadedSkillSelectionStore.getState().clear();
  };
  const cancel = () => {
    bundleApi.clearError();
    setDialog(null);
  };

  return (
    <>
      {menu && (
        <ContextMenuShell
          open
          onOpenChange={(next) => {
            if (!next) setMenu(null);
          }}
          pointerAnchor={menu.anchor}
          className={`${CONTEXT_MENU_Z_CLASS} ${CONTEXT_MENU_COMPACT_WIDTH_CLASS}`}
        >
          <button
            type="button"
            role="menuitem"
            className={contextMenuItemClass()}
            onClick={() => open({ kind: "merge", skillUuids: menu.skillUuids })}
          >
            <Layers size={ICON_SIZE} />
            {t("bundle.menu.merge", { count: menu.skillUuids.length })}
          </button>
          {owner && (
            <button
              type="button"
              role="menuitem"
              className={contextMenuItemClass()}
              onClick={() => open({ kind: "remove", skillUuids: menu.skillUuids, bundle: owner })}
            >
              <ListMinus size={ICON_SIZE} />
              {t("bundle.menu.removeFrom", { name: owner.name })}
            </button>
          )}
        </ContextMenuShell>
      )}
      {dialog?.kind === "merge" && (
        <BundleMergeDialog
          skillUuids={dialog.skillUuids}
          skillNames={dialog.skillUuids.map(nameOf)}
          bundles={bundleApi.bundles}
          busy={bundleApi.busyId !== null}
          errorMessage={bundleApi.error?.message}
          onCancel={cancel}
          onCreate={(name) => void bundleApi.create(name, dialog.skillUuids).then(done)}
          onAdd={(id) => void bundleApi.addMembers(id, dialog.skillUuids).then(done)}
        />
      )}
      {dialog?.kind === "create" && (
        <BundleCreateDialog
          skills={skills}
          bundles={bundleApi.bundles}
          initialSelected={dialog.skillUuids}
          busy={bundleApi.busyId !== null}
          errorMessage={bundleApi.error?.message}
          onCancel={cancel}
          onCreate={(name, uuids) => void bundleApi.create(name, uuids).then(done)}
        />
      )}
      {dialog?.kind === "remove" && (
        <BundleRemoveMembersDialog
          bundle={dialog.bundle}
          members={dialog.bundle.members.map((m) => ({
            uuid: m.skillUuid,
            name: nameOf(m.skillUuid),
          }))}
          initialSelected={dialog.skillUuids}
          busy={bundleApi.busyId === dialog.bundle.bundleId}
          onCancel={() => setDialog(null)}
          onConfirm={(uuids) =>
            void bundleApi.removeMembers(dialog.bundle.bundleId, uuids).then(done)
          }
        />
      )}
    </>
  );
}
