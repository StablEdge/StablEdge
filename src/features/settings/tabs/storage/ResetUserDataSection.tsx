import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Trash2 } from "../../../../shared/ui/icons";
import { RingSpinner } from "../../../../shared/ui/RingSpinner";
import type { StorageResetPlan } from "../../../../generated/commands";
import {
  requireAccountScopeToken,
  type AccountScopeToken,
} from "../../../../platform/accountScope";
import { CMD } from "../../../../platform/commands";
import { ERROR_CODE } from "../../../../platform/errorCodes";
import { CommandError, invokeCmd } from "../../../../platform/invoke";
import { clearCurrentAccountScopedStorage } from "../../../../platform/scopedStorage";
import { STORAGE_KEY } from "../../../../platform/storage";
import {
  AppModal,
  AppModalBody,
  AppModalFooter,
  AppModalHeader,
} from "../../../../shared/ui/AppModal";
import {
  DANGER_CANCEL_BUTTON_CLASS,
  DANGER_CONFIRM_BUTTON_CLASS,
  DANGER_ICON_TILE_CLASS,
  DANGER_TITLE_ICON_SIZE,
} from "../../../../shared/ui/dangerConfirmConstants";
import { InlineAlert } from "../../../../shared/ui/InlineAlert";
import { SettingsActionButton, SettingsControlRow, SettingsSection } from "../../ui/SettingsRows";
import { SETTINGS_DANGER_SLOT_BUTTON_CLASS } from "../../ui/settingsStyles";
import { ExtAuditResetNotice, ExtCliKeptNote } from "./ExtAuditResetNotice";

const CONFIRM_PHRASE = "RESET-USER-DATA";

type ScopedPlan = {
  plan: StorageResetPlan;
  scopeToken: AccountScopeToken;
};

/** 停机之后的失败或重启失败：账号运行时已不可用，只能引导用户重启应用。 */
type RestartRequired = "interrupted" | "partial" | "relaunchFailed";

function restartRequiredFor(cause: unknown): RestartRequired | null {
  if (!CommandError.is(cause)) return null;
  if (cause.code === ERROR_CODE.STORAGE_RESET_PARTIAL) return "partial";
  if (cause.code === ERROR_CODE.STORAGE_RESET_INTERRUPTED) return "interrupted";
  return null;
}

export function ResetUserDataSection() {
  const { t } = useTranslation("settings");
  const [scopedPlan, setScopedPlan] = useState<ScopedPlan | null>(null);
  const [confirmPhrase, setConfirmPhrase] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [restartRequired, setRestartRequired] = useState<RestartRequired | null>(null);

  const preview = async () => {
    setLoading(true);
    setError(null);
    try {
      const scopeToken = requireAccountScopeToken();
      const plan = await invokeCmd(CMD.STORAGE_RESET_PREVIEW, { scopeToken });
      setScopedPlan({ plan, scopeToken });
      setConfirmPhrase("");
    } catch (cause) {
      setError(String(cause));
    } finally {
      setLoading(false);
    }
  };

  const relaunch = async () => {
    try {
      await invokeCmd(CMD.APP_RELAUNCH);
    } catch {
      setRestartRequired("relaunchFailed");
    }
  };

  const execute = async () => {
    if (!scopedPlan || confirmPhrase !== CONFIRM_PHRASE) return;
    setLoading(true);
    setError(null);
    try {
      const report = await invokeCmd(CMD.STORAGE_RESET_CURRENT_USER_DATA, {
        confirmPhrase,
        expectedPlanHash: scopedPlan.plan.planHash,
        scopeToken: scopedPlan.scopeToken,
      });
      clearCurrentAccountScopedStorage(scopedPlan.scopeToken);
      for (const key of report.localstorage_keys_to_clear) globalThis.localStorage?.removeItem(key);
      await relaunch();
    } catch (cause) {
      const required = restartRequiredFor(cause);
      if (required === "partial") {
        // 凭据已失效但磁盘数据仍在：只清登录标志，保留账号前端状态供重新登录后使用。
        globalThis.localStorage?.removeItem(STORAGE_KEY.SE_AUTH);
        globalThis.localStorage?.removeItem(STORAGE_KEY.SE_AUTH_TOKEN);
      }
      if (required) setRestartRequired(required);
      setError(String(cause));
    } finally {
      setLoading(false);
    }
  };

  const locked = loading || restartRequired !== null;

  return (
    <>
      {/* 12-01：小节标题、行标题、按钮原来三层说同一件事；只留行「永久删除当前账号数据」和一句说明。
          storage.reset.title 仍登记在设置搜索里。 */}
      <SettingsSection>
        <SettingsControlRow
          title={t("storage.reset.actionTitle")}
          description={t("storage.reset.description")}
        >
          <SettingsActionButton
            className={SETTINGS_DANGER_SLOT_BUTTON_CLASS}
            onClick={() => void preview()}
            disabled={locked}
          >
            {loading ? <RingSpinner size={14} /> : null}
            {t("storage.reset.preview")}
          </SettingsActionButton>
        </SettingsControlRow>
        {error && !scopedPlan ? <InlineAlert tone="danger">{error}</InlineAlert> : null}
      </SettingsSection>

      {scopedPlan ? (
        <AppModal variant="form" onClose={() => !locked && setScopedPlan(null)}>
          {/* L13：外观与统一确认框一致（问句标题、红色图标块、无右上角关闭），确认短语照旧。 */}
          <AppModalHeader
            title={t("storage.reset.dialogQuestion")}
            showClose={false}
            icon={
              <span className={DANGER_ICON_TILE_CLASS}>
                <Trash2 size={DANGER_TITLE_ICON_SIZE} />
              </span>
            }
          />
          <AppModalBody>
            <InlineAlert tone="warning" className="mb-4">
              {t("storage.reset.warning")}
            </InlineAlert>
            <ExtAuditResetNotice />

            <PlanList
              title={t("storage.reset.deleteDomains")}
              // 显示数据实际所在的位置（如 `<user_root>/plugin`），比内部域编号好认；
              // 宿主没给位置时才退回域编号。
              items={scopedPlan.plan.deleteDomains.map((item) => {
                const label = item.location || item.domainId;
                return item.present ? label : t("storage.reset.absent", { id: label });
              })}
            />
            <PlanList
              title={t("storage.reset.frontendDomains")}
              items={scopedPlan.plan.frontendDomainIds}
              emptyLabel={t("storage.reset.none")}
            />
            <PlanList
              title={t("storage.reset.preservedExternal")}
              items={scopedPlan.plan.preservedExternal.flatMap((item) =>
                item.paths.length > 0
                  ? item.paths.map((path) => `${item.domainId}: ${path}`)
                  : [`${item.domainId}: ${item.availability}`],
              )}
            />
            <PlanList
              title={t("storage.reset.manualCleanup")}
              items={scopedPlan.plan.manualCleanupDomainIds}
              emptyLabel={t("storage.reset.none")}
            />
            <p className="mt-4 text-caption text-fg-muted">
              {t("storage.reset.keyringCount", { count: scopedPlan.plan.keyringItemsToClear })}
            </p>
            <ExtCliKeptNote />
            {restartRequired ? null : (
              <label className="mt-4 block text-caption text-fg-muted">
                {t("storage.reset.confirmPrompt", { phrase: CONFIRM_PHRASE })}
                <input
                  value={confirmPhrase}
                  onChange={(event) => setConfirmPhrase(event.target.value)}
                  disabled={loading}
                  autoComplete="off"
                  className="mt-2 w-full rounded-chat-control bg-chat-field px-3 py-2 font-mono text-body text-fg outline-none transition-colors focus:bg-chat-field-focus"
                />
              </label>
            )}
            {restartRequired ? (
              <InlineAlert tone="danger" className="mt-4">
                {t(`storage.reset.restartRequired.${restartRequired}`)}
              </InlineAlert>
            ) : null}
            {error ? (
              <InlineAlert tone="danger" className="mt-4">
                {error}
              </InlineAlert>
            ) : null}
          </AppModalBody>
          <AppModalFooter>
            {restartRequired ? (
              restartRequired === "relaunchFailed" ? null : (
                <button
                  type="button"
                  onClick={() => void relaunch()}
                  className={DANGER_CONFIRM_BUTTON_CLASS}
                >
                  {t("storage.reset.restart")}
                </button>
              )
            ) : (
              <>
                <button
                  type="button"
                  disabled={loading}
                  onClick={() => setScopedPlan(null)}
                  className={DANGER_CANCEL_BUTTON_CLASS}
                >
                  {t("storage.reset.cancel")}
                </button>
                <button
                  type="button"
                  disabled={loading || confirmPhrase !== CONFIRM_PHRASE}
                  onClick={() => void execute()}
                  className={DANGER_CONFIRM_BUTTON_CLASS}
                >
                  {loading ? <RingSpinner size={14} /> : null}
                  {t("storage.reset.execute")}
                </button>
              </>
            )}
          </AppModalFooter>
        </AppModal>
      ) : null}
    </>
  );
}

function PlanList({
  title,
  items,
  emptyLabel = "—",
}: {
  title: string;
  items: string[];
  emptyLabel?: string;
}) {
  return (
    <div className="mb-4">
      <div className="mb-1 text-caption font-medium text-fg">{title}</div>
      {items.length > 0 ? (
        <ul className="max-h-32 space-y-1 overflow-auto rounded-lg bg-surface-subtle p-3 font-mono text-caption text-fg-muted">
          {items.map((item) => (
            <li key={item} className="break-all">
              {item}
            </li>
          ))}
        </ul>
      ) : (
        <div className="text-caption text-fg-subtle">{emptyLabel}</div>
      )}
    </div>
  );
}
