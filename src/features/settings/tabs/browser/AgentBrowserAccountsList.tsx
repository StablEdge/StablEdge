import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Trash2 } from "../../../../shared/ui/icons";
import { ConfirmModal } from "../../../../components/Layout/projectFiles/ConfirmModal";
import type { BrowserCredentialSummary } from "../../../../generated/commands";
import { RingSpinner } from "../../../../shared/ui/RingSpinner";
import { invokeCmd } from "../../../../platform/invoke";
import { CMD } from "../../../../platform/commands";
import { requireAccountScopeToken } from "../../../../platform/accountScope";
import { logger } from "../../../../platform/log";
import { SETTINGS_SECTION, useSettingsChanged } from "../../useSettingsChanged";

/**
 * agent 自有账号（保管箱 `owner = agent`）只读列表 + 删除。与用户保管箱
 * （`BrowserCredentialSection` / `browserCredentialStore`）分开读取，互不可见；
 * 录入入口只有聊天里的 `ask_user(input_kind="credential")` 卡与注册流程，
 * 设置页不提供新增表单。
 */
export function AgentBrowserAccountsList() {
  const { t } = useTranslation("settings");
  const [accounts, setAccounts] = useState<BrowserCredentialSummary[] | null>(null);
  const [pendingRemove, setPendingRemove] = useState<string | null>(null);
  const [removing, setRemoving] = useState(false);

  const load = useCallback(async () => {
    try {
      setAccounts(await invokeCmd(CMD.BROWSER_CREDENTIAL_LIST, { owner: "agent" }));
    } catch (e) {
      logger.error(`加载 agent 账号列表失败: ${String(e)}`);
      setAccounts([]);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);
  // 保管箱在别处（终端、手机卡片）增删了条目（settings_changed{section: "browser"}）：重读。
  useSettingsChanged([SETTINGS_SECTION.BROWSER], () => void load());

  const remove = async (id: string) => {
    try {
      await invokeCmd(CMD.BROWSER_CREDENTIAL_DELETE, {
        id,
        scopeToken: requireAccountScopeToken(),
      });
      setAccounts((prev) => (prev ?? []).filter((c) => c.id !== id));
    } catch (e) {
      logger.error(`删除 agent 账号失败: ${String(e)}`);
    }
  };

  const confirmRemove = async () => {
    if (!pendingRemove) return;
    setRemoving(true);
    try {
      await remove(pendingRemove);
    } finally {
      setRemoving(false);
      setPendingRemove(null);
    }
  };

  return (
    <div data-testid="agent-browser-accounts">
      <div className="px-4 pt-3 pb-1">
        <div className="text-body font-medium text-fg">{t("browser.agent.accounts.title")}</div>
        <div className="text-caption text-fg-muted">{t("browser.agent.accounts.desc")}</div>
      </div>
      {accounts === null ? (
        <div className="flex items-center gap-2 px-4 py-3 text-caption text-fg-subtle">
          <RingSpinner size={14} /> {t("browser.agent.accounts.loading")}
        </div>
      ) : accounts.length === 0 ? (
        <div className="px-4 py-3 text-caption text-fg-subtle">
          {t("browser.agent.accounts.empty")}
        </div>
      ) : (
        accounts.map((cred) => (
          <div key={cred.id} className="flex items-center justify-between gap-4 px-4 py-2.5">
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2">
                <span className="truncate text-body font-medium text-fg">{cred.domain}</span>
                <span
                  className={`shrink-0 rounded-chat-tag px-1.5 py-0.5 text-caption ${
                    cred.verified ? "bg-chat-inset text-fg-muted" : "bg-warning-soft text-warning"
                  }`}
                >
                  {cred.verified
                    ? t("browser.agent.accounts.verified")
                    : t("browser.agent.accounts.unverified")}
                </span>
              </div>
              <div className="truncate text-caption text-fg-muted">{cred.username}</div>
            </div>
            <button
              type="button"
              title={t("browser.agent.accounts.remove")}
              aria-label={t("browser.agent.accounts.remove")}
              onClick={() => setPendingRemove(cred.id)}
              className="shrink-0 rounded-md p-1.5 text-fg-muted transition-colors hover:bg-chat-hover hover:text-danger"
            >
              <Trash2 size={14} />
            </button>
          </div>
        ))
      )}
      {pendingRemove && (
        <ConfirmModal
          title={t("browser.agent.accounts.removeConfirm.title")}
          message={t("browser.agent.accounts.removeConfirm.message")}
          confirmLabel={t("browser.agent.accounts.remove")}
          confirming={removing}
          onConfirm={() => void confirmRemove()}
          onCancel={() => setPendingRemove(null)}
        />
      )}
    </div>
  );
}
