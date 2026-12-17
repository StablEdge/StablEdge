import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { CheckCircle2, Pencil, PlugZap, Plus, XCircle } from "../../../../shared/ui/icons";
import { RingSpinner } from "../../../../shared/ui/RingSpinner";
import type { SshProfileInfo, SshProfileSaveRequest } from "../../../../generated/commands";
import { SSH_AUTH_METHOD, useSshProfileStore } from "../../../../stores/sshProfileStore";
import { HostFingerprintDialog } from "../../../../shared/ui/HostFingerprintDialog";
import { DangerConfirmDialog } from "../../../../shared/ui/DangerConfirmDialog";
import { SettingsSection } from "../../ui/SettingsRows";
import { SETTINGS_DANGER_BUTTON_CLASS } from "../../ui/settingsStyles";
import { SshProfileFormModal } from "./SshProfileFormModal";

/**
 * 测试连接的 wire status 值（与宿主 `commands/remote.rs::status` 对齐）。
 * 非 ok 且带指纹的分支按「是否 mismatch」二分，unknown_host 无需单独常量。
 */
const TEST_STATUS_OK = "ok";
const TEST_STATUS_HOST_KEY_MISMATCH = "host_key_mismatch";

/** 测试结果提示条自动消失时间（毫秒）。 */
const RESULT_TOAST_MS = 5000;

interface FingerprintPrompt {
  mode: "unknown" | "mismatch";
  profile: SshProfileInfo;
  fingerprint: string;
  keyType: string | null;
}

/**
 * 设置页「SSH 连接管理」：profile 列表 + 新建/编辑弹窗 + 测试连接 +
 * TOFU 指纹确认。凭据永不回显（`has_secret` 仅指示已配置）。
 *
 * 测试连接三分支：`ok` 直接提示成功；`unknown_host` 弹指纹确认，信任后
 * 自动重测；`host_key_mismatch` 弹红色告警，用户显式确认才覆盖旧指纹。
 */
export function SshProfileSection() {
  const { t } = useTranslation("settings");
  const profiles = useSshProfileStore((s) => s.profiles);
  const loading = useSshProfileStore((s) => s.loading);
  const load = useSshProfileStore((s) => s.load);
  const save = useSshProfileStore((s) => s.save);
  const remove = useSshProfileStore((s) => s.remove);
  const test = useSshProfileStore((s) => s.test);
  const trustHost = useSshProfileStore((s) => s.trustHost);

  const [editing, setEditing] = useState<SshProfileInfo | null>(null);
  const [formOpen, setFormOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState<SshProfileInfo | null>(null);
  const [removing, setRemoving] = useState(false);
  const [testingId, setTestingId] = useState<string | null>(null);
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);
  const [prompt, setPrompt] = useState<FingerprintPrompt | null>(null);
  const [trusting, setTrusting] = useState(false);

  useEffect(() => {
    void load();
  }, [load]);

  const showResult = (ok: boolean, text: string) => {
    setResult({ ok, text });
    setTimeout(() => setResult(null), RESULT_TOAST_MS);
  };

  const handleSubmit = async (request: SshProfileSaveRequest) => {
    setSaving(true);
    const saved = await save(request);
    setSaving(false);
    if (saved) {
      setFormOpen(false);
      setEditing(null);
    } else {
      showResult(false, t("ssh.result.saveFailed"));
    }
  };

  const runTest = async (profile: SshProfileInfo) => {
    setTestingId(profile.id);
    try {
      const outcome = await test(profile.id);
      if (outcome.status === TEST_STATUS_OK) {
        showResult(true, t("ssh.result.testOk", { name: profile.name }));
      } else if (outcome.fingerprint) {
        setPrompt({
          mode: outcome.status === TEST_STATUS_HOST_KEY_MISMATCH ? "mismatch" : "unknown",
          profile,
          fingerprint: outcome.fingerprint,
          keyType: outcome.key_type,
        });
      } else {
        // unknown_host / mismatch 但宿主未携带指纹：按失败兜底提示。
        showResult(false, outcome.message ?? t("ssh.result.testFailed", { error: outcome.status }));
      }
    } catch (e) {
      showResult(false, t("ssh.result.testFailed", { error: String(e) }));
    } finally {
      setTestingId(null);
    }
  };

  const handleTrust = async () => {
    if (!prompt) return;
    setTrusting(true);
    const ok = await trustHost(
      prompt.profile.host,
      prompt.profile.port,
      prompt.fingerprint,
      prompt.keyType ?? "",
    );
    setTrusting(false);
    const trusted = prompt.profile;
    setPrompt(null);
    if (ok) {
      // 信任写入后立即重测，一次操作走完「确认指纹 → 建连成功」闭环。
      void runTest(trusted);
    } else {
      showResult(false, t("ssh.result.trustFailed"));
    }
  };

  const handleDelete = async () => {
    if (!deleting) return;
    setRemoving(true);
    const ok = await remove(deleting.id);
    setRemoving(false);
    setDeleting(null);
    if (!ok) showResult(false, t("ssh.result.deleteFailed"));
  };

  return (
    // 页名已是「SSH 服务器」，不挂同名小节标题（12-01）。
    <SettingsSection description={t("ssh.desc")}>
      {loading && profiles.length === 0 ? (
        <div className="flex items-center gap-2 px-4 py-3.5 text-caption text-fg-subtle">
          <RingSpinner size={14} /> {t("ssh.loading")}
        </div>
      ) : profiles.length === 0 ? (
        <div className="px-4 py-3.5 text-caption text-fg-subtle">{t("ssh.empty")}</div>
      ) : (
        profiles.map((profile) => (
          <div key={profile.id} className="flex items-center justify-between gap-4 px-4 py-3">
            <div className="min-w-0 flex-1">
              <div className="truncate text-body font-medium text-fg">{profile.name}</div>
              <div className="truncate text-caption text-fg-muted">
                {profile.username}@{profile.host}:{profile.port}
                {" · "}
                {profile.auth_method === SSH_AUTH_METHOD.KEY
                  ? t("ssh.form.authKey")
                  : t("ssh.form.authPassword")}
              </div>
            </div>
            <div className="flex shrink-0 items-center gap-1">
              <button
                type="button"
                title={t("ssh.action.test")}
                aria-label={t("ssh.action.test")}
                onClick={() => void runTest(profile)}
                disabled={testingId !== null}
                className="rounded-chat-control p-1.5 text-fg-muted transition-colors hover:bg-chat-hover hover:text-fg-secondary disabled:cursor-not-allowed disabled:opacity-50"
              >
                {testingId === profile.id ? <RingSpinner size={14} /> : <PlugZap size={14} />}
              </button>
              <button
                type="button"
                title={t("ssh.action.edit")}
                aria-label={t("ssh.action.edit")}
                onClick={() => {
                  setEditing(profile);
                  setFormOpen(true);
                }}
                className="rounded-md p-1.5 text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg"
              >
                <Pencil size={14} />
              </button>
              <button
                type="button"
                onClick={() => setDeleting(profile)}
                className={`${SETTINGS_DANGER_BUTTON_CLASS} ml-1`}
              >
                {t("ssh.action.delete")}
              </button>
            </div>
          </div>
        ))
      )}

      {result && (
        <div
          className={`flex items-center gap-2 px-4 py-2 text-caption ${
            result.ok ? "text-success" : "text-danger"
          }`}
        >
          {result.ok ? <CheckCircle2 size={14} /> : <XCircle size={14} />}
          <span className="min-w-0 break-all">{result.text}</span>
        </div>
      )}

      <div className="px-4 py-3">
        <button
          type="button"
          onClick={() => {
            setEditing(null);
            setFormOpen(true);
          }}
          className="flex items-center gap-1 rounded-chat-control px-2 py-1 text-body text-brand transition-colors hover:bg-chat-hover hover:text-brand-hover"
        >
          <Plus size={14} /> {t("ssh.action.add")}
        </button>
      </div>

      {formOpen && (
        <SshProfileFormModal
          initial={editing}
          saving={saving}
          onSubmit={(request) => void handleSubmit(request)}
          onCancel={() => {
            setFormOpen(false);
            setEditing(null);
          }}
        />
      )}

      {deleting && (
        <DangerConfirmDialog
          title={t("ssh.deleteConfirm.title")}
          body={t("ssh.deleteConfirm.body", { name: deleting.name })}
          unaffected={t("ssh.deleteConfirm.unaffected")}
          confirmLabel={t("ssh.action.delete")}
          busy={removing}
          onConfirm={() => void handleDelete()}
          onCancel={() => setDeleting(null)}
        />
      )}

      {prompt && (
        <HostFingerprintDialog
          mode={prompt.mode}
          host={prompt.profile.host}
          port={prompt.profile.port}
          fingerprint={prompt.fingerprint}
          keyType={prompt.keyType}
          confirming={trusting}
          onTrust={() => void handleTrust()}
          onCancel={() => setPrompt(null)}
        />
      )}
    </SettingsSection>
  );
}
