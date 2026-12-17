import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Loader2 } from "../../shared/ui/icons";

import type { SshProfileInfo, SshProfileSaveRequest } from "../../generated/commands";
import { pickFilePath } from "../../platform/dialog";
import {
  FIELD_CONTROL_TRIGGER_AUTO_WIDTH_CLASS,
  FIELD_CONTROL_TRIGGER_CLASS,
} from "../../shared/ui/fieldControlStyles";
import { SSH_AUTH_METHOD } from "../../stores/sshProfileStore";

const DEFAULT_SSH_PORT = 22;
const AUTH_PASSWORD = SSH_AUTH_METHOD.PASSWORD;
const AUTH_KEY = SSH_AUTH_METHOD.KEY;
/** 绝对路径：Windows 盘符 / UNC 前缀，以及 POSIX 根路径。 */
const ABSOLUTE_PATH_PATTERN = /^(?:[a-zA-Z]:[\\/]|\\\\|\/)/;

/**
 * 系统文件对话框只接受绝对路径作为初始位置；`~/.ssh/id_ed25519` 这类占位路径
 * 交给对话框会被当成相对路径落到不可预期的目录，因此直接不传。
 */
function pickerDefaultPath(raw: string): string | undefined {
  const trimmed = raw.trim();
  return ABSOLUTE_PATH_PATTERN.test(trimmed) ? trimmed : undefined;
}

export interface SshProfileFormProps {
  initial: SshProfileInfo | null;
  saving: boolean;
  onSubmit: (request: SshProfileSaveRequest) => void;
  onCancel: () => void;
  autoFocus?: boolean;
  submitLabel?: string;
}

/**
 * SSH 连接配置表单。
 *
 * 凭据为 write-only：编辑既有 profile 时留空表示保留 keyring 中已有值。
 * 组件仅持有本次表单会话的明文，卸载后即释放。
 */
export function SshProfileForm({
  initial,
  saving,
  onSubmit,
  onCancel,
  autoFocus = false,
  submitLabel,
}: SshProfileFormProps) {
  const { t } = useTranslation("settings");
  const [name, setName] = useState(initial?.name ?? "");
  const [host, setHost] = useState(initial?.host ?? "");
  const [port, setPort] = useState(String(initial?.port ?? DEFAULT_SSH_PORT));
  const [username, setUsername] = useState(initial?.username ?? "");
  const [authMethod, setAuthMethod] = useState(initial?.auth_method ?? AUTH_PASSWORD);
  const [privateKeyPath, setPrivateKeyPath] = useState(initial?.private_key_path ?? "");
  const [secret, setSecret] = useState("");

  const parsedPort = Number(port);
  const portValid = Number.isInteger(parsedPort) && parsedPort >= 1 && parsedPort <= 65535;
  const usingKey = authMethod === AUTH_KEY;
  const valid =
    name.trim().length > 0 &&
    host.trim().length > 0 &&
    username.trim().length > 0 &&
    portValid &&
    (!usingKey || privateKeyPath.trim().length > 0);

  const handlePickKeyPath = async () => {
    const selected = await pickFilePath({
      title: t("ssh.form.keyPathDialogTitle"),
      defaultPath: pickerDefaultPath(privateKeyPath),
    });
    if (!selected) return;
    setPrivateKeyPath(selected);
  };

  const handleSubmit = () => {
    if (!valid || saving) return;
    onSubmit({
      id: initial?.id ?? null,
      name: name.trim(),
      host: host.trim(),
      port: parsedPort,
      username: username.trim(),
      auth_method: authMethod,
      private_key_path: usingKey && privateKeyPath.trim() ? privateKeyPath.trim() : null,
      secret: secret || null,
    });
  };

  const secretPlaceholder = usingKey
    ? initial?.has_secret
      ? t("ssh.form.passphraseKeepPlaceholder")
      : t("ssh.form.passphrasePlaceholder")
    : initial?.has_secret
      ? t("ssh.form.passwordKeepPlaceholder")
      : t("ssh.form.passwordPlaceholder");

  return (
    <div className="space-y-2.5">
      <input
        autoFocus={autoFocus}
        value={name}
        onChange={(event) => setName(event.currentTarget.value)}
        placeholder={t("ssh.form.namePlaceholder")}
        className={`w-full ${FIELD_CONTROL_TRIGGER_CLASS}`}
      />
      <div className="grid grid-cols-[minmax(0,1fr)_6rem] gap-2">
        <input
          value={host}
          onChange={(event) => setHost(event.currentTarget.value)}
          placeholder={t("ssh.form.hostPlaceholder")}
          className={FIELD_CONTROL_TRIGGER_CLASS}
        />
        <input
          value={port}
          onChange={(event) => setPort(event.currentTarget.value)}
          placeholder={t("ssh.form.portPlaceholder")}
          className={`${FIELD_CONTROL_TRIGGER_CLASS} ${port && !portValid ? "border-danger" : ""}`}
        />
      </div>
      <input
        value={username}
        onChange={(event) => setUsername(event.currentTarget.value)}
        placeholder={t("ssh.form.usernamePlaceholder")}
        className={`w-full ${FIELD_CONTROL_TRIGGER_CLASS}`}
      />
      <div className="flex gap-2">
        {[AUTH_PASSWORD, AUTH_KEY].map((method) => (
          <button
            key={method}
            type="button"
            onClick={() => setAuthMethod(method)}
            className={`rounded-md px-3 py-1.5 text-body transition-colors ${
              authMethod === method
                ? "bg-brand-500 text-on-accent"
                : "bg-surface-hover text-fg-muted hover:text-fg"
            }`}
          >
            {method === AUTH_PASSWORD ? t("ssh.form.authPassword") : t("ssh.form.authKey")}
          </button>
        ))}
      </div>
      {usingKey ? (
        // 路径框独占一行，「选择文件…」放在下面：长路径（带用户名、多级目录）不被按钮挤掉。
        <div className="space-y-1.5">
          <input
            value={privateKeyPath}
            onChange={(event) => setPrivateKeyPath(event.currentTarget.value)}
            placeholder={t("ssh.form.keyPathPlaceholder")}
            spellCheck={false}
            className={`w-full ${FIELD_CONTROL_TRIGGER_CLASS}`}
          />
          <button
            type="button"
            onClick={() => void handlePickKeyPath()}
            title={t("ssh.form.keyPathDialogTitle")}
            className={FIELD_CONTROL_TRIGGER_AUTO_WIDTH_CLASS}
          >
            {t("ssh.form.keyPathBrowse")}
          </button>
        </div>
      ) : null}
      <input
        type="password"
        value={secret}
        onChange={(event) => setSecret(event.currentTarget.value)}
        placeholder={secretPlaceholder}
        className={`w-full ${FIELD_CONTROL_TRIGGER_CLASS}`}
      />
      <p className="text-caption text-fg-subtle">{t("ssh.form.secretHint")}</p>
      <div className="flex justify-end gap-2 pt-1">
        <button
          type="button"
          onClick={onCancel}
          className="rounded-md px-3 py-1.5 text-body text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg"
        >
          {t("ssh.form.cancel")}
        </button>
        <button
          type="button"
          onClick={handleSubmit}
          disabled={!valid || saving}
          className="flex items-center gap-1 rounded-md bg-brand-500 px-3 py-1.5 text-body text-on-accent transition-colors hover:bg-brand-600 disabled:cursor-not-allowed disabled:opacity-50"
        >
          {saving ? (
            <Loader2 size={14} className="animate-spin" />
          ) : (
            (submitLabel ?? t("ssh.form.save"))
          )}
        </button>
      </div>
    </div>
  );
}
