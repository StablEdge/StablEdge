import { useTranslation } from "react-i18next";
import type { SshProfileInfo, SshProfileSaveRequest } from "../../../../generated/commands";
import { ModalShell } from "../../../../shared/ui/ModalShell";
import { SshProfileForm } from "../../../ssh-profile/SshProfileForm";

/**
 * SSH 连接配置新建 / 编辑表单弹窗。
 *
 * 凭据（密码 / passphrase）为 write-only：编辑既有 profile 时留空表示
 * 「保留 keyring 中既有凭据不动」（提交 `secret: null`），有输入才覆盖。
 * 提交后表单即销毁，前端 state 不保留明文。
 */
export function SshProfileFormModal({
  initial,
  saving,
  onSubmit,
  onCancel,
}: {
  /** 编辑时传入既有 profile；新建为 null。 */
  initial: SshProfileInfo | null;
  saving: boolean;
  onSubmit: (request: SshProfileSaveRequest) => void;
  onCancel: () => void;
}) {
  const { t } = useTranslation("settings");

  return (
    <ModalShell
      title={initial ? t("ssh.form.editTitle") : t("ssh.form.addTitle")}
      onClose={onCancel}
      maxWidthClass="max-w-xl"
    >
      <SshProfileForm
        initial={initial}
        saving={saving}
        onSubmit={onSubmit}
        onCancel={onCancel}
        autoFocus
      />
    </ModalShell>
  );
}
