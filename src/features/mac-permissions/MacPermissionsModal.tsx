import {
  Bell,
  Cloud,
  FolderOpen,
  Globe,
  HardDrive,
  Loader2,
  Mic,
  MonitorUp,
  MousePointerClick,
  ShieldCheck,
} from "../../shared/ui/icons";
import { useCallback, useEffect, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";

import { getAppVersionInfo } from "../../api/appInfo";
import {
  LidAwakeTeaserRow,
  LidAwakeWizardStep,
  lidApprovalPending,
  lidPromptDue,
  lidWizardStepAvailable,
  MAC_LID_TESTID,
  useLidAwake,
} from "../mac-lid";
import { isMacOS } from "../../platform/os";
import type { SystemPrivacyKind } from "../../platform/systemPrivacy";
import { AppModal, AppModalBody, AppModalFooter, AppModalHeader } from "../../shared/ui/AppModal";
import { useConfigStore } from "../../stores/configStore";
import { useUiPreferences } from "../../stores/uiPreferencesStore";
import {
  MAC_PERMISSIONS_TESTID,
  PREF_KEY_MAC_LID_PROMPT_SETTLED,
  PREF_KEY_MAC_PERMISSIONS_PROMPTED_VERSION,
} from "./constants";
import { decideMacPermissionsPrompt, hasPendingMacPermission } from "./gate";
import { useIntroBusy } from "./introBusy";
import { useMacPermissionsWizard } from "./macPermissionsStore";
import { AppAutomationGroup } from "./AppAutomationGroup";
import { PermissionRow, type RowModel, type RowState } from "./PermissionRow";
import { privacyAction as rowAction, type RowAction } from "./rowAction";
import { useMacPermissions, type MacPermissionsController } from "./useMacPermissions";
import { DISPLAY_NAME } from "../../platform/buildFlavor";

function useRows(controller: MacPermissionsController): RowModel[] {
  const { t } = useTranslation("settings");
  const { notification, privacy } = controller;
  const privacyState = (kind: SystemPrivacyKind): RowState => privacy?.[kind] ?? "unknown";

  const notificationState: RowState =
    notification.authorization === "authorized"
      ? "granted"
      : notification.authorization === null || notification.authorization === "unsupported"
        ? "unknown"
        : "not_granted";
  const notificationAction: RowAction | null =
    notification.authorization === "not_determined"
      ? {
          label: t("macPermissions.action.request"),
          external: false,
          run: async () => void (await notification.request()),
        }
      : notification.authorization === "denied"
        ? {
            label: t("macPermissions.action.openSettings"),
            external: true,
            run: notification.openSettings,
          }
        : null;

  const privacyAction = (kind: SystemPrivacyKind, promptable: boolean): RowAction | null =>
    rowAction(controller, t, kind, promptable);

  return [
    {
      id: "notification",
      icon: <Bell size={18} />,
      state: notificationState,
      action: notificationAction,
    },
    {
      id: "accessibility",
      icon: <MousePointerClick size={18} />,
      state: privacyState("accessibility"),
      action: privacyAction("accessibility", true),
    },
    {
      id: "screen_recording",
      icon: <MonitorUp size={18} />,
      state: privacyState("screen_recording"),
      action: privacyAction("screen_recording", true),
    },
    {
      id: "files",
      icon: <FolderOpen size={18} />,
      state: privacyState("files"),
      action: privacyAction("files", true),
    },
    {
      id: "icloud_drive",
      icon: <Cloud size={18} />,
      state: privacyState("icloud_drive"),
      unavailableKey: "macPermissions.state.icloudOff",
      // 没开 iCloud 云盘时没什么可申请的。
      action:
        privacyState("icloud_drive") === "unavailable" ? null : privacyAction("icloud_drive", true),
    },
    {
      id: "automation",
      icon: <Globe size={18} />,
      state: privacyState("automation"),
      // 浏览器都没开时系统框弹不出来：仍给「请求授权」，开了浏览器再点即可。
      action: privacyAction("automation", true),
    },
    {
      id: "full_disk_access",
      icon: <HardDrive size={18} />,
      state: privacyState("full_disk_access"),
      optional: true,
      action: privacyAction("full_disk_access", false),
    },
    {
      // 语音输入用（可选）：不进一键授权，也不计入自动弹窗（gate.ts）。未决定时点「请求授权」弹系统框，
      // 已拒绝时宿主改为打开系统设置；请求过一次后按钮变为「打开系统设置」。
      id: "microphone",
      icon: <Mic size={18} />,
      state: privacyState("microphone"),
      optional: true,
      action: privacyAction("microphone", true),
    },
  ];
}

export function MacPermissionsPanel({
  controller,
  trailing,
}: {
  controller: MacPermissionsController;
  /** 列表末尾额外的行（向导里的「合盖继续工作」，保护清单 §47）。 */
  trailing?: ReactNode;
}) {
  const { t } = useTranslation("settings");
  const rows = useRows(controller);
  const busyAll = controller.busy === "all";

  return (
    <div className="space-y-3">
      {rows.map((row) => (
        <PermissionRow
          key={row.id}
          row={row}
          busy={controller.busy === row.id || busyAll || controller.busy === "apps"}
          spinning={controller.busy === row.id}
        />
      ))}
      <AppAutomationGroup controller={controller} />
      {trailing}
      <p className="text-caption leading-relaxed text-fg-muted">
        {t("macPermissions.hint", { brand: DISPLAY_NAME })}
      </p>
    </div>
  );
}

function MacPermissionsDialog({
  onClose,
  onLidSettled,
  lidOnly = false,
}: {
  onClose: () => void;
  /** 合盖那一页处理完：点了跳过，或没有待允许的助手时完成 / 关掉。 */
  onLidSettled: () => void;
  /** 登录后只弹合盖那一步（权限已齐，保护清单 §47）。 */
  lidOnly?: boolean;
}) {
  const { t } = useTranslation("settings");
  const controller = useMacPermissions();
  const pending = hasPendingMacPermission(
    controller.notification.authorization,
    controller.privacy,
  );
  const busyAll = controller.busy === "all";
  // 第 2 步：合盖继续工作（保护清单 §47）。本机不支持时向导保持单页。
  const lid = useLidAwake();
  const twoSteps = lidWizardStepAvailable(lid.status);
  const [step, setStep] = useState<1 | 2>(lidOnly ? 2 : 1);

  if (twoSteps && step === 2) {
    const skipLid = () => {
      onLidSettled();
      onClose();
    };
    // 开关开了但还没在系统设置里允许：「稍后再说」/ 关掉都不算处理完，下次登录再弹（用户定方案 A）。
    const closeLid = lidApprovalPending(lid.status) ? onClose : skipLid;
    return (
      <AppModal variant="form" onClose={closeLid}>
        <LidAwakeWizardStep
          controller={lid}
          standalone={lidOnly}
          onSkip={skipLid}
          onDone={closeLid}
        />
      </AppModal>
    );
  }
  // 只弹合盖时等本组件自己的合盖状态读到再显示，免得先闪一下第 1 步授权页。
  if (lidOnly) return null;

  return (
    <AppModal variant="form" onClose={onClose}>
      {/* 包裹层必须接上 AppModal 的纵向 flex：普通块级 div 会让 AppModalBody 的
          `min-h-0 flex-1 overflow-auto` 失效，内容按原高撑开后被外壳 overflow-hidden 裁掉，
          行数多（含「让 Agent 操作这些 App」）时窗口全屏也点不到下面的行，且无法滚动。 */}
      <div data-testid={MAC_PERMISSIONS_TESTID.MODAL} className="flex min-h-0 flex-1 flex-col">
        <AppModalHeader
          title={t("macPermissions.title")}
          description={t("macPermissions.desc", { brand: DISPLAY_NAME })}
          icon={<ShieldCheck size={20} />}
          meta={twoSteps ? t("macPermissions.step", { current: 1, total: 2 }) : undefined}
          closeLabel={t("macPermissions.close")}
        />
        <AppModalBody>
          <MacPermissionsPanel
            controller={controller}
            trailing={
              twoSteps ? <LidAwakeTeaserRow enabled={Boolean(lid.status?.config.enabled)} /> : null
            }
          />
        </AppModalBody>
        <AppModalFooter>
          <button
            type="button"
            onClick={onClose}
            data-testid={MAC_PERMISSIONS_TESTID.DISMISS}
            className="rounded-xl bg-surface-active px-5 py-2.5 text-body text-fg-secondary transition-colors hover:bg-surface-hover hover:text-fg"
          >
            {t(pending || twoSteps ? "macPermissions.later" : "macPermissions.done")}
          </button>
          {pending ? (
            <button
              type="button"
              disabled={busyAll}
              onClick={() => void controller.requestAll()}
              data-testid={MAC_PERMISSIONS_TESTID.GRANT_ALL}
              className="flex items-center gap-1.5 rounded-xl bg-brand-500 px-5 py-2.5 text-body font-medium text-on-accent transition-colors hover:bg-brand-600 disabled:opacity-60"
            >
              {busyAll ? <Loader2 size={16} className="animate-spin" /> : null}
              {t(busyAll ? "macPermissions.grantingAll" : "macPermissions.grantAll")}
            </button>
          ) : null}
          {twoSteps ? (
            <button
              type="button"
              onClick={() => setStep(2)}
              data-testid={MAC_LID_TESTID.NEXT}
              className={
                pending
                  ? "rounded-xl bg-surface-active px-5 py-2.5 text-body text-fg transition-colors hover:bg-surface-hover"
                  : "rounded-xl bg-brand-500 px-5 py-2.5 text-body font-medium text-on-accent transition-colors hover:bg-brand-600"
              }
            >
              {t("macPermissions.next")}
            </button>
          ) : null}
        </AppModalFooter>
      </div>
    </AppModal>
  );
}

/**
 * macOS 全量授权向导：升级后 / 新用户首次进入主界面时一次性申请全部系统权限，避免任务跑到一半
 * 才陆续弹框把任务打断。每个账号每个版本最多自动弹一次；设置 › 窗口与启动里可随时手动打开。
 * 权限都齐但合盖从没设置过时，单独弹一次合盖那一步（保护清单 §47，弹出条件见 gate.ts）。
 * 只在 macOS 主窗口挂载（mac 分支，保护清单 §36）。
 */
export function MacPermissionsModal() {
  const macOS = isMacOS();
  const prefsLoaded = useUiPreferences((s) => s.loaded);
  const promptedVersion = useUiPreferences(
    (s) => s.values[PREF_KEY_MAC_PERMISSIONS_PROMPTED_VERSION],
  );
  const lidSettled = useUiPreferences((s) => s.values[PREF_KEY_MAC_LID_PROMPT_SETTLED] === "1");
  const setPref = useUiPreferences((s) => s.set);
  const setupCompleted = useConfigStore((s) => s.config?.setupCompleted ?? false);
  const manualOpen = useMacPermissionsWizard((s) => s.manualOpen);
  const closeWizard = useMacPermissionsWizard((s) => s.closeWizard);
  const [appVersion, setAppVersion] = useState<string | null>(null);
  const [autoOpen, setAutoOpen] = useState<null | "full" | "lid">(null);
  const [settled, setSettled] = useState(false);
  const introBusy = useIntroBusy();

  useEffect(() => {
    if (!macOS) return;
    let alive = true;
    void getAppVersionInfo()
      .then((info) => alive && setAppVersion(info.version))
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [macOS]);

  const markPrompted = useCallback(() => {
    if (appVersion) setPref(PREF_KEY_MAC_PERMISSIONS_PROMPTED_VERSION, appVersion);
  }, [appVersion, setPref]);

  const markLidSettled = useCallback(
    () => setPref(PREF_KEY_MAC_LID_PROMPT_SETTLED, "1"),
    [setPref],
  );

  const close = useCallback(() => {
    markPrompted();
    setSettled(true);
    setAutoOpen(null);
    closeWizard();
  }, [markPrompted, closeWizard]);

  if (!macOS) return null;
  if (manualOpen || autoOpen)
    return (
      <MacPermissionsDialog
        onClose={close}
        onLidSettled={markLidSettled}
        lidOnly={!manualOpen && autoOpen === "lid"}
      />
    );
  if (settled) return null;
  return (
    <MacPermissionsAutoGate
      prefsLoaded={prefsLoaded}
      setupCompleted={setupCompleted}
      promptedVersion={promptedVersion}
      appVersion={appVersion}
      lidSettled={lidSettled}
      introBusy={introBusy}
      onOpen={setAutoOpen}
      onMark={() => {
        markPrompted();
        setSettled(true);
      }}
      onSkip={() => setSettled(true)}
    />
  );
}

interface AutoGateProps {
  prefsLoaded: boolean;
  setupCompleted: boolean;
  promptedVersion: string | undefined;
  appVersion: string | null;
  lidSettled: boolean;
  introBusy: boolean;
  onOpen: (mode: "full" | "lid") => void;
  onMark: () => void;
  /** 本版本已弹过、合盖也不用弹：卸掉探测，不记版本。 */
  onSkip: () => void;
}

function useApplyDecision(
  decision: ReturnType<typeof decideMacPermissionsPrompt>,
  props: AutoGateProps,
) {
  const { onOpen, onMark, onSkip } = props;
  useEffect(() => {
    if (decision === "open") onOpen("full");
    else if (decision === "open-lid") onOpen("lid");
    else if (decision === "mark") onMark();
    else if (decision === "skip") onSkip();
  }, [decision, onOpen, onMark, onSkip]);
}

function gateInput(props: AutoGateProps) {
  return {
    macOS: true,
    prefsLoaded: props.prefsLoaded,
    setupCompleted: props.setupCompleted,
    promptedVersion: props.promptedVersion,
    appVersion: props.appVersion,
    lidSettled: props.lidSettled,
    introBusy: props.introBusy,
  };
}

/**
 * 只在需要判断时挂载：查授权 / 合盖状态（不弹任何系统框），决定是否自动打开向导。
 * 本版本已弹过时只查合盖状态，不再每次启动都查一遍系统权限。
 */
function MacPermissionsAutoGate(props: AutoGateProps) {
  if (!props.prefsLoaded || props.appVersion === null) return null;
  const precheck = decideMacPermissionsPrompt({
    ...gateInput(props),
    notification: "denied",
    privacy: null,
    lidPromptDue: null,
  });
  if (precheck === "skip") return null;
  return props.promptedVersion === props.appVersion ? (
    <LidPromptProbe {...props} />
  ) : (
    <MacPermissionsStatusProbe {...props} />
  );
}

function MacPermissionsStatusProbe(props: AutoGateProps) {
  const controller = useMacPermissions();
  const lid = useLidAwake();
  const decision = decideMacPermissionsPrompt({
    ...gateInput(props),
    notification: controller.notification.authorization,
    privacy: controller.privacy,
    lidPromptDue: lidPromptDue(lid.status),
  });
  useApplyDecision(decision, props);
  return null;
}

function LidPromptProbe(props: AutoGateProps) {
  const lid = useLidAwake();
  const decision = decideMacPermissionsPrompt({
    ...gateInput(props),
    notification: null,
    privacy: null,
    lidPromptDue: lidPromptDue(lid.status),
  });
  useApplyDecision(decision, props);
  return null;
}
