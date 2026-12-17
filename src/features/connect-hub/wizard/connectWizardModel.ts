/**
 * 连接向导的纯逻辑：第一步列哪些平台、有几步、从哪一步开始、算不算已经连接。
 *
 * 向导只有一个（`ConnectWizard.tsx`），任务详情、消息中心、设置各页都用 `openConnectWizard`
 * 打开，带上「想连哪个平台、为了用哪项能力」。三步：选平台 → 登录 → 选仓库；
 * 已经连接过的，登录这一步跳过；不是为了任务同步来的，没有第三步。
 */
import type {
  ConnectCapabilityKind,
  ConnectCategory,
  ConnectPlatformId,
  ConnectPlatformView,
  ForgeAccountInfo,
  ForgePlatform,
  IssueSyncTargetOption,
} from "../../../generated/commands";
import { ISSUE_SYNC_PLATFORM, type IssueSyncPlatformId } from "../../issues/sync/constants";
import {
  githubTaskAccounts,
  needsAccountChoice,
  pinnedIn,
  UNPINNED_ACCOUNT_KEY,
} from "../../settings/tabs/access/githubTaskAccount";
import {
  channelKindOf,
  channelOffered,
  platformStanding,
  type PlatformStanding,
} from "../connectHubModel";

/** 向导做完后交还给调用方的结果。 */
export interface ConnectWizardOutcome {
  platform: ConnectPlatformId;
  /** 第三步选定并启用的仓库；没有第三步时为 `null`。 */
  target: string | null;
}

export interface ConnectWizardRequest {
  /** 已经知道要连哪个平台：跳过第一步。 */
  platform?: ConnectPlatformId;
  /** 为了用哪项能力来的：决定第一步列哪些平台、有没有第三步。不给则只是「加一个账号」。 */
  capability?: ConnectCapabilityKind;
  /** 第三步预选的仓库（`所有者/仓库名`）。 */
  repoHint?: string;
  /**
   * 已经知道要连哪台服务器（自建 GitLab、令牌失效的那个账号所在的主机）：登录步预填这个地址。
   * 给任务侧用时不看它，任务侧只认 github.com。
   */
  hostHint?: string;
  /**
   * 做完回原处：向导关闭前把结果交给调用方。中途关掉时，这一次已经连上过账号的也会调用
   *（`target` 为 `null`），什么都没连上的不调用。
   */
  returnTo?: (outcome: ConnectWizardOutcome) => void;
}

export type WizardStep = "platform" | "login" | "target";

/**
 * 一个平台在向导里怎么接：
 * - `forge`：代码托管账号（设备码、导入、令牌），就在向导里做完；
 * - `tracker`：任务平台自己的凭据（飞书项目的插件凭据），在向导里用任务同步的凭据表单填；
 *   选空间、检查仍在「任务同步」设置里做；
 * - `channel`：IM 渠道，接上远端控制现有的添加渠道向导，不重画表单。
 */
export type WizardFlow = "forge" | "tracker" | "channel";

const FORGE_PLATFORMS: Partial<Record<ConnectPlatformId, ForgePlatform>> = {
  github: "github",
  gitlab: "gitlab",
  gitee: "gitee",
};

export function forgePlatformOf(platform: ConnectPlatformId): ForgePlatform | null {
  return FORGE_PLATFORMS[platform] ?? null;
}

export function wizardFlow(platform: ConnectPlatformId): WizardFlow {
  if (forgePlatformOf(platform)) return "forge";
  return channelKindOf(platform) ? "channel" : "tracker";
}

/** 任务平台在任务同步里的平台标识（凭据存在那边）；还没接进任务同步的没有。 */
const TRACKER_SYNC_PLATFORMS: Partial<Record<ConnectPlatformId, IssueSyncPlatformId>> = {
  feishu_project: ISSUE_SYNC_PLATFORM.FEISHU_PROJECT,
};

export function trackerSyncPlatform(platform: ConnectPlatformId): IssueSyncPlatformId | null {
  return TRACKER_SYNC_PLATFORMS[platform] ?? null;
}

/** 任务侧的两项能力：在 GitHub 上共用一个身份，只认 github.com 的账号。 */
const TASK_CAPABILITIES: readonly ConnectCapabilityKind[] = ["issue_sync", "issue_intake"];
/** 任务侧的能力目前只接了这个代码托管平台。 */
const TASK_FORGE_PLATFORM: ConnectPlatformId = "github";
/** 有第三步（选仓库）的能力。 */
const TARGET_CAPABILITY: ConnectCapabilityKind = "issue_sync";

/** 这次连接是给任务侧用的：是否已连接要看任务同步实际拿不拿得到凭据，而不只是有没有账号。 */
export function isTaskScoped(
  platform: ConnectPlatformId,
  capability: ConnectCapabilityKind | undefined,
): boolean {
  return (
    platform === TASK_FORGE_PLATFORM &&
    capability !== undefined &&
    TASK_CAPABILITIES.includes(capability)
  );
}

/** 有没有第三步「选仓库」：只有「把任务同步到 GitHub」有。平台还没选时按有算，步骤条先画三步。 */
export function hasTargetStep(
  platform: ConnectPlatformId | null,
  capability: ConnectCapabilityKind | undefined,
): boolean {
  return (
    capability === TARGET_CAPABILITY && (platform === null || platform === TASK_FORGE_PLATFORM)
  );
}

const TITLE_PREFIX = "connectHub.wizard.title";
/** 为这几项能力来的，标题直接说要做成什么事。 */
const TITLED_CAPABILITIES: readonly ConnectCapabilityKind[] = ["issue_sync", "issue_intake"];

/** 向导标题的文案键；`platform` 那一条带 `{{name}}`（平台名）。 */
export function wizardTitleKey(
  capability: ConnectCapabilityKind | undefined,
  platformChosen: boolean,
): string {
  if (capability && TITLED_CAPABILITIES.includes(capability))
    return `${TITLE_PREFIX}.${capability}`;
  return platformChosen ? `${TITLE_PREFIX}.platform` : `${TITLE_PREFIX}.default`;
}

export function wizardSteps(
  platform: ConnectPlatformId | null,
  capability: ConnectCapabilityKind | undefined,
): WizardStep[] {
  return hasTargetStep(platform, capability)
    ? ["platform", "login", "target"]
    : ["platform", "login"];
}

export interface WizardChoice {
  platform: ConnectPlatformId;
  category: ConnectCategory;
  standing: PlatformStanding;
  /** 想要的能力还不支持时，这个平台已经支持的其他能力（告诉用户它现在能做什么）。 */
  otherKinds: ConnectCapabilityKind[];
}

/**
 * 第一步列出的平台。指定了能力时只列目录里有这项能力的平台，还没有适配器的标「暂不支持」；
 * 没指定时全部列出，按平台卡的大状态标。
 */
export function wizardChoices(
  platforms: readonly ConnectPlatformView[],
  capability: ConnectCapabilityKind | undefined,
): WizardChoice[] {
  return platforms.flatMap((view): WizardChoice[] => {
    const kind = channelKindOf(view.platform);
    const noAdapter = kind !== null && !channelOffered(kind);
    const base = { platform: view.platform, category: view.category };
    if (capability === undefined) {
      return [
        { ...base, standing: noAdapter ? "unsupported" : platformStanding(view), otherKinds: [] },
      ];
    }
    const wanted = view.capabilities.find((item) => item.kind === capability);
    if (!wanted) return [];
    if (!wanted.supported || noAdapter) {
      const otherKinds = view.capabilities
        .filter((item) => item.supported)
        .map((item) => item.kind);
      return [{ ...base, standing: "unsupported", otherKinds }];
    }
    return [{ ...base, standing: view.available ? "ready" : "unavailable", otherKinds: [] }];
  });
}

/**
 * 请求里指定的平台能不能直接用：要在第一步的列表里、而且可以连。否则（暂不支持、当前版本不提供、
 * 目录里没有）当作没指定，从选平台开始，让用户看到它为什么不能连。
 */
export function requestedPlatform(
  request: Pick<ConnectWizardRequest, "platform" | "capability">,
  platforms: readonly ConnectPlatformView[],
): ConnectPlatformId | null {
  const wanted = request.platform;
  if (!wanted) return null;
  const choice = wizardChoices(platforms, request.capability).find(
    (item) => item.platform === wanted,
  );
  return choice?.standing === "ready" ? wanted : null;
}

/** 这个代码托管平台上已连接的账号（任何主机），保持登记顺序。 */
export function forgeAccountsOn(
  accounts: readonly ForgeAccountInfo[],
  platform: ForgePlatform,
): ForgeAccountInfo[] {
  return accounts.filter((account) => account.platform === platform);
}

export interface WizardLoginStatus {
  /** 登录这一步已经完成：手上有能用的身份。 */
  connected: boolean;
  /** 有多个 github.com 账号、还没指定任务侧用哪个：停在登录这一步让用户选，不跳过。 */
  choicePending: boolean;
}

/** 还没选平台、或平台不在向导里登录时的状态。 */
export const NOT_CONNECTED: WizardLoginStatus = { connected: false, choicePending: false };

/**
 * 登录这一步的状态。给任务侧用的看任务同步拿不拿得到凭据（`syncConnected`，宿主按代码托管账号算）；
 * 其余看这个平台上有没有代码托管账号。任务平台和 IM 不在向导里登录，恒为未连接。
 */
export function wizardLoginStatus(input: {
  platform: ConnectPlatformId;
  capability: ConnectCapabilityKind | undefined;
  accounts: readonly ForgeAccountInfo[];
  syncConnected: boolean;
  /** 接单设置里指定的账号 `key`；没指定或没读到设置为空串。 */
  pinnedAccountKey: string;
}): WizardLoginStatus {
  const forge = forgePlatformOf(input.platform);
  if (!forge) return NOT_CONNECTED;
  if (!isTaskScoped(input.platform, input.capability)) {
    return {
      connected: forgeAccountsOn(input.accounts, forge).length > 0,
      choicePending: false,
    };
  }
  const candidates = githubTaskAccounts(input.accounts);
  return {
    connected: input.syncConnected,
    choicePending:
      needsAccountChoice(candidates) &&
      pinnedIn(candidates, input.pinnedAccountKey) === UNPINNED_ACCOUNT_KEY,
  };
}

/** 选好平台后去哪一步：已经连接、不用再选账号、后面还有选仓库，就跳过登录。 */
export function stepAfterPlatform(
  platform: ConnectPlatformId,
  capability: ConnectCapabilityKind | undefined,
  status: WizardLoginStatus,
): WizardStep {
  const skipLogin =
    status.connected && !status.choicePending && hasTargetStep(platform, capability);
  return skipLogin ? "target" : "login";
}

/** 打开向导时停在哪一步。 */
export function initialStep(
  request: Pick<ConnectWizardRequest, "platform" | "capability">,
  status: WizardLoginStatus,
): WizardStep {
  if (!request.platform) return "platform";
  return stepAfterPlatform(request.platform, request.capability, status);
}

/**
 * 第三步下拉框里的仓库：平台列出的，加上现在填着、但不在列表里的那个（预选的或上次同步的；
 * 平台一次只列一页，不在列表里不等于不能用）。
 */
export function choicesWithTarget(
  choices: readonly IssueSyncTargetOption[],
  target: string,
): IssueSyncTargetOption[] {
  const current = target.trim();
  if (!current || choices.some((choice) => choice.target === current)) return [...choices];
  return [{ target: current, label: current }, ...choices];
}

/**
 * 登录这一步算不算做完了（显示「已连接」和「下一步 / 完成」）。只是来加账号的，已有账号也要
 * 这一次真的连上一个才算；给任务侧用的，有能用的身份就算。
 */
export function loginSettled(
  status: WizardLoginStatus,
  taskScoped: boolean,
  addedHere: boolean,
): boolean {
  return status.connected && (taskScoped || addedHere);
}

/** 「上一步」回到哪；第一步没有上一步。跳过的登录步也能退回去看（换账号）。 */
export function previousStep(step: WizardStep): WizardStep | null {
  if (step === "target") return "login";
  return step === "login" ? "platform" : null;
}
