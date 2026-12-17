import { useCallback, useEffect, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type { ConnectorAccountConfig } from "../../generated/commands";
import { logger } from "../../platform/log";
import { CATALOG_CARD_CLASS } from "../../components/Skills/catalogCardStyles";
import { CardSkeletonGrid } from "../../shared/ui/CardSkeleton";
import { PageHeader } from "../../shared/ui/PageHeader";
import { PAGE_BODY_PADDING_CLASS } from "../../shared/ui/pageHeaderStyles";
import { useWorkspaceStore } from "../../stores/workspaceStore";
import { ABILITY_CATALOG_GRID_CLASS } from "../skills/AbilityCatalogPrimitives";
import { healthOf } from "./accountHealth";
import { ChannelErrorNotice } from "./ChannelErrorNotice";
import type { ChannelKind } from "./channelCatalog";
import type { CardIntent } from "./RemoteControlAccountCard";
import { RemoteControlAccountDetail, type DetailTab } from "./RemoteControlAccountDetail";
import { RemoteControlAccountGrid, type AccountFilter } from "./RemoteControlAccountGrid";
import { RemoteControlConfirm } from "./RemoteControlConfirm";
import { RemoteControlHeaderActions } from "./RemoteControlHeaderActions";
import {
  LoadFailureAlert,
  PausedBanner,
  RemoteControlEmptyState,
  copyDiagnostics,
} from "./RemoteControlPageSections";
import { useRemoteControlOpenRequest } from "./remoteControlPageRequestStore";
import { RemoteControlSetupWizard } from "./RemoteControlSetupWizard";
import { RemoteControlToolbar } from "./RemoteControlToolbar";
import { useRemoteControlData } from "./useRemoteControlData";
import { WechatReauthDialog } from "./WechatReauthDialog";
import { MobileEntryCard } from "../mobile-companion/MobileEntryCard";
import { MobilePanel } from "../mobile-companion/MobilePanel";

const ACCOUNT_SKELETON_COUNT = 3;

interface OpenDetail {
  accountId: string;
  tab: DetailTab;
  /** 从卡片菜单点「测试连接」：打开就跑一次。 */
  autoTest?: boolean;
}

/**
 * 一级页面「远端控制」（UI 稿 11-06，unslop 稿 11-07）：页头总开关 + 筛选行（筛选 + 安静的 meta）
 * + 卡片网格。
 *
 * 不再单独放「等你处理」列表：登录失效、连不上、没选模型、有新会话等放行都只写在那张卡片底部，
 * 带一个修复按钮；放行 / 拒绝在详情「谁能对话」页签里做。详情、向导、手机面板都是居中模态窗。
 */
export function RemoteControlPage() {
  const { t } = useTranslation("kb");
  const data = useRemoteControlData();
  const { config, context, control } = data;
  const [wizard, setWizard] = useState<ChannelKind | "new" | null>(null);
  // 重新扫码的那个账号：向导只走扫码，模型和权限沿用它的（F2）。
  const [reauth, setReauth] = useState<ConnectorAccountConfig | null>(null);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [detail, setDetail] = useState<OpenDetail | null>(null);
  const [filter, setFilter] = useState<AccountFilter>("all");
  const [confirmPause, setConfirmPause] = useState(false);
  const [deleting, setDeleting] = useState<ConnectorAccountConfig | null>(null);
  const accounts = config?.accounts ?? [];
  const master = config?.enabled ?? false;
  const openAccount = accounts.find((account) => account.account_id === detail?.accountId) ?? null;
  const workspaces = useWorkspaceStore((store) => store.state?.workspaces) ?? [];
  const loadWorkspaces = useWorkspaceStore((store) => store.load);

  useEffect(() => {
    // 会话要绑到项目上，而这个页面可能先于侧栏被打开，项目列表未必已经加载过。
    loadWorkspaces().catch((reason) => logger.error("[remote-control] workspaces failed", reason));
  }, [loadWorkspaces]);
  const openFromRequest = useCallback(
    (accountId: string) => setDetail({ accountId, tab: "conn" }),
    [],
  );
  useRemoteControlOpenRequest(openFromRequest);

  const toggleMaster = (next: boolean) => {
    if (!next) setConfirmPause(true);
    else control.toggle(true);
  };

  const onIntent = (account: ConnectorAccountConfig, intent: CardIntent) => {
    const open = (tab: DetailTab, autoTest = false) =>
      setDetail({ accountId: account.account_id, tab, autoTest });
    switch (intent) {
      case "open":
      case "credential":
        return open("conn");
      case "test":
        return open("conn", true);
      case "approve":
        return open("peers");
      case "model":
        return open("agent");
      case "rescan":
        return setReauth(account);
      case "enable":
        return void data.patchAccount(account.account_id, { enabled: true });
      case "disable":
        return void data.patchAccount(account.account_id, { enabled: false });
      case "retry":
        return control.retry();
      case "diag":
        return void copyDiagnostics(control.status, config);
      case "delete":
        return setDeleting(account);
    }
  };

  const closeWizard = () => {
    setWizard(null);
    setReauth(null);
    data.refreshPending();
  };
  const overlays = (
    <>
      {reauth ? (
        <WechatReauthDialog
          account={reauth}
          onClose={closeWizard}
          onConfigured={data.onConfigured}
        />
      ) : wizard ? (
        <RemoteControlSetupWizard
          initialKind={wizard === "new" ? undefined : wizard}
          onOpenMobile={() => {
            setWizard(null);
            setMobileOpen(true);
          }}
          onClose={closeWizard}
          onConfigured={data.onConfigured}
        />
      ) : null}
      {mobileOpen && <MobilePanel onClose={() => setMobileOpen(false)} />}
      {confirmPause && (
        <RemoteControlConfirm
          title={t("channel.master.confirmTitle")}
          body={
            <p>
              {t("channel.master.confirmBody", {
                count: accounts.filter((account) => account.enabled !== false).length,
              })}
            </p>
          }
          confirmLabel={t("channel.master.confirmOk")}
          onCancel={() => setConfirmPause(false)}
          onConfirm={() => {
            setConfirmPause(false);
            control.toggle(false);
          }}
        />
      )}
      {deleting && (
        <RemoteControlConfirm
          danger
          title={t("channel.removeAccountConfirmTitle")}
          body={<p>{t("channel.removeAccountConfirmMessage", { account: deleting.account_id })}</p>}
          busy={data.busy}
          confirmLabel={t("channel.removeAccount")}
          onCancel={() => setDeleting(null)}
          onConfirm={() => {
            const target = deleting;
            void data.remove(target).then((ok) => {
              if (!ok) return;
              setDeleting(null);
              if (detail?.accountId === target.account_id) setDetail(null);
            });
          }}
        />
      )}
    </>
  );

  const header = (withControls: boolean) => (
    <PageHeader
      title={t("channel.remoteControl.title")}
      description={t("channel.remoteControl.description")}
      actions={
        <RemoteControlHeaderActions
          control={withControls ? control : null}
          onToggle={toggleMaster}
          onAdd={withControls || !config ? () => setWizard("new") : undefined}
        />
      }
    />
  );
  const shell = (body: ReactNode, withControls: boolean) => (
    <div className="sd-system-ui flex min-h-0 flex-1 flex-col text-fg">
      {header(withControls)}
      <div className={`min-h-0 flex-1 overflow-y-auto ${PAGE_BODY_PADDING_CLASS}`}>{body}</div>
      {overlays}
    </div>
  );

  if (!config || !context) {
    return shell(
      data.loadFailure ? (
        <LoadFailureAlert failure={data.loadFailure} onRetry={data.reload} />
      ) : (
        <CardSkeletonGrid
          count={ACCOUNT_SKELETON_COUNT}
          gridClassName={ABILITY_CATALOG_GRID_CLASS}
          frameClassName={CATALOG_CARD_CLASS}
          leading
          footer="none"
        />
      ),
      false,
    );
  }

  // 空态的两张卡就是主操作，顶部不再重复一个「添加」。
  if (accounts.length === 0) {
    return shell(
      <RemoteControlEmptyState
        onMobile={() => setMobileOpen(true)}
        onWizard={() => setWizard("new")}
      />,
      false,
    );
  }

  const failure = data.error ?? control.failure;
  return shell(
    <>
      {!master && <PausedBanner busy={control.busy} onResume={() => control.toggle(true)} />}
      <RemoteControlToolbar
        context={context}
        connector={control.status}
        filter={filter}
        onFilter={setFilter}
      />
      <RemoteControlAccountGrid
        context={context}
        filter={filter}
        busy={control.busy}
        leading={<MobileEntryCard paused={!master} onOpen={() => setMobileOpen(true)} />}
        onOpen={(accountId) => setDetail({ accountId, tab: "conn" })}
        onIntent={onIntent}
        onRetry={control.retry}
      />
      {failure && !openAccount && <ChannelErrorNotice failure={failure} className="mt-4" />}
      {openAccount && (
        <RemoteControlAccountDetail
          key={openAccount.account_id}
          account={openAccount}
          health={healthOf(openAccount, context)}
          initialTab={detail?.tab ?? "conn"}
          autoTest={detail?.autoTest ?? false}
          pending={data.pending.filter(
            (peer) =>
              peer.provider === openAccount.provider && peer.account_id === openAccount.account_id,
          )}
          secretPresent={data.secretPresence[openAccount.account_id] ?? false}
          workspaces={workspaces}
          busy={data.busy}
          failure={failure}
          connectorBusy={control.busy}
          onClose={() => {
            setDetail(null);
            data.clearError();
          }}
          onPatch={(patch) => data.patchAccount(openAccount.account_id, patch)}
          onSaveSecret={(secret) => data.saveSecret(openAccount.account_id, secret)}
          onApprove={data.approve}
          onIgnore={data.ignore}
          onRescan={() => setReauth(openAccount)}
          onRetry={control.retry}
          onCopyDiagnostics={() => copyDiagnostics(control.status, config)}
          onDelete={() => setDeleting(openAccount)}
        />
      )}
    </>,
    true,
  );
}
