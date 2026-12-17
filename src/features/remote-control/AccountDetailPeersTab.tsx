import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Trash2 } from "../../shared/ui/icons";
import type { PeerApproval, PendingPeer, WorkspaceInfo } from "../../generated/commands";
import { isWorkspaceArchived } from "../../entities/workspace/visibleWorkspaces";
import { formatDateTime, getLocale } from "../../i18n";
import { SettingsDropdown } from "../settings/ui/SettingsRows";
import { DetailBox, type DetailTabProps } from "./AccountDetailParts";
import { chatScopeView } from "./channelCatalog";
import { ManualSessionInput } from "./ManualSessionInput";
import {
  CHAT_BUTTON_GHOST_CLASS,
  CHAT_BUTTON_PRIMARY_CLASS,
  RC_BADGE_WAIT_CLASS,
  RC_CHOICE_CLASS,
  RC_CHOICE_IDLE_CLASS,
  RC_CHOICE_ON_CLASS,
  RC_DANGER_SOLID_BUTTON_CLASS,
  RC_INPUT_CLASS,
  RC_ROW_CLASS,
} from "./remoteControlStyles";

const APPROVALS: Array<{ value: PeerApproval; label: string; hint: string }> = [
  {
    value: "manual",
    label: "channel.remoteControl.peerApprovalManual",
    hint: "channel.detail.approvalManualHint",
  },
  {
    value: "auto",
    label: "channel.remoteControl.peerApprovalAuto",
    hint: "channel.detail.approvalAutoHint",
  },
];

/**
 * 详情「谁能对话」：放行方式（单选，最上面）→ 这个账号自己的待放行列表（放行 / 拒绝）→
 * 已放行会话（改名失焦保存、绑定项目、移除要在行内确认，H7）→ 手动添加（飞书群聊 ID）。
 * Webhook 这一页叫「发送目标」，没有放行方式。
 */
export function AccountDetailPeersTab({
  account,
  entry,
  busy,
  patch,
  pending,
  workspaces,
  onApprove,
  onIgnore,
}: DetailTabProps & {
  pending: PendingPeer[];
  workspaces: WorkspaceInfo[];
  onApprove: (peer: PendingPeer) => void;
  onIgnore: (peer: PendingPeer) => void;
}) {
  const { t } = useTranslation("kb");
  const [removing, setRemoving] = useState<string | null>(null);
  const scope = chatScopeView(entry);
  const webhook = entry?.direction === "sendOnly";
  const sessions = account.outbound_peer_allowlist ?? [];
  const approval = account.peer_approval ?? "auto";
  const locale = getLocale();
  // 已归档项目不再供选；已有会话绑着的保留，否则下拉显示不出当前绑定。
  const bound = new Set(sessions.map((session) => session.workspace_uuid));
  const projectOptions = [
    { value: "", label: t("channel.remoteControl.projectNone") },
    ...workspaces
      .filter((workspace) => !isWorkspaceArchived(workspace) || bound.has(workspace.uuid))
      .map((workspace) => ({
        value: workspace.uuid,
        label:
          workspace.kind === "composite"
            ? `${workspace.name} · ${t("channel.remoteControl.projectComposite")}`
            : workspace.name,
      })),
  ];
  const updateSessions = (next: typeof sessions) => patch({ outbound_peer_allowlist: next });

  return (
    <div className="space-y-3">
      {!webhook && (
        <DetailBox title={t("channel.remoteControl.peerApprovalTitle")}>
          <div
            role="radiogroup"
            aria-label={t("channel.remoteControl.peerApprovalTitle")}
            className="grid gap-1.5"
          >
            {APPROVALS.map((item) => {
              const on = approval === item.value;
              return (
                <label
                  key={item.value}
                  className={`${RC_CHOICE_CLASS} ${on ? RC_CHOICE_ON_CLASS : RC_CHOICE_IDLE_CLASS}`}
                >
                  <input
                    type="radio"
                    name={`approval-${account.account_id}`}
                    checked={on}
                    disabled={busy}
                    onChange={() => void patch({ peer_approval: item.value })}
                    className="mt-0.5 accent-current text-brand"
                  />
                  <span className="min-w-0">
                    <span className="block text-body font-medium text-fg">{t(item.label)}</span>
                    <span className="block text-caption text-fg-muted">{t(item.hint)}</span>
                  </span>
                </label>
              );
            })}
          </div>
        </DetailBox>
      )}

      {pending.length > 0 && (
        <DetailBox
          title={
            <>
              {t("channel.pendingTitle")}
              <span className={RC_BADGE_WAIT_CLASS}>{pending.length}</span>
            </>
          }
        >
          <ul className="grid gap-1.5" aria-label={t("channel.pendingTitle")}>
            {pending.map((peer) => (
              <li key={peer.peer_id} className={RC_ROW_CLASS}>
                <div className="min-w-0 flex-1">
                  <p className="truncate font-mono text-caption text-fg">{peer.peer_id}</p>
                  <p className="text-micro text-fg-muted">
                    {t(`channel.peerType.${peer.peer_type || "unknown"}`)} ·{" "}
                    {t("channel.detail.attempts", { count: peer.attempts })}
                  </p>
                </div>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => onIgnore(peer)}
                  className={CHAT_BUTTON_GHOST_CLASS}
                >
                  {t("channel.detail.deny")}
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => onApprove(peer)}
                  className={CHAT_BUTTON_PRIMARY_CLASS}
                >
                  {t("channel.detail.allow")}
                </button>
              </li>
            ))}
          </ul>
        </DetailBox>
      )}

      <DetailBox
        title={t(webhook ? "channel.detail.targetsTitle" : scope.sessionsTitleKey)}
        aside={t("channel.detail.sessionTotal", { count: sessions.length })}
      >
        {sessions.length === 0 ? (
          <p className="text-caption text-fg-muted">
            {t(webhook ? "channel.detail.targetsEmpty" : "channel.remoteControl.sessionsEmpty")}
          </p>
        ) : (
          <ul className="grid gap-1.5">
            {sessions.map((session) => (
              <li key={session.peer_id} className={`${RC_ROW_CLASS} flex-wrap`}>
                <div className="min-w-0 flex-1">
                  {/* 不受控 + onBlur 提交，避免每敲一个字符就写一次配置盘（L2：保存后底部闪「已保存」）。 */}
                  <input
                    type="text"
                    defaultValue={session.label ?? ""}
                    disabled={busy}
                    aria-label={t("channel.remoteControl.sessionName")}
                    placeholder={t("channel.remoteControl.sessionNamePlaceholder")}
                    onBlur={(event) => {
                      const next = event.target.value.trim();
                      if (next === (session.label ?? "")) return;
                      void updateSessions(
                        sessions.map((item) =>
                          item.peer_id === session.peer_id
                            ? { ...item, label: next || null }
                            : item,
                        ),
                      );
                    }}
                    className={RC_INPUT_CLASS}
                  />
                  <p className="mt-1 flex flex-wrap gap-x-2 text-micro text-fg-subtle">
                    {!scope.dmOnly && (
                      <span data-selectable="true" className="break-all font-mono">
                        {session.peer_id}
                      </span>
                    )}
                    {session.auto_approved_at != null && (
                      <span>
                        {t("channel.remoteControl.autoApprovedAt", {
                          time: formatDateTime(session.auto_approved_at, locale),
                        })}
                      </span>
                    )}
                  </p>
                </div>
                <div className="w-44 shrink-0">
                  <SettingsDropdown
                    value={session.workspace_uuid ?? ""}
                    disabled={busy}
                    ariaLabel={t("channel.remoteControl.bindProject")}
                    options={projectOptions}
                    onChange={(value) =>
                      void updateSessions(
                        sessions.map((item) =>
                          item.peer_id === session.peer_id
                            ? { ...item, workspace_uuid: value || null }
                            : item,
                        ),
                      )
                    }
                  />
                </div>
                <button
                  type="button"
                  disabled={busy}
                  aria-label={t("channel.remoteControl.removeSession")}
                  title={t("channel.remoteControl.removeSession")}
                  onClick={() => setRemoving(session.peer_id)}
                  className="shrink-0 rounded-chat-tag p-1.5 text-fg-muted transition-colors hover:bg-chat-hover hover:text-danger"
                >
                  <Trash2 size={14} />
                </button>
                {removing === session.peer_id && (
                  <div
                    role="alertdialog"
                    aria-label={t("channel.detail.removeConfirm")}
                    className="flex w-full items-center gap-2 pt-1.5"
                  >
                    <span className="min-w-0 flex-1 text-caption text-fg-secondary">
                      {t(
                        webhook ? "channel.detail.removeTargetHint" : "channel.detail.removeHint",
                        {
                          name: session.label || session.peer_id,
                        },
                      )}
                    </span>
                    <button
                      type="button"
                      onClick={() => setRemoving(null)}
                      className={CHAT_BUTTON_GHOST_CLASS}
                    >
                      {t("channel.mobile.cancel")}
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => {
                        setRemoving(null);
                        void updateSessions(
                          sessions.filter((item) => item.peer_id !== session.peer_id),
                        );
                      }}
                      className={RC_DANGER_SOLID_BUTTON_CLASS}
                    >
                      {t("channel.mobile.revoke")}
                    </button>
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
        {entry?.manualPeer && !scope.dmOnly && (
          <ManualSessionInput
            kind={entry.kind}
            pattern={entry.manualPeer.pattern}
            existing={sessions.map((session) => session.peer_id)}
            busy={busy}
            onAdd={(peerId) =>
              void updateSessions([
                ...sessions,
                { peer_id: peerId, label: null, workspace_uuid: null },
              ])
            }
          />
        )}
      </DetailBox>
    </div>
  );
}
