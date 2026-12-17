import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { RemotePermission } from "../../generated/commands";
import { Switch } from "../../shared/ui/Switch";
import { DetailBox, DetailRow, type DetailTabProps } from "./AccountDetailParts";
import { ConnectionModelField } from "./ConnectionModelField";
import { RemoteControlConfirm } from "./RemoteControlConfirm";
import {
  REMOTE_PERMISSIONS,
  REMOTE_PERMISSION_I18N,
  resolveRemotePermission,
} from "./remotePermission";
import {
  RC_CHOICE_CLASS,
  RC_CHOICE_IDLE_CLASS,
  RC_CHOICE_ON_CLASS,
  RC_CHOICE_RISK_ON_CLASS,
} from "./remoteControlStyles";

/**
 * 详情「Agent 行为」：对话模型、权限档（三选一，「完全操作」红色并要二次确认，取消就回到原档，H8）、
 * 允许把文件发回来（与权限档是两个独立开关）。
 */
export function AccountDetailAgentTab({ account, busy, patch }: DetailTabProps) {
  const { t } = useTranslation("kb");
  const current = resolveRemotePermission(account.permission);
  const [confirmFull, setConfirmFull] = useState(false);
  const choose = (permission: RemotePermission) => {
    if (permission === current) return;
    if (permission === "full") setConfirmFull(true);
    else void patch({ permission });
  };
  return (
    <div className="space-y-3">
      <DetailBox>
        <ConnectionModelField
          value={account.model_key}
          disabled={busy}
          hintAsIcon
          onChange={(modelKey) => void patch({ model_key: modelKey })}
        />
      </DetailBox>
      <DetailBox title={t("channel.permission.label")}>
        <div role="radiogroup" aria-label={t("channel.permission.label")} className="grid gap-1.5">
          {REMOTE_PERMISSIONS.map((permission) => {
            const on = permission === current;
            const risk = permission === "full";
            const key = REMOTE_PERMISSION_I18N[permission];
            return (
              <label
                key={permission}
                className={`${RC_CHOICE_CLASS} ${
                  on ? (risk ? RC_CHOICE_RISK_ON_CLASS : RC_CHOICE_ON_CLASS) : RC_CHOICE_IDLE_CLASS
                }`}
              >
                <input
                  type="radio"
                  name={`permission-${account.account_id}`}
                  checked={on}
                  disabled={busy}
                  onChange={() => choose(permission)}
                  className="mt-0.5"
                />
                <span className="min-w-0">
                  <span
                    className={`block text-body font-medium ${risk ? "text-danger" : "text-fg"}`}
                  >
                    {t(`channel.permission.${key}`)}
                  </span>
                  <span className="block text-caption text-fg-muted">
                    {t(`channel.permission.${key}Hint`)}
                  </span>
                </span>
              </label>
            );
          })}
        </div>
      </DetailBox>
      <DetailBox>
        {/* 与权限档分开的一个开关：权限档管"能不能改这台机器"，这一个管反方向的外流。
            只读档也读得到整个工作区，所以它不能跟着权限档一起放开。 */}
        <DetailRow
          title={t("channel.remoteControl.sendFilesLabel")}
          hint={t("channel.remoteControl.sendFilesHint")}
        >
          <Switch
            checked={account.allow_send_files ?? false}
            disabled={busy}
            onChange={(allow) => void patch({ allow_send_files: allow })}
            ariaLabel={t("channel.remoteControl.sendFilesLabel")}
          />
        </DetailRow>
      </DetailBox>
      {confirmFull && (
        <RemoteControlConfirm
          danger
          title={t("channel.detail.fullConfirmTitle")}
          body={
            <>
              <p>{t("channel.permission.fullHint")}</p>
              <p className="text-caption text-fg-muted">{t("channel.permission.hint")}</p>
            </>
          }
          confirmLabel={t("channel.detail.fullConfirmOk")}
          onCancel={() => setConfirmFull(false)}
          onConfirm={() => {
            setConfirmFull(false);
            void patch({ permission: "full" });
          }}
        />
      )}
    </div>
  );
}
