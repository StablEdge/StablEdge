import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Check } from "../../shared/ui/icons";
import type { ConnectorAccountConfig, PendingPeer, WorkspaceInfo } from "../../generated/commands";
import { AppModal, AppModalBody, AppModalHeader } from "../../shared/ui/AppModal";
import { StatusTag } from "../../shared/ui/StatusTag";
import { ACCOUNT_TAG_KEYS, needsAction, type AccountHealth } from "./accountHealth";
import { cardTagTone } from "./accountTone";
import { AccountDetailAdvTab } from "./AccountDetailAdvTab";
import { AccountDetailAgentTab } from "./AccountDetailAgentTab";
import { AccountDetailConnTab } from "./AccountDetailConnTab";
import { AccountDetailPeersTab } from "./AccountDetailPeersTab";
import { ChannelBrandIcon } from "./ChannelBrandIcon";
import { ChannelErrorNotice } from "./ChannelErrorNotice";
import { CHANNEL_CATALOG, chatScopeView, directionKeys } from "./channelCatalog";
import type { ChannelFailure } from "./channelErrorHuman";
import {
  RC_BADGE_DANGER_CLASS,
  RC_BADGE_WAIT_CLASS,
  RC_SEGMENT_CLASS,
  RC_SEGMENT_IDLE_CLASS,
  RC_SEGMENT_ITEM_CLASS,
  RC_SEGMENT_ON_CLASS,
} from "./remoteControlStyles";

export type DetailTab = "conn" | "peers" | "agent" | "adv";
const TABS: DetailTab[] = ["conn", "peers", "agent", "adv"];
const SAVED_FLASH_MS = 2000;

/**
 * 账号详情（UI 稿 11-06）：居中模态窗、固定高度，四个页签——连接与凭据 / 谁能对话 / Agent 行为 / 高级。
 *
 * 开关和选项改完就生效，标题下的状态标签旁闪一下「已保存」（L3）；只有凭据要点凭据区里的「保存凭据」。
 * 没有常驻页脚和顶部横幅：状态只在标题标签与页签角标上各出现一次，说明写在能修复它的区块里。错误写在弹窗里面（H6）。
 * 凭据只显示「有没有」：keyring 只暴露写入与存在性，宿主自己也读不回明文。
 */
export function RemoteControlAccountDetail({
  account,
  health,
  initialTab = "conn",
  autoTest = false,
  pending,
  secretPresent,
  workspaces,
  busy,
  failure,
  connectorBusy,
  onClose,
  onPatch,
  onSaveSecret,
  onApprove,
  onIgnore,
  onRescan,
  onRetry,
  onCopyDiagnostics,
  onDelete,
}: {
  account: ConnectorAccountConfig;
  health: AccountHealth;
  initialTab?: DetailTab;
  autoTest?: boolean;
  pending: PendingPeer[];
  secretPresent: boolean;
  /** 可绑定的项目；普通项目与联调组都在其中，区别只是 `kind`。 */
  workspaces: WorkspaceInfo[];
  busy: boolean;
  failure: ChannelFailure | null;
  connectorBusy: boolean;
  onClose: () => void;
  onPatch: (patch: Partial<ConnectorAccountConfig>) => Promise<boolean>;
  onSaveSecret: (secret: string) => Promise<boolean>;
  onApprove: (peer: PendingPeer) => void;
  onIgnore: (peer: PendingPeer) => void;
  onRescan: () => void;
  onRetry: () => void;
  onCopyDiagnostics: () => void;
  onDelete: () => void;
}) {
  const { t } = useTranslation("kb");
  const [tab, setTab] = useState<DetailTab>(initialTab);
  const [saved, setSaved] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => setTab(initialTab), [initialTab]);
  useEffect(() => () => void (timer.current && clearTimeout(timer.current)), []);

  const entry = CHANNEL_CATALOG.find((item) => item.provider === account.provider);
  const kind = entry?.kind ?? "webhook";
  const scope = chatScopeView(entry);
  const webhook = entry?.direction === "sendOnly";
  const flash = (ok: boolean) => {
    if (!ok) return ok;
    setSaved(true);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => setSaved(false), SAVED_FLASH_MS);
    return ok;
  };
  const patch = (next: Partial<ConnectorAccountConfig>) => onPatch(next).then(flash);
  const saveSecret = (secret: string) => onSaveSecret(secret).then(flash);
  const props = { account, entry, health, busy, patch };

  const badge = (id: DetailTab) => {
    if (id === "conn" && needsAction(health) && health.tag !== "setup") {
      return <span className={RC_BADGE_DANGER_CLASS}>!</span>;
    }
    if (id === "peers" && pending.length > 0) {
      return <span className={RC_BADGE_WAIT_CLASS}>{pending.length}</span>;
    }
    if (id === "agent" && health.tag === "setup") {
      return <span className={RC_BADGE_WAIT_CLASS}>!</span>;
    }
    return null;
  };
  const tabLabel = (id: DetailTab) =>
    t(id === "peers" && webhook ? "channel.detail.tab.targets" : `channel.detail.tab.${id}`);

  return (
    <AppModal onClose={onClose} widthClassName="w-modal-form" heightClassName="h-modal-lg">
      <AppModalHeader
        title={t(`channel.providerName.${account.provider}`)}
        icon={<ChannelBrandIcon kind={kind} size={20} />}
        description={[
          account.account_id,
          entry ? t(directionKeys(entry).label) : null,
          t(scope.labelKey),
        ]
          .filter(Boolean)
          .join(" · ")}
        closeLabel={t("channel.mobile.close")}
      >
        {(health.tag || saved) && (
          <div className="mt-1.5 flex items-center gap-2.5 text-caption">
            {health.tag && (
              <StatusTag tone={cardTagTone(health.tag)}>
                {t(ACCOUNT_TAG_KEYS[health.tag])}
              </StatusTag>
            )}
            {saved && (
              <span role="status" className="inline-flex items-center gap-1.5 text-fg-secondary">
                <Check size={12} />
                {t("channel.detail.saved")}
              </span>
            )}
          </div>
        )}
      </AppModalHeader>
      <div className="px-5 pb-2">
        <div role="tablist" aria-label={t("channel.detail.tabs")} className={RC_SEGMENT_CLASS}>
          {TABS.map((id) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={tab === id}
              onClick={() => setTab(id)}
              className={`${RC_SEGMENT_ITEM_CLASS} ${tab === id ? RC_SEGMENT_ON_CLASS : RC_SEGMENT_IDLE_CLASS}`}
            >
              {tabLabel(id)}
              {badge(id)}
            </button>
          ))}
        </div>
      </div>
      <AppModalBody>
        <div role="tabpanel" aria-label={tabLabel(tab)}>
          {tab === "conn" && (
            <AccountDetailConnTab
              {...props}
              secretPresent={secretPresent}
              autoTest={autoTest}
              connectorBusy={connectorBusy}
              onSaveSecret={saveSecret}
              onRescan={onRescan}
              onRetry={onRetry}
            />
          )}
          {tab === "peers" && (
            <AccountDetailPeersTab
              {...props}
              pending={pending}
              workspaces={workspaces}
              onApprove={onApprove}
              onIgnore={onIgnore}
            />
          )}
          {tab === "agent" && <AccountDetailAgentTab {...props} />}
          {tab === "adv" && (
            <AccountDetailAdvTab
              {...props}
              onCopyDiagnostics={onCopyDiagnostics}
              onDelete={onDelete}
            />
          )}
        </div>
        {failure && <ChannelErrorNotice failure={failure} className="mt-3" />}
      </AppModalBody>
    </AppModal>
  );
}
