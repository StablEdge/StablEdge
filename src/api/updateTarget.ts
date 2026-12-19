/**
 * 更新通道：这台机器向更新服务器要哪条线的版本和安装包。
 * 策略请求（`updatePolicy.ts`）、更新插件 `check()`（`platform/updater.ts`）和宿主后台下载
 * （`platform/updateStaging.ts`）都用这里算出的同一份，不许各算各的，
 * 否则策略说的版本和清单给的安装包可能对不上。
 */
import type { AppVersionInfo } from "../generated/commands";
import {
  OS_VERSION_BUILD_INDEX,
  OS_VERSION_SEPARATOR,
  PLATFORM_PREFIX,
  STATIC_UPDATE_MANIFEST,
  UNKNOWN_BUNDLE_TYPE,
  UPDATE_ARCH,
  UPDATE_TARGET,
  WINDOWS_11_MIN_BUILD,
  WINDOWS_OS_VERSION,
} from "./updatePolicyConstants";

export interface UpdateTarget {
  /** 策略接口的 `target`，也是清单地址里 `{{target}}` 的值。 */
  target: string;
  arch: string;
  /** 只有 Windows 有：策略接口的 `os_version`。 */
  osVersion?: string;
}

const DECIMAL_DIGITS = /^\d+$/;

/** macOS 认不出架构时的值：不能当 Intel 去拿 x86_64 包（mac 分支，保护清单 §38）。 */
const MACOS_ARCH_UNKNOWN = "unknown";
const MACOS_ARM_PATTERN = /(^|[-_])(aarch64|arm64)($|[-_])/;
const MACOS_INTEL_PATTERN = /(^|[-_])(x86_64|x64)($|[-_])/;

/**
 * macOS 平台串（宿主 `app_version_info` 给的 `macos-<std::env::consts::ARCH>`）里的架构。
 * macOS 两个架构各出独立安装包（保护清单 §38），所以显式匹配；Windows / Linux 不走这里。
 */
function resolveMacosArch(normalized: string): string {
  if (MACOS_ARM_PATTERN.test(normalized)) return UPDATE_ARCH.AARCH64;
  if (MACOS_INTEL_PATTERN.test(normalized)) return UPDATE_ARCH.X86_64;
  return MACOS_ARCH_UNKNOWN;
}

/**
 * 从 `app_version_info.os_version`（如 `10.0.22631.4317`）取出 Windows build。
 * 取不到（非 Windows、格式不对、字段缺失）返回 `null`，调用方按 Windows 11 处理。
 */
export function parseWindowsBuild(osVersion: string | null | undefined): number | null {
  if (typeof osVersion !== "string") return null;
  const segment = osVersion.trim().split(OS_VERSION_SEPARATOR)[OS_VERSION_BUILD_INDEX];
  if (segment === undefined || !DECIMAL_DIGITS.test(segment)) return null;
  const build = Number(segment);
  return Number.isSafeInteger(build) && build > 0 ? build : null;
}

/**
 * 更新通道的唯一算法。Windows 按真实 build 选：低于 {@link WINDOWS_11_MIN_BUILD} 走 `windows-10`，
 * 其余走 `windows-11`；build 取不到时走 `windows-11`，和改动前写死的行为一致。
 * （0.4.5-beta 生产上把 Win10 那一行登记成了 Win11 包，装了 Win11 包的 Win10 用户以前一直拿 windows-11 通道。）
 */
export function resolveUpdateTarget(
  platform: string,
  windowsBuild: number | null = null,
): UpdateTarget {
  const normalized = platform.toLowerCase();
  const arch = normalized.includes(UPDATE_ARCH.AARCH64) ? UPDATE_ARCH.AARCH64 : UPDATE_ARCH.X86_64;
  if (normalized.startsWith(PLATFORM_PREFIX.WINDOWS)) {
    if (windowsBuild !== null && windowsBuild < WINDOWS_11_MIN_BUILD) {
      return { target: UPDATE_TARGET.WINDOWS_10, arch, osVersion: WINDOWS_OS_VERSION.WINDOWS_10 };
    }
    return { target: UPDATE_TARGET.WINDOWS_11, arch, osVersion: WINDOWS_OS_VERSION.WINDOWS_11 };
  }
  if (
    normalized.startsWith(PLATFORM_PREFIX.DARWIN) ||
    normalized.startsWith(PLATFORM_PREFIX.MACOS)
  ) {
    return { target: UPDATE_TARGET.MACOS, arch: resolveMacosArch(normalized) };
  }
  return { target: UPDATE_TARGET.LINUX, arch };
}

/**
 * Me 读的是 GitHub Releases 上的静态 `latest.json`：一个通道键只能挂一个安装包，所以 macOS 按架构、
 * Linux 按安装包类型（deb / rpm）再分一层，键形如 `macos-aarch64`、`linux-deb`。Windows 不变。
 * 团队版的更新服务器按路径里的通道选包，不加后缀。
 */
export function staticManifestTarget(base: UpdateTarget, bundleType: string | null): UpdateTarget {
  if (base.target === UPDATE_TARGET.MACOS)
    return { ...base, target: `${base.target}-${base.arch}` };
  if (base.target === UPDATE_TARGET.LINUX) {
    return { ...base, target: `${base.target}-${bundleType ?? UNKNOWN_BUNDLE_TYPE}` };
  }
  return base;
}

/** 用 `app_version_info` 的结果算更新通道：平台加上 `os_version` 里的真实 Windows build。 */
export function updateTargetForApp(
  info: Pick<AppVersionInfo, "platform" | "os_version"> &
    Partial<Pick<AppVersionInfo, "bundle_type">>,
): UpdateTarget {
  const base = resolveUpdateTarget(info.platform, parseWindowsBuild(info.os_version));
  return STATIC_UPDATE_MANIFEST ? staticManifestTarget(base, info.bundle_type ?? null) : base;
}
