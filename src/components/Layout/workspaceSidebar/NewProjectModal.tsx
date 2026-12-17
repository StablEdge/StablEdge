import { useId, useMemo, useRef, useState } from "react";
import { FolderOpen, FolderPlus, Layers, Plug } from "../../../shared/ui/icons";
import { useTranslation } from "react-i18next";
import type { SshProfileInfo } from "../../../generated/commands";
import { pickDirectoryPath } from "../../../platform/dialog";
import { AppModal, AppModalBody, AppModalHeader } from "../../../shared/ui/AppModal";
import { InlineAlert } from "../../../shared/ui/InlineAlert";
import { CompositeMemberPicker } from "./CompositeMemberPicker";
import {
  compositeCandidates,
  orderedMemberInputs,
  setMemberRoleDraft,
  toggleMemberDraft,
  type CompositeMemberDrafts,
} from "./compositeMemberDrafts";
import { COMPOSITE_MIN_MEMBERS } from "./constants";
import {
  ALL_PROJECT_SOURCES,
  nameAfterProfileSaved,
  type NewProjectModalProps,
  type ProjectSource,
  projectBasename,
  REMOTE_DEFAULT_PATH,
  remoteProjectNameFor,
} from "./newProjectModalModel";
import { FieldError, LocalFolderField, NameField } from "./NewProjectFields";
import { NewProjectModalFooter } from "./NewProjectModalFooter";
import { NewProjectRemoteSection } from "./NewProjectRemoteSection";
import { useNewProjectSubmit } from "./useNewProjectSubmit";

const SOURCE_TABS = [
  { source: "local", Icon: FolderOpen, labelKey: "sidebar.tabLocal" },
  { source: "remote", Icon: Plug, labelKey: "sidebar.tabRemote" },
  { source: "composite", Icon: Layers, labelKey: "sidebar.structureComposite" },
] as const;

/**
 * 统一新建项目弹窗：本地目录 / SSH 远程目录 / 多项目联调。
 *
 * - 本地：系统目录选择器选路径 + 项目名。
 * - 远程：选择或直接新建 SSH 连接 → 远端目录浏览器钻取项目根 + 项目名（`NewProjectRemoteSection`）。
 * - 页脚「创建项目」只登记，「创建并开始对话」登记后新开一条绑定它的对话（设计稿 §2）；
 *   提交时校验、焦点与 Enter 见 `useNewProjectSubmit`。
 */
export function NewProjectModal({
  saving,
  error,
  workspaces,
  sources = ALL_PROJECT_SOURCES,
  offerGitInit = true,
  offerStartChat = true,
  existingProject = null,
  onOpenExistingProject,
  onConfirmLocal,
  onConfirmRemote,
  onConfirmComposite,
  onCancel,
}: NewProjectModalProps) {
  const { t } = useTranslation("workspace");
  const errorIdBase = useId();

  const [source, setSource] = useState<ProjectSource>(sources[0] ?? "local");
  const [localPath, setLocalPath] = useState<string | null>(null);
  const [profileId, setProfileId] = useState<string | null>(null);
  const [remotePath, setRemotePath] = useState(REMOTE_DEFAULT_PATH);
  const [name, setName] = useState("");
  /** 项目名已定（用户手动改过，或弹窗内新建连接后用连接名预填）后不再跟随路径联动。 */
  const [nameTouched, setNameTouched] = useState(false);
  const [addingProfile, setAddingProfile] = useState(false);
  const [memberDrafts, setMemberDrafts] = useState<CompositeMemberDrafts>({});
  const [initGit, setInitGit] = useState(false);
  /** 系统目录对话框打开期间忽略 Escape / 遮罩；右上角关闭和「取消」仍可关。 */
  const pickingFolderRef = useRef(false);
  const [pickingFolder, setPickingFolder] = useState(false);

  const candidates = useMemo(() => compositeCandidates(workspaces), [workspaces]);
  const selectedMembers = useMemo(
    () => orderedMemberInputs(memberDrafts, candidates),
    [memberDrafts, candidates],
  );
  const showFooter = source !== "remote" || !addingProfile;
  const trimmedName = name.trim();

  const submitter = useNewProjectSubmit({
    draft: { source, localPath, profileId, remotePath, name, memberCount: selectedMembers.length },
    saving,
    offerStartChat,
    active: showFooter,
    existingProject,
    onSubmit: (mode) => {
      if (source === "local" && localPath) {
        onConfirmLocal(localPath, trimmedName, offerGitInit && initGit, mode);
      } else if (source === "remote" && profileId) {
        onConfirmRemote(profileId, remotePath, trimmedName, mode);
      } else if (source === "composite") {
        onConfirmComposite(trimmedName, selectedMembers, mode);
      }
    },
  });
  const { errors, refs } = submitter;
  const existing = submitter.existingProject;
  const errorId = (field: string) => `${errorIdBase}-${field}`;
  const fieldError = (key: string | undefined) =>
    key ? t(key, { min: COMPOSITE_MIN_MEMBERS }) : null;

  // 选目录期间、创建中都不让 Escape / 遮罩关掉弹窗；右上角关闭仍可关。
  const handleLightDismiss = () => {
    if (pickingFolderRef.current || saving) return;
    onCancel();
  };

  const handlePickFolder = async () => {
    if (pickingFolderRef.current) return;
    pickingFolderRef.current = true;
    setPickingFolder(true);
    try {
      const selected = await pickDirectoryPath({ title: t("sidebar.pickFolderTitle") });
      if (selected) {
        setLocalPath(selected);
        submitter.dismissExisting();
        if (!nameTouched) setName(projectBasename(selected));
      }
    } catch {
      // 用户取消或系统对话框失败：弹窗必须还在，只是路径不变。
    } finally {
      pickingFolderRef.current = false;
      setPickingFolder(false);
    }
  };

  const commitName = (value: string) => {
    setName(value);
    setNameTouched(true);
  };

  const handleRemotePathChange = (next: string, profile: SshProfileInfo | undefined) => {
    setRemotePath(next);
    if (nameTouched || next === REMOTE_DEFAULT_PATH) return;
    setName(remoteProjectNameFor(next, profile));
  };

  const handleProfileSaved = (saved: SshProfileInfo) => {
    setProfileId(saved.id);
    setRemotePath(REMOTE_DEFAULT_PATH);
    // 新建连接时项目名输入框是隐藏的，用户填的名字落在连接名上，只能拿它当项目名。
    const prefill = nameAfterProfileSaved(nameTouched, saved.name);
    if (prefill !== null) commitName(prefill);
  };

  const tabClass = (active: boolean) =>
    `flex items-center gap-1.5 rounded-md px-3 py-1.5 text-body transition-colors ${
      active ? "bg-brand-500 text-on-accent" : "text-fg-muted hover:bg-surface-hover hover:text-fg"
    }`;

  const openExistingLink = existing ? (
    <button
      type="button"
      onClick={() => submitter.openExisting(onOpenExistingProject)}
      disabled={saving}
      className="shrink-0 text-brand hover:text-brand-hover disabled:cursor-not-allowed disabled:opacity-50"
      data-testid="new-project-open-existing"
    >
      {t("sidebar.openThatProject")}
    </button>
  ) : undefined;
  const membersError = fieldError(errors.members);

  return (
    <AppModal
      variant="form"
      heightClassName="max-h-[80vh]"
      onClose={onCancel}
      onLightDismiss={handleLightDismiss}
    >
      {/* 卡片可聚焦：点空白处后焦点落在这里，Enter 照样触发主按钮。 */}
      <div
        ref={refs.cardRef}
        tabIndex={-1}
        onKeyDown={submitter.handleKeyDown}
        className="flex min-h-0 flex-1 flex-col outline-none"
        data-testid="new-project-card"
      >
        <AppModalHeader
          title={t("sidebar.newProject")}
          icon={<FolderPlus size={18} className="text-info" />}
          closeLabel={t("sidebar.closeAria")}
        />

        <AppModalBody className="space-y-4">
          {/* 只剩一种来源时不画页签：一个孤零零的选中态按钮没有可选项，只是噪音。 */}
          {sources.length > 1 && (
            <div className="flex gap-2">
              {SOURCE_TABS.filter((tab) => sources.includes(tab.source)).map((tab) => (
                <button
                  key={tab.source}
                  type="button"
                  disabled={saving}
                  onClick={() => {
                    setSource(tab.source);
                    submitter.resetErrors();
                  }}
                  className={tabClass(source === tab.source)}
                >
                  <tab.Icon size={14} /> {t(tab.labelKey)}
                </button>
              ))}
            </div>
          )}

          {source === "local" ? (
            <LocalFolderField
              path={localPath}
              error={
                existing
                  ? t("sidebar.errAlreadyProject", { name: existing.name })
                  : fieldError(errors.path)
              }
              errorId={errorId("path")}
              errorAction={openExistingLink}
              disabled={pickingFolder || saving}
              pickRef={refs.pickFolderRef}
              onPick={() => void handlePickFolder()}
            />
          ) : source === "composite" ? (
            <div ref={refs.membersRef} className="space-y-1">
              <CompositeMemberPicker
                candidates={candidates}
                drafts={memberDrafts}
                onToggle={(uuid) =>
                  setMemberDrafts((previous) => toggleMemberDraft(previous, uuid, candidates))
                }
                onRoleChange={(uuid, role) =>
                  setMemberDrafts((previous) => setMemberRoleDraft(previous, uuid, role))
                }
              />
              {membersError ? <FieldError id={errorId("members")} message={membersError} /> : null}
            </div>
          ) : (
            <NewProjectRemoteSection
              profileId={profileId}
              remotePath={remotePath}
              addingProfile={addingProfile}
              saving={saving}
              profileError={fieldError(errors.profile)}
              remotePathError={fieldError(errors.path)}
              profileErrorId={errorId("profile")}
              remotePathErrorId={errorId("remote-path")}
              profileRef={refs.profileRef}
              remotePathRef={refs.remotePathRef}
              onProfileChange={(next) => {
                setProfileId(next);
                setRemotePath(REMOTE_DEFAULT_PATH);
              }}
              onRemotePathChange={handleRemotePathChange}
              onAddingProfileChange={setAddingProfile}
              onProfileSaved={handleProfileSaved}
            />
          )}

          {showFooter ? (
            <NameField
              label={t(source === "composite" ? "sidebar.compositeName" : "sidebar.projectName")}
              placeholder={t(
                source === "composite"
                  ? "sidebar.compositeNamePlaceholder"
                  : "sidebar.projectNamePlaceholder",
              )}
              value={name}
              error={fieldError(errors.name)}
              errorId={errorId("name")}
              disabled={saving}
              inputRef={refs.nameRef}
              onChange={commitName}
            />
          ) : null}

          {source === "local" && offerGitInit ? (
            <label className="flex items-start gap-2 text-caption text-fg-secondary">
              <input
                type="checkbox"
                data-testid="new-project-init-git"
                checked={initGit}
                disabled={saving}
                onChange={(e) => setInitGit(e.currentTarget.checked)}
                className="mt-0.5"
              />
              <span>
                {t("sidebar.initGitRepo")}
                <span className="block text-fg-subtle">{t("sidebar.initGitRepoHint")}</span>
              </span>
            </label>
          ) : null}

          {error && (
            <InlineAlert tone="danger" className="break-all" role="alert">
              {t("sidebar.createFailed", { error })}
            </InlineAlert>
          )}
        </AppModalBody>

        {showFooter ? (
          <NewProjectModalFooter
            savingMode={submitter.savingMode}
            offerStartChat={offerStartChat}
            createLabel={t(
              source === "composite" ? "sidebar.compositeCreate" : "sidebar.createProject",
            )}
            onCancel={onCancel}
            onSubmit={submitter.submit}
          />
        ) : null}
      </div>
    </AppModal>
  );
}
