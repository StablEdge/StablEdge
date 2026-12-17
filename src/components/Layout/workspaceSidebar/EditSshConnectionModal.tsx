import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Loader2 } from "../../../shared/ui/icons";
import type { SshProfileSaveRequest } from "../../../generated/commands";
import { useSshProfileStore } from "../../../stores/sshProfileStore";
import { InlineAlert } from "../../../shared/ui/InlineAlert";
import { ModalShell } from "../../../shared/ui/ModalShell";
import { SshProfileForm } from "../../../features/ssh-profile/SshProfileForm";

/**
 * 从侧栏远程项目直接编辑其绑定的 SSH 连接（与设置页「远程」同一份 profile）。
 * 保存后宿主作废旧会话，下次访问按新参数重连；同一连接被多个项目共用时一起生效。
 */
export function EditSshConnectionModal({
  profileId,
  onClose,
}: {
  profileId: string;
  onClose: () => void;
}) {
  const { t } = useTranslation("settings");
  const { t: tw } = useTranslation("workspace");
  const profiles = useSshProfileStore((s) => s.profiles);
  const loaded = useSshProfileStore((s) => s.loaded);
  const load = useSshProfileStore((s) => s.load);
  const save = useSshProfileStore((s) => s.save);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    void load();
  }, [load]);

  const profile = profiles.find((p) => p.id === profileId) ?? null;

  const handleSubmit = async (request: SshProfileSaveRequest) => {
    setSaving(true);
    setError(null);
    const saved = await save(request);
    setSaving(false);
    if (saved) onClose();
    else setError(t("ssh.result.saveFailed"));
  };

  return (
    <ModalShell title={t("ssh.form.editTitle")} onClose={onClose}>
      {profile ? (
        <>
          {error && <InlineAlert tone="danger">{error}</InlineAlert>}
          <SshProfileForm
            initial={profile}
            saving={saving}
            onSubmit={(request) => void handleSubmit(request)}
            onCancel={onClose}
            autoFocus
          />
        </>
      ) : loaded ? (
        <p className="py-4 text-body text-fg-muted">{tw("sidebar.sshConnectionMissing")}</p>
      ) : (
        <div className="flex items-center gap-2 py-4 text-caption text-fg-subtle">
          <Loader2 size={14} className="animate-spin" /> {t("ssh.loading")}
        </div>
      )}
    </ModalShell>
  );
}
