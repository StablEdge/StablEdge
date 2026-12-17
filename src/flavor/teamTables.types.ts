/**
 * 团队版专有模块表的形状（StablEdge Me D12「形态模块表」）。
 *
 * 业务代码要用余额、额度、插件账号这类只属于团队版的模块时，从 `src/flavor/team<区>.ts` 取，不直接 import
 * 那些 feature 目录。团队版的 `team<区>.ts` 是真实现；me 档构建由 vite.config.ts 把它换成 `team<区>.me.ts`
 * （空实现），导出开源树时同样替换（`export/me-strip.list` 的 [replace]），被剥目录整块删掉。
 *
 * 按区分表而不是一张总表：总表会让任何引用方把全部团队模块（钱包、下单接口等）一起拉进来，
 * 和原来「按文件引用」的用意相反。
 *
 * 本文件只描述形状，**不得** import 被剥目录（导出树里它们不存在）；每份实现都 `satisfies` 对应接口。
 * 新增条目：这里加形状 → 两份实现各加一项 → 调用方改从表里取 → `node scripts/check-me-strip.mjs --lower`。
 * 新增一区：再加一对 `team<区>.ts` / `.me.ts`，并在 me-strip.list 的 [replace] 与 [registry] 登记。
 */
import type { ComponentType } from "react";
import type { SkillInfo } from "../components/Skills/skillTypes";
import type { PersonalBalanceInfo } from "../entities/errors/dabError";
import type {
  EnterpriseSkillPublishRequest,
  EnterpriseSkillRegistration,
} from "../generated/commands";
import type { UnlistenFn } from "../platform/listen";

/** 个人余额（`teamBilling`）。 */
export interface TeamBilling {
  /** 个人版余额不足提示（带充值入口）。 */
  BalanceInsufficientNotice: ComponentType<{
    balance?: PersonalBalanceInfo | null;
    onRetry?: () => void;
    retryDisabled?: boolean;
  }>;
  /** 工具输出里是否带个人余额不足的错误码。 */
  isPersonalBalanceInsufficient: (output: string | undefined) => boolean;
  /** 个人账号未实名时的「去网页实名」按钮（Q-304）。 */
  RealNameWebButton: ComponentType;
}

/** 企业额度（`teamQuota`）。 */
export interface TeamQuota {
  /** 企业额度刷新按钮。 */
  QuotaRefreshButton: ComponentType<{ iconSize?: number; className?: string }>;
  /** 额度追加申请入口。 */
  BudgetExtensionEntry: ComponentType<{ triggerClassName?: string }>;
}

/**
 * 消息中心（`teamMessages`）：同事 IM、UB 通知、审批、内容合规，Me 整块剥掉。
 * 本机提醒（待办新到、逾期、待答、渠道、定时结果，`features/os-notify`）不在此列，Me 照常要。
 */
export interface TeamMessages {
  /** 标题栏「消息」按钮和浮层；Me 不显示。 */
  MessageCenter: ComponentType;
  /** 主窗口常驻副作用；Me 只挂本机提醒。 */
  MessageCenterEffects: ComponentType;
  /** 输入框上方的企业内容合规告知行。 */
  ContentAuditComposerLine: ComponentType;
  /** 连接中心里的企业内容合规说明段。 */
  ContentAuditSettingsSection: ComponentType;
}

/**
 * 手机替同事执行（`teamPhoneColleague`）：同事卡（转发 / 派待办确认）在手机上确认。Me 整块剥掉，
 * 手机上只剩密钥卡。
 */
export interface TeamPhoneColleague {
  /**
   * 每次推送待处理项后调：登记新的同事卡、了结离开的。方法写法、参数只写到 `id`：团队版实现收的是
   * 手机 need（`mobile-companion/snapshot`），这里不 import 它，免得类型表把功能目录拉进依赖环。
   */
  syncColleagueForms(needs: ReadonlyArray<{ readonly id: string }>): void;
  /** 订阅「手机已确认同事卡」；不订阅的形态返回 `null`。 */
  listenColleagueConfirmed: ((resolvedByPhone: Set<string>) => Promise<UnlistenFn>) | null;
  /** 这个 need 是不是登记过的同事卡。 */
  isColleagueCard: (needId: string) => boolean;
  /** 测试用：清空同事卡登记。 */
  resetColleagueFormsForTest: () => void;
}

/** 插件账号（`teamPluginAccount`）。 */
export interface TeamPluginAccount {
  /** 插件 `account.*` 方法（只读额度）注册，返回卸载函数。 */
  installPluginAccount: () => () => void;
}

/** 凭据报错的形状（同 `features/auth/credentialSessionInvalid` 的 `CredentialErrorLike`）。 */
export interface TeamCredentialError {
  code?: string | null;
  message?: string | null;
}

/**
 * 登录页、退出遮罩、加入企业（`teamAuthPages`）：Me 没有账号，整块剥掉。
 * 和 `teamAuth` 分表：页面会带进整套登录界面，store 只要下面那些函数，不该连带加载。
 */
export interface TeamAuthPages {
  /** 登录 / 改密页（主窗口未登录时显示）。 */
  AuthEntryPage: ComponentType;
  /** 退出登录进行中 / 失败的遮罩。 */
  LogoutBlockingOverlay: ComponentType;
  /** 账号菜单里的「加入企业」项和对话框。 */
  InviteJoinMenuItem: ComponentType<{ onSelect: () => void }>;
  InviteJoinDialog: ComponentType<{ onClose: () => void; onRelogin: () => void }>;
}

/**
 * 登录页里主题层（`features/theme/login`）要用的部件（`teamLoginParts`）。和 `teamAuthPages` 分开：
 * 登录页本身引主题层，主题层再经同一张表引回登录页就成环。
 */
export interface TeamLoginParts {
  /** 登录页右上角的语言切换。 */
  LoginLanguageSwitcher: ComponentType;
  /** 登录页背景。 */
  LoginBackground: ComponentType;
  /** 登录页背景要不要用静帧（低画质等）。 */
  useLoginBackgroundStill(): boolean;
}

/**
 * 实名、会话失效、改密结果（`teamAuth`）：Me 没有账号，整块剥掉。
 * 函数用方法写法：团队版实现的参数是更窄的字面量联合（如 `DeadSessionSource`）。
 */
export interface TeamAuth {
  /** 个人号未实名：生图卡片里的提示。 */
  RealNameRequiredNotice: ComponentType;
  /** 报错文字是未实名时给「去网页实名」入口。 */
  RealNameWebAction: ComponentType<{ message: string | null | undefined }>;
  /** 工具输出是不是「未实名」。 */
  isRealNameRequiredToolOutput(output: string | undefined): boolean;
  /** 「请先完成实名认证」的语言键：`auth` 命名空间内的键、带命名空间的全键。 */
  realNameRequiredKey: string;
  realNameRequiredQualifiedKey: string;
  /** 会话失效接管登出的来源。 */
  deadSessionSource: { readonly PRECHECK: string; readonly STREAM: string };
  /** 凭据报错是会话失效就接管登出，返回是否接管。 */
  takeOverCredentialError(error: TeamCredentialError, source: string): boolean;
  /** 改密后接管登出。 */
  takeOverPasswordChanged(source: string): void;
  /** 重新登录后解除接管。 */
  rearmCredentialSessionLogout(): void;
  /** 宿主说凭据未登录。 */
  isCredentialNotAuthenticated(error: TeamCredentialError): boolean;
  /** 改密接口的返回：当前会话是否保留、下线了几个其他会话。 */
  parseChangePasswordResult(data: unknown): {
    currentSessionKept: boolean;
    revokedOtherSessions: number | null;
  };
}

/** 账户菜单里的充值和额度追加入口（`teamAccountMenu`）；Me 底栏不用账户菜单。 */
export interface TeamAccountMenu {
  PersonalRechargeDialogHost: ComponentType;
  PersonalWalletSummary: ComponentType<{ onRecharge: () => void }>;
  RechargeBillSync: ComponentType;
  /** 打开充值窗口的函数（hook，组件里调）。 */
  useOpenRechargeDialog: () => () => void;
  BudgetExtensionDialogHost: ComponentType;
  BudgetExtensionLink: ComponentType<{ className?: string; onClick: () => void }>;
  /** 打开额度追加申请窗口的函数（hook）。 */
  useOpenBudgetExtensionDialog: () => () => void;
  /** 当前身份能不能申请追加额度（hook）。 */
  useCanOfferBudgetExtension: () => boolean;
}

/** 输入框上方「企业 Skill 本轮被跳过」提示里的一条。 */
export interface SkippedSkillNotice {
  skillUuid: string;
  /** 本地已安装列表里的名称；查不到为 null，展示通用文案。 */
  name: string | null;
}

/**
 * 企业 Skill 的流事件与提示（`teamSkills`）：对话流收尾、本轮提示、换账号清理会调到。
 * 只放流处理和 store 层用的，界面组件在 `teamSkillUi`，免得流处理把企业 Skill 页面整包带进来。
 */
export interface TeamSkills {
  /** 流里带回的目录版本提示；需要同步时返回 true。 */
  noteCatalogRevisionHint: (revision: unknown, revisions?: unknown) => boolean;
  /** 旧版「Skill 已下线」整轮失败：命中则触发同步并返回替换文案 key。 */
  settleLegacySkillWithdrawn: (evt: Record<string, unknown>) => string | undefined;
  /** `skill_skipped` 流事件登记到按 thread 隔离的提示。 */
  reportSkillSkipped: (evt: Record<string, unknown>, threadId: string, streamId: string) => void;
  /** 某个对话当前要提示的被跳过 Skill（hook）；没有时返回同一个空数组。 */
  useSkippedSkills: (threadId: string | null) => readonly SkippedSkillNotice[];
  dismissSkippedSkills: (threadId: string) => void;
  /** 换账号时清空全部提示。 */
  resetSkippedSkills: () => void;
  /** 提示文案的 i18n key。 */
  SKIPPED_TEXT_KEY: { readonly NAMED: string; readonly GENERIC: string };
  /** 把 sealed 企业安装补进本机已装载列表；非企业上下文原样返回。 */
  mergeSealedEnterpriseSkills: (local: readonly SkillInfo[]) => Promise<SkillInfo[]>;
  isPublished: (reg: EnterpriseSkillRegistration | null | undefined) => boolean;
  registrationLevel: (
    reg: EnterpriseSkillRegistration | null | undefined,
  ) => "private" | "department" | "company";
}

/** `teamSkillUi.useSkillRegistrations()` 的返回：本机 Skill 的企业登记表。 */
export interface SkillRegistrations {
  enabled: boolean;
  items: EnterpriseSkillRegistration[];
  byClientUuid: Map<string, EnterpriseSkillRegistration>;
  /** 已发布但本机原件缺失、等用户决定去留的登记。 */
  orphaned: EnterpriseSkillRegistration[];
  failure: { code: string; message: string } | null;
  reload: () => Promise<void>;
  syncNow: () => Promise<unknown>;
  publish: (request: EnterpriseSkillPublishRequest) => Promise<EnterpriseSkillRegistration>;
  deleteEnterprise: (clientSkillUuid: string) => Promise<unknown>;
  detach: (clientSkillUuid: string) => Promise<unknown>;
}

/** 企业 Skill 的界面与已装载列表合并（`teamSkillUi`）。 */
export interface TeamSkillUi {
  /** 宿主统一同步的生命周期挂载（主壳调）。 */
  useEnterpriseSkillSync: (enabled: boolean, scopeRevision: number) => void;
  useSkillRegistrations: () => SkillRegistrations;
  /** Skill 详情里的「发布到企业」面板。 */
  SkillPublishPanel: ComponentType<{ skill: SkillInfo }>;
  /** Skill 商店里的企业 Skill 区。 */
  EnterpriseSkillSection: ComponentType;
  /** sealed 企业 Skill 的只读详情。 */
  SealedSkillDetailModal: ComponentType<{ skill: SkillInfo; onClose: () => void }>;
  /** 本机原件已删的已发布 Skill 提示。 */
  OrphanedRegistrationsNotice: ComponentType<{
    items: readonly EnterpriseSkillRegistration[];
    onDelete: (clientSkillUuid: string) => Promise<unknown>;
    onDetach: (clientSkillUuid: string) => Promise<unknown>;
  }>;
}

export type {
  TeamShare,
  TeamShareCodeNames,
  TeamShareStripEntry,
  TeamShareViews,
} from "./teamTables.share.types";
