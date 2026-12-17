/**
 * 新建项目弹窗的「SSH 远程」来源：选已有连接或在弹窗里直接新建（先测试、再保存、陌生主机先确认
 * 指纹），然后用远端目录浏览器钻到项目根。项目名联动、提交与校验仍归弹窗本身。
 */
import { useEffect, useState, type Ref } from "react";
import { useTranslation } from "react-i18next";
import type { SshProfileInfo, SshProfileSaveRequest } from "../../../generated/commands";
import { SshProfileForm } from "../../../features/ssh-profile/SshProfileForm";
import { FIELD_SELECT_CLASS } from "../../../shared/ui/fieldControlStyles";
import { HostFingerprintDialog } from "../../../shared/ui/HostFingerprintDialog";
import { InlineAlert } from "../../../shared/ui/InlineAlert";
import { useSshProfileStore } from "../../../stores/sshProfileStore";
import {
  type DraftFingerprintPrompt,
  SSH_TEST_HOST_KEY_MISMATCH,
  SSH_TEST_OK,
} from "./newProjectModalModel";
import { FIELD_INVALID_CLASS, FieldError } from "./NewProjectFields";
import { RemoteDirBrowser } from "./RemoteDirBrowser";

export interface NewProjectRemoteSectionProps {
  profileId: string | null;
  remotePath: string;
  /** 正在弹窗里新建连接：此时弹窗收起项目名和页脚，Enter 交给连接表单。 */
  addingProfile: boolean;
  saving: boolean;
  profileError: string | null;
  remotePathError: string | null;
  profileErrorId: string;
  remotePathErrorId: string;
  profileRef: Ref<HTMLDivElement>;
  remotePathRef: Ref<HTMLDivElement>;
  onProfileChange: (profileId: string | null) => void;
  /** `profile`：当前选中的连接，供弹窗按它推项目名。 */
  onRemotePathChange: (path: string, profile: SshProfileInfo | undefined) => void;
  onAddingProfileChange: (adding: boolean) => void;
  /** 弹窗内新建的连接测试通过并已保存。 */
  onProfileSaved: (profile: SshProfileInfo) => void;
}

export function NewProjectRemoteSection({
  profileId,
  remotePath,
  addingProfile,
  saving,
  profileError,
  remotePathError,
  profileErrorId,
  remotePathErrorId,
  profileRef,
  remotePathRef,
  onProfileChange,
  onRemotePathChange,
  onAddingProfileChange,
  onProfileSaved,
}: NewProjectRemoteSectionProps) {
  const { t } = useTranslation("workspace");
  const { t: tSettings } = useTranslation("settings");
  const profiles = useSshProfileStore((s) => s.profiles);
  const loadProfiles = useSshProfileStore((s) => s.load);
  const saveProfile = useSshProfileStore((s) => s.save);
  const testDraft = useSshProfileStore((s) => s.testDraft);
  const trustHost = useSshProfileStore((s) => s.trustHost);
  const [profileSaving, setProfileSaving] = useState(false);
  const [profileSaveError, setProfileSaveError] = useState<string | null>(null);
  const [fingerprintPrompt, setFingerprintPrompt] = useState<DraftFingerprintPrompt | null>(null);
  const [trustingFingerprint, setTrustingFingerprint] = useState(false);

  useEffect(() => {
    void loadProfiles();
  }, [loadProfiles]);

  const handleSaveProfile = async (request: SshProfileSaveRequest) => {
    setProfileSaving(true);
    setProfileSaveError(null);
    try {
      const outcome = await testDraft(request);
      if (outcome.status === SSH_TEST_OK) {
        const saved = await saveProfile(request);
        if (!saved) {
          setProfileSaveError(tSettings("ssh.result.saveFailed"));
          return;
        }
        onProfileSaved(saved);
        onAddingProfileChange(false);
      } else if (outcome.fingerprint) {
        setFingerprintPrompt({
          mode: outcome.status === SSH_TEST_HOST_KEY_MISMATCH ? "mismatch" : "unknown",
          request,
          fingerprint: outcome.fingerprint,
          keyType: outcome.key_type,
        });
      } else {
        setProfileSaveError(
          outcome.message ?? tSettings("ssh.result.testFailed", { error: outcome.status }),
        );
      }
    } catch (error) {
      setProfileSaveError(tSettings("ssh.result.testFailed", { error: String(error) }));
    } finally {
      setProfileSaving(false);
    }
  };

  const handleTrustFingerprint = async () => {
    if (!fingerprintPrompt) return;
    setTrustingFingerprint(true);
    const trusted = await trustHost(
      fingerprintPrompt.request.host,
      fingerprintPrompt.request.port,
      fingerprintPrompt.fingerprint,
      fingerprintPrompt.keyType ?? "",
    );
    setTrustingFingerprint(false);
    const request = fingerprintPrompt.request;
    setFingerprintPrompt(null);
    if (trusted) {
      await handleSaveProfile(request);
    } else {
      setProfileSaveError(tSettings("ssh.result.trustFailed"));
    }
  };

  const fingerprintDialog = fingerprintPrompt ? (
    <HostFingerprintDialog
      mode={fingerprintPrompt.mode}
      host={fingerprintPrompt.request.host}
      port={fingerprintPrompt.request.port}
      fingerprint={fingerprintPrompt.fingerprint}
      keyType={fingerprintPrompt.keyType}
      confirming={trustingFingerprint}
      onTrust={() => void handleTrustFingerprint()}
      onCancel={() => setFingerprintPrompt(null)}
    />
  ) : null;

  if (addingProfile) {
    return (
      <div className="space-y-3 rounded-lg border border-line bg-surface-elevated p-3">
        <div className="text-body font-medium text-fg">{tSettings("ssh.form.addTitle")}</div>
        <SshProfileForm
          initial={null}
          saving={profileSaving}
          onSubmit={(request) => void handleSaveProfile(request)}
          onCancel={() => {
            onAddingProfileChange(false);
            setProfileSaveError(null);
          }}
          autoFocus
          submitLabel={tSettings("ssh.action.test")}
        />
        {profileSaveError ? <InlineAlert tone="danger">{profileSaveError}</InlineAlert> : null}
        {fingerprintDialog}
      </div>
    );
  }

  const profileErrorLine = profileError ? (
    <FieldError id={profileErrorId} message={profileError} />
  ) : null;

  if (profiles.length === 0) {
    return (
      <div ref={profileRef} className="space-y-1">
        <div
          className={`space-y-3 rounded-md border bg-surface-elevated px-3 py-3 ${
            profileError ? "border-danger" : "border-line"
          }`}
        >
          <div className="text-caption text-fg-muted">{tSettings("ssh.empty")}</div>
          <button
            type="button"
            onClick={() => onAddingProfileChange(true)}
            className="rounded-md bg-brand px-3 py-1.5 text-body text-on-accent transition-colors hover:bg-brand-active"
          >
            {tSettings("ssh.action.add")}
          </button>
        </div>
        {profileErrorLine}
      </div>
    );
  }

  const currentProfile = profiles.find((p) => p.id === profileId);
  return (
    <>
      <div ref={profileRef} className="space-y-1">
        <span className="text-caption text-fg-subtle">{t("sidebar.remoteProfileLabel")}</span>
        <div className="flex items-center gap-2">
          <select
            value={profileId ?? ""}
            disabled={saving}
            onChange={(e) => onProfileChange(e.currentTarget.value || null)}
            aria-invalid={profileError ? true : undefined}
            aria-describedby={profileError ? profileErrorId : undefined}
            className={`${FIELD_SELECT_CLASS} ${profileError ? FIELD_INVALID_CLASS : ""}`}
          >
            <option value="">{t("sidebar.remoteProfilePlaceholder")}</option>
            {profiles.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name} ({p.username}@{p.host}:{p.port})
              </option>
            ))}
          </select>
          <button
            type="button"
            onClick={() => onAddingProfileChange(true)}
            className="shrink-0 rounded-md px-3 py-2 text-caption text-info transition-colors hover:bg-info-soft"
          >
            {tSettings("ssh.action.add")}
          </button>
        </div>
        {profileErrorLine}
      </div>
      {profileId && (
        <div ref={remotePathRef} className="space-y-1">
          <span className="text-caption text-fg-subtle">{t("sidebar.remotePathLabel")}</span>
          <RemoteDirBrowser
            profileId={profileId}
            path={remotePath}
            onPathChange={(next) => onRemotePathChange(next, currentProfile)}
          />
          {remotePathError ? <FieldError id={remotePathErrorId} message={remotePathError} /> : null}
        </div>
      )}
    </>
  );
}
