/**
 * 设置 › 高级与诊断 › 沙箱状态 用到的取值、文案键和修复命令（界面在 `SandboxStatusSection.tsx`）。
 *
 * 宿主的状态报告（`src-tauri/src/security/sandbox/status.rs`）只给事实和建议的种类，要执行的命令和
 * 文案在这一侧。原因码整表见 `docs/error-codes.md` 的 55.3 节。
 */
import type { SandboxSystemSupport } from "../../../../generated/commands";
import { linuxApparmorPaths } from "../../../../platform/linuxPackageLayout";

/** 非 Linux 的固定回答：这一块整个不画。 */
export const SYSTEM_NOT_APPLICABLE: SandboxSystemSupport = "not_applicable";
/** 不在已验证名单里的系统：沙箱照常用，界面标「此系统未经验证」。 */
export const SYSTEM_UNVERIFIED: SandboxSystemSupport = "unverified";

export const SANDBOX_STATUS_KEYS = {
  title: "agent.sandboxStatus.title",
  description: "agent.sandboxStatus.description",
  checking: "agent.sandboxStatus.checking",
  queryFailed: "agent.sandboxStatus.queryFailed",
  queryFailedDesc: "agent.sandboxStatus.queryFailedDesc",
  usable: "agent.sandboxStatus.usable",
  usableDesc: "agent.sandboxStatus.usableDesc",
  unusable: "agent.sandboxStatus.unusable",
  recheck: "agent.sandboxStatus.recheck",
  unverified: "agent.sandboxStatus.unverified",
  unverifiedDesc: "agent.sandboxStatus.unverifiedDesc",
  reasonCode: "agent.sandboxStatus.reasonCode",
  fixTitle: "agent.sandboxStatus.apparmor.fixTitle",
  commandsHint: "agent.sandboxStatus.apparmor.commandsHint",
  copy: "agent.sandboxStatus.copy",
  copied: "agent.sandboxStatus.copied",
} as const;

/** 有专门说法的原因码。 */
const REASON_TEXT_KEYS: Readonly<Record<string, string>> = {
  SBX_BWRAP_NOT_FOUND: "agent.sandboxStatus.reason.SBX_BWRAP_NOT_FOUND",
  SBX_BWRAP_UNTRUSTED: "agent.sandboxStatus.reason.SBX_BWRAP_UNTRUSTED",
  SBX_BWRAP_VERSION_UNKNOWN: "agent.sandboxStatus.reason.SBX_BWRAP_VERSION_UNKNOWN",
  SBX_USERNS_DISABLED: "agent.sandboxStatus.reason.SBX_USERNS_DISABLED",
  SBX_USERNS_APPARMOR: "agent.sandboxStatus.reason.SBX_USERNS_APPARMOR",
  SBX_LANDLOCK_UNAVAILABLE: "agent.sandboxStatus.reason.SBX_LANDLOCK_UNAVAILABLE",
  LAUNCHER_MISSING: "agent.sandboxStatus.reason.LAUNCHER_MISSING",
  PROBE_PROTO_TOO_OLD: "agent.sandboxStatus.reason.PROBE_PROTO_TOO_OLD",
};
/** 别的码都用这一句：`reason` 是开放集合，启动器以后新增的码也会原样出现。 */
const REASON_OTHER_TEXT_KEY = "agent.sandboxStatus.reason.other";

/** 这个原因码对应哪一句说明。 */
export function reasonTextKey(reason: string): string {
  return REASON_TEXT_KEYS[reason] ?? REASON_OTHER_TEXT_KEY;
}

// 下面三个路径和宿主 `src-tauri/src/security/sandbox/linux_apparmor_check.rs`、安装后脚本
// `src-tauri/sandbox-launcher/apparmor/deb-postinst.sh` 里的是同一组，按产品形态取（`linuxPackageLayout.ts`）。
const {
  profile: PROFILE_PATH,
  disableLink: DISABLE_LINK_PATH,
  packaged: PACKAGED_PROFILE_PATH,
} = linuxApparmorPaths();

/** 加载已经放到位的那份配置；已经加载的原地替换，安装后脚本用的也是这一条。 */
const RELOAD_PROFILE = `sudo apparmor_parser -r ${PROFILE_PATH}`;
/** 直接加载包里那份配置，不动 `/etc/apparmor.d/`。 */
const LOAD_PACKAGED_PROFILE = `sudo apparmor_parser -r ${PACKAGED_PROFILE_PATH}`;
/** 把包里那份配置放到位（和安装后脚本一样：root 所有、权限 644），开机以后系统才会自己加载它。 */
const PLACE_PACKAGED_PROFILE = `sudo install -m 644 ${PACKAGED_PROFILE_PATH} ${PROFILE_PATH}`;
/**
 * 改用包里那份配置：先加载，加载成了才放到位，连成一条命令，前一半失败后一半就不执行。
 *
 * 顺序不能反过来。先放到位再加载的话，这台机器加载不了它时（比如系统的 AppArmor 比配置要求的旧）
 * 会在 `/etc/apparmor.d/` 留下一份加载不了的文件，以后开机加载这个目录都会报失败。安装后脚本遇到
 * 这种情况会自己把文件删掉（`deb-postinst.sh`），用户手工执行时没有人替他删。
 */
const USE_PACKAGED_PROFILE = `${LOAD_PACKAGED_PROFILE} && ${PLACE_PACKAGED_PROFILE}`;

export interface AppArmorFix {
  /** 说明这种情况的那一句。 */
  readonly textKey: string;
  /** 要用户在终端里执行的命令，按顺序；空表示这种情况不给命令。 */
  readonly commands: readonly string[];
}

/**
 * AppArmor 不放行时，宿主给的每种建议（`AppArmorProfileAdvice`）怎么说、给哪些命令。
 *
 * - 手工放到位的那份和包里的一样，下次安装后脚本运行时会认成自己装的并补上记录。
 * - 「重装安装包」不给命令：包里那份也不在，没有东西可复制，只能重新安装软件包。
 */
const APPARMOR_FIXES: Readonly<Record<string, AppArmorFix>> = {
  install: {
    textKey: "agent.sandboxStatus.apparmor.advice.install",
    commands: [USE_PACKAGED_PROFILE],
  },
  reinstall_package: {
    textKey: "agent.sandboxStatus.apparmor.advice.reinstall_package",
    commands: [],
  },
  enable: {
    textKey: "agent.sandboxStatus.apparmor.advice.enable",
    commands: [`sudo rm ${DISABLE_LINK_PATH}`, RELOAD_PROFILE],
  },
  restore_packaged: {
    textKey: "agent.sandboxStatus.apparmor.advice.restore_packaged",
    commands: [USE_PACKAGED_PROFILE],
  },
  reload: {
    textKey: "agent.sandboxStatus.apparmor.advice.reload",
    commands: [RELOAD_PROFILE],
  },
};

/** 这种建议的说法和命令；宿主以后新增、这里还不认识的建议种类返回 `null`，界面只显示原因。 */
export function appArmorFix(advice: string): AppArmorFix | null {
  return APPARMOR_FIXES[advice] ?? null;
}

/** 「已复制」的提示保留多久（毫秒）。 */
export const COPIED_HINT_MS = 2000;
/** 复制按钮上图标的边长（像素）。 */
export const COPY_ICON_SIZE = 14;
