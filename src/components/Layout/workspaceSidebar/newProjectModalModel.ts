import type {
  CompositeMemberInput,
  SshProfileInfo,
  SshProfileSaveRequest,
  WorkspaceInfo,
} from "../../../generated/commands";
import type { ProjectCreateMode } from "../../../features/workspace-create/constants";
import type { ExistingProject } from "../../../features/workspace-create/existingProject";
import { COMPOSITE_MIN_MEMBERS } from "./constants";

export type ProjectSource = "local" | "remote" | "composite";

export interface CompositeMemberDraft {
  selected: boolean;
  roleDescription: string;
}

export interface DraftFingerprintPrompt {
  mode: "unknown" | "mismatch";
  request: SshProfileSaveRequest;
  fingerprint: string;
  keyType: string | null;
}

export const ALL_PROJECT_SOURCES: readonly ProjectSource[] = ["local", "remote", "composite"];

export interface NewProjectModalProps {
  saving: boolean;
  error?: string | null;
  workspaces: WorkspaceInfo[];
  /**
   * 可选的项目来源，缺省为全部三种。
   *
   * 从联调组的成员编辑里新建项目时只给 local / remote：那时要的是「一个能进组的项目」，
   * 再套一层联调组既不允许（不能嵌套）也没意义。
   */
  sources?: readonly ProjectSource[];
  /** 是否显示「初始化 Git 仓库」勾选框（本地来源）；联调组成员编辑里新建时不显示。缺省显示。 */
  offerGitInit?: boolean;
  /**
   * 是否提供「创建并开始对话」主按钮（Enter 触发它）。缺省提供；输入框的项目选择器、联调组
   * 成员编辑里传 false：只剩「创建项目」，Enter 回到它。
   */
  offerStartChat?: boolean;
  /** 选的目录已经是项目：文件夹字段下报错，后面跟「打开该项目」。 */
  existingProject?: ExistingProject | null;
  onOpenExistingProject?: () => void;
  /**
   * `initGit`：用户勾选了「初始化 Git 仓库」（默认不勾；打开项目本身不会自动建库）。
   * `mode`：用户点的是「创建项目」还是「创建并开始对话」。
   */
  onConfirmLocal: (path: string, name: string, initGit: boolean, mode: ProjectCreateMode) => void;
  onConfirmRemote: (
    profileId: string,
    remotePath: string,
    name: string,
    mode: ProjectCreateMode,
  ) => void;
  onConfirmComposite: (
    name: string,
    members: CompositeMemberInput[],
    mode: ProjectCreateMode,
  ) => void;
  onCancel: () => void;
}

/** 提交时校验的字段；`NEW_PROJECT_FIELD_ORDER` 是页面上从上到下的顺序，焦点跳到第一个出错的。 */
export const NEW_PROJECT_FIELD = {
  PATH: "path",
  PROFILE: "profile",
  MEMBERS: "members",
  NAME: "name",
} as const;
export type NewProjectField = (typeof NEW_PROJECT_FIELD)[keyof typeof NEW_PROJECT_FIELD];
export const NEW_PROJECT_FIELD_ORDER: readonly NewProjectField[] = [
  NEW_PROJECT_FIELD.PROFILE,
  NEW_PROJECT_FIELD.PATH,
  NEW_PROJECT_FIELD.MEMBERS,
  NEW_PROJECT_FIELD.NAME,
];

/** 字段错误的 i18n 键（workspace 命名空间）。 */
export const NEW_PROJECT_ERROR_KEY = {
  PICK_FOLDER: "sidebar.errPickFolder",
  PICK_PROFILE: "sidebar.errPickProfile",
  MEMBERS: "sidebar.errCompositeMembers",
  NAME_REQUIRED: "sidebar.errNameRequired",
} as const;

/** 字段 → 错误文案的 i18n 键；没有键表示该字段没问题。 */
export type NewProjectFieldErrors = Partial<Record<NewProjectField, string>>;

/** 提交时要校验的表单现状。 */
export interface NewProjectDraft {
  source: ProjectSource;
  localPath: string | null;
  profileId: string | null;
  remotePath: string;
  name: string;
  memberCount: number;
}

/** 必填项校验：本地要选文件夹，远程要选连接和远端目录，联调组要够成员数，名称都不能空。 */
export function validateNewProject(draft: NewProjectDraft): NewProjectFieldErrors {
  const errors: NewProjectFieldErrors = {};
  if (draft.source === "local" && draft.localPath === null) {
    errors.path = NEW_PROJECT_ERROR_KEY.PICK_FOLDER;
  } else if (draft.source === "remote") {
    if (draft.profileId === null) errors.profile = NEW_PROJECT_ERROR_KEY.PICK_PROFILE;
    else if (draft.remotePath === REMOTE_DEFAULT_PATH) {
      errors.path = NEW_PROJECT_ERROR_KEY.PICK_FOLDER;
    }
  } else if (draft.source === "composite" && draft.memberCount < COMPOSITE_MIN_MEMBERS) {
    errors.members = NEW_PROJECT_ERROR_KEY.MEMBERS;
  }
  if (!draft.name.trim()) errors.name = NEW_PROJECT_ERROR_KEY.NAME_REQUIRED;
  return errors;
}

/** 第一个出错的字段（按页面顺序）；都没问题返回 null。 */
export function firstInvalidField(errors: NewProjectFieldErrors): NewProjectField | null {
  return NEW_PROJECT_FIELD_ORDER.find((field) => errors[field] !== undefined) ?? null;
}

/**
 * 「改正后错误立刻消失」：只显示提交时报过、而且现在仍然不对的字段；提交前没报过的字段
 * 不提前报。文案取现在的校验结果。
 */
export function visibleFieldErrors(
  flagged: NewProjectFieldErrors,
  live: NewProjectFieldErrors,
): NewProjectFieldErrors {
  const visible: NewProjectFieldErrors = {};
  for (const field of NEW_PROJECT_FIELD_ORDER) {
    if (flagged[field] !== undefined && live[field] !== undefined) visible[field] = live[field];
  }
  return visible;
}

export const SSH_TEST_OK = "ok";
export const SSH_TEST_HOST_KEY_MISMATCH = "host_key_mismatch";
export const REMOTE_DEFAULT_PATH = "/";

export function projectBasename(path: string): string {
  const parts = path.replace(/[\\/]+$/, "").split(/[\\/]/);
  return parts[parts.length - 1] || path;
}

/**
 * 远程项目随路径联动的默认名：一般取路径末段；末段恰是连接的 ssh 用户名（选到 home 目录）时
 * 改用连接名，免得项目名变成 `root` / `ubuntu` 这类用户名（Q485）。连接名为空时仍回落到末段。
 */
export function remoteProjectNameFor(
  path: string,
  profile: Pick<SshProfileInfo, "name" | "username"> | null | undefined,
): string {
  const base = projectBasename(path);
  const profileName = profile?.name.trim() ?? "";
  return profile && base === profile.username && profileName ? profileName : base;
}

/**
 * 弹窗内新建连接保存成功后要预填的项目名：项目名还没定、且连接名去空白后非空时返回连接名，
 * 否则返回 null 表示不动项目名（Q485）。
 */
export function nameAfterProfileSaved(nameTouched: boolean, savedName: string): string | null {
  const trimmed = savedName.trim();
  return !nameTouched && trimmed ? trimmed : null;
}
