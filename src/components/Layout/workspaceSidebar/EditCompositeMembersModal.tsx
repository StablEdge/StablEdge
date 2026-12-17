import { useMemo, useState } from "react";
import { FolderPlus, Layers } from "../../../shared/ui/icons";
import { useTranslation } from "react-i18next";
import type {
  CompositeMemberInfo,
  CompositeMemberInput,
  WorkspaceInfo,
} from "../../../generated/commands";
import {
  AppModal,
  AppModalBody,
  AppModalFooter,
  AppModalHeader,
} from "../../../shared/ui/AppModal";
import { InlineAlert } from "../../../shared/ui/InlineAlert";
import { CompositeMemberPicker } from "./CompositeMemberPicker";
import {
  compositeCandidates,
  draftsFromMembers,
  orderedMemberInputs,
  setMemberRoleDraft,
  toggleMemberDraft,
  type CompositeMemberDrafts,
} from "./compositeMemberDrafts";
import { COMPOSITE_MIN_MEMBERS } from "./constants";
import { NewProjectModal } from "./NewProjectModal";

export interface EditCompositeMembersModalProps {
  groupName: string;
  workspaces: WorkspaceInfo[];
  /** 组内现有成员（position 升序）；决定初始勾选、职责与保留顺序。 */
  members: CompositeMemberInfo[];
  saving: boolean;
  error?: string | null;
  /** 登记一个新的本地项目，返回新项目（随即自动勾选进本组）。 */
  onRegisterLocal: (path: string, name: string) => Promise<WorkspaceInfo>;
  /** 登记一个新的 SSH 项目，返回新项目（随即自动勾选进本组）。 */
  onRegisterRemote: (profileId: string, remotePath: string, name: string) => Promise<WorkspaceInfo>;
  onConfirm: (members: CompositeMemberInput[]) => void;
  onCancel: () => void;
}

/** 成员编辑里新建项目只给这两种来源：联调组不能套联调组。 */
const MEMBER_PROJECT_SOURCES = ["local", "remote"] as const;

/**
 * 编辑联调组成员：增删成员、改职责描述。
 *
 * 组建起来之后成员往往还会变——多接一个服务、某个服务退出联调——过去只能删组重建，而删组
 * 会连带丢掉挂在组上的对话。这里复用新建向导的成员清单与校验口径，只是把「起名 + 建组」
 * 换成「就地替换成员」。
 */
export function EditCompositeMembersModal({
  groupName,
  workspaces,
  members,
  saving,
  error,
  onRegisterLocal,
  onRegisterRemote,
  onConfirm,
  onCancel,
}: EditCompositeMembersModalProps) {
  const { t } = useTranslation("workspace");
  const candidates = useMemo(() => compositeCandidates(workspaces), [workspaces]);
  const previousOrder = useMemo(() => members.map((m) => m.workspace_uuid), [members]);
  const [drafts, setDrafts] = useState<CompositeMemberDrafts>(() => draftsFromMembers(members));
  const [adding, setAdding] = useState(false);
  const [addSaving, setAddSaving] = useState(false);
  const [addError, setAddError] = useState<string | null>(null);

  const nextMembers = orderedMemberInputs(drafts, candidates, previousOrder);
  const canConfirm = !saving && nextMembers.length >= COMPOSITE_MIN_MEMBERS;

  /**
   * 新登记一个项目并直接勾选进本组。
   *
   * 想加的项目还没登记时，候选清单里根本不会出现它——没有这条路径就只能关掉弹窗、去侧栏
   * 建项目、再回来重开，中途填的职责描述全丢。
   */
  const registerAndSelect = async (register: () => Promise<WorkspaceInfo>) => {
    if (addSaving) return;
    setAddSaving(true);
    setAddError(null);
    try {
      const created = await register();
      setDrafts((previous) => toggleMemberDraft(previous, created.uuid, [...candidates, created]));
      setAdding(false);
    } catch (e) {
      setAddError(e instanceof Error ? e.message : String(e));
    } finally {
      setAddSaving(false);
    }
  };

  return (
    <>
      <AppModal
        variant="form"
        widthClassName="w-[520px]"
        heightClassName="max-h-[80vh]"
        onClose={onCancel}
      >
        <AppModalHeader
          title={t("sidebar.compositeEditTitle", { name: groupName })}
          icon={<Layers size={18} className="text-info" />}
          closeLabel={t("sidebar.closeAria")}
        />

        <AppModalBody className="space-y-4">
          <CompositeMemberPicker
            candidates={candidates}
            drafts={drafts}
            onToggle={(uuid) =>
              setDrafts((previous) => toggleMemberDraft(previous, uuid, candidates))
            }
            onRoleChange={(uuid, role) =>
              setDrafts((previous) => setMemberRoleDraft(previous, uuid, role))
            }
          />

          <button
            type="button"
            onClick={() => {
              setAddError(null);
              setAdding(true);
            }}
            className="flex w-full items-center justify-center gap-1.5 rounded-lg border border-dashed border-line px-3 py-2 text-caption text-fg-muted transition-colors hover:border-brand-500/50 hover:text-fg"
          >
            <FolderPlus size={14} /> {t("sidebar.compositeAddNewProject")}
          </button>

          {error && (
            <InlineAlert tone="danger" className="break-all">
              {t("sidebar.compositeUpdateFailed", { error })}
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
            onClick={() => canConfirm && onConfirm(nextMembers)}
            disabled={!canConfirm}
            className="rounded-lg bg-brand-500 px-4 py-2 text-body text-on-accent transition-colors hover:bg-brand-600 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {saving ? t("sidebar.compositeSavingMembers") : t("sidebar.compositeSaveMembers")}
          </button>
        </AppModalFooter>
      </AppModal>

      {adding && (
        <NewProjectModal
          saving={addSaving}
          error={addError}
          workspaces={workspaces}
          sources={MEMBER_PROJECT_SOURCES}
          offerGitInit={false}
          offerStartChat={false}
          onConfirmLocal={(path, name) => void registerAndSelect(() => onRegisterLocal(path, name))}
          onConfirmRemote={(profileId, remotePath, name) =>
            void registerAndSelect(() => onRegisterRemote(profileId, remotePath, name))
          }
          onConfirmComposite={() => {}}
          onCancel={() => {
            setAdding(false);
            setAddError(null);
          }}
        />
      )}
    </>
  );
}
