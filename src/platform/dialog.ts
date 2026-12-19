/**
 * 统一的 Tauri 系统对话框封装。
 *
 * 对应 `docs/工程化落地标准.md`：
 * - §7.4：**禁止前端组件内直接 `import ... from '@tauri-apps/plugin-dialog'`**，
 *   一律经 `src/platform/*` 收敛。本文件是目标收敛点，与 `invoke.ts` / `listen.ts`
 *   同位——`invoke` / `listen` / `dialog` 是前端"跨进程能力三件套"，业务文件只
 *   应从 `src/platform/{invoke,listen,dialog}.ts` 引用，不应直连 `@tauri-apps/*`。
 *
 * 相较于直接 `import { open, save } from "@tauri-apps/plugin-dialog"`：
 * - 语义命名：`pickFilePath` / `pickDirectoryPath` / `pickSaveFilePath` 比原生
 *   `open` / `save` 在组件层读起来更直白，且与"能做什么"而非"Tauri 模块
 *   里叫什么"绑定；
 * - 单选 / 多选拆成两个函数（`pickFilePath` / `pickFilePaths`），避免 Tauri
 *   原生 `open` 的 `multiple: boolean` 让返回类型成为 `string | string[] | null`
 *   导致调用方要手动 `Array.isArray()` 判别；
 * - `cancel` 统一为 `null`（与 Tauri 原生一致），调用方只需 `if (!result) return`。
 *
 * Linux 上先走宿主自己的文件框（`linuxFileDialog.ts`，跟随窗口，补录 #14），宿主出错才退回插件。
 *
 * 当前业务消费点均通过本文件访问系统对话框。`rg -l
 * 'from "@tauri-apps/plugin-dialog"' src/` 在业务代码目录下应当 0 命中，唯一
 * 直引点就是本文件。
 */
import {
  open as tauriOpen,
  save as tauriSave,
  type DialogFilter,
  type OpenDialogOptions,
  type SaveDialogOptions,
} from "@tauri-apps/plugin-dialog";
import type { NativeFileDialogKind } from "../generated/commands";
import {
  FALLBACK,
  pickWithLinuxDialog,
  usesLinuxFileDialog,
  type LinuxFileDialogOptions,
} from "./linuxFileDialog";

/** 文件 / 目录选择的扩展名过滤器（转发 Tauri 原生类型）。 */
export type { DialogFilter };

/** 正在打开的系统对话框数。对话框会抢走窗口焦点，岛的「失焦收起」靠它区分这种失焦。 */
let openNativeDialogs = 0;

/** 是否有本窗口打开的系统对话框尚未关闭。 */
export function isNativeDialogOpen(): boolean {
  return openNativeDialogs > 0;
}

async function trackNativeDialog<T>(show: () => Promise<T>): Promise<T> {
  openNativeDialogs += 1;
  try {
    return await show();
  } finally {
    openNativeDialogs -= 1;
  }
}

/**
 * Linux 先试宿主文件框；其它平台或宿主出错时走 `viaPlugin`。返回统一成「路径列表或 `null`」。
 */
function pickPaths(
  kind: NativeFileDialogKind,
  options: LinuxFileDialogOptions,
  viaPlugin: () => Promise<string | string[] | null>,
): Promise<string[] | null> {
  return trackNativeDialog(async () => {
    if (usesLinuxFileDialog()) {
      const picked = await pickWithLinuxDialog(kind, options);
      if (picked !== FALLBACK) return picked;
    }
    const result = await viaPlugin();
    if (result === null) return null;
    return Array.isArray(result) ? result : [result];
  });
}

/** 单选入口只要第一项。 */
function firstPath(paths: string[] | null): string | null {
  return paths?.[0] ?? null;
}

/** `pickFilePath` / `pickFilePaths` 的通用参数（`multiple` / `directory` 由入口函数决定，不暴露给调用方）。 */
export interface PickFileOptions {
  /** 对话框标题（桌面专用）。 */
  title?: string;
  /** 初始路径。 */
  defaultPath?: string;
  /** 扩展名过滤器。 */
  filters?: DialogFilter[];
}

/** `pickDirectoryPath` 的参数。 */
export interface PickDirectoryOptions {
  title?: string;
  defaultPath?: string;
  /** 后续是否递归读取选中目录（默认 `false`）。 */
  recursive?: boolean;
}

/** `pickSaveFilePath` 的参数。 */
export interface PickSaveOptions {
  title?: string;
  defaultPath?: string;
  filters?: DialogFilter[];
}

/**
 * 打开单文件选择对话框。
 *
 * @returns 用户选中的绝对路径；若取消则为 `null`。
 *
 * @example
 * ```ts
 * const p = await pickFilePath({ filters: [{ name: "图片", extensions: ["png", "jpg"] }] });
 * if (!p) return; // 用户取消
 * ```
 */
export async function pickFilePath(options: PickFileOptions = {}): Promise<string | null> {
  const opts: OpenDialogOptions = {
    title: options.title,
    defaultPath: options.defaultPath,
    filters: options.filters,
    multiple: false,
    directory: false,
  };
  return firstPath(await pickPaths("openFile", options, () => tauriOpen(opts)));
}

/**
 * 打开多文件选择对话框。
 *
 * @returns 用户选中的绝对路径数组；若取消则为 `null`（**不是**空数组——前者代表
 *   "用户关闭对话框"，后者在 Tauri 现行实现下不会出现）。
 */
export async function pickFilePaths(options: PickFileOptions = {}): Promise<string[] | null> {
  const opts: OpenDialogOptions = {
    title: options.title,
    defaultPath: options.defaultPath,
    filters: options.filters,
    multiple: true,
    directory: false,
  };
  return pickPaths("openFiles", options, () => tauriOpen(opts));
}

/**
 * 打开目录选择对话框。
 *
 * @returns 用户选中的目录绝对路径；若取消则为 `null`。
 */
export async function pickDirectoryPath(
  options: PickDirectoryOptions = {},
): Promise<string | null> {
  const opts: OpenDialogOptions = {
    title: options.title,
    defaultPath: options.defaultPath,
    recursive: options.recursive,
    multiple: false,
    directory: true,
  };
  return firstPath(await pickPaths("openDirectory", options, () => tauriOpen(opts)));
}

/**
 * 打开多目录选择对话框。
 *
 * @returns 用户选中的目录绝对路径数组；若取消则为 `null`。
 */
export async function pickDirectoryPaths(
  options: PickDirectoryOptions = {},
): Promise<string[] | null> {
  const opts: OpenDialogOptions = {
    title: options.title,
    defaultPath: options.defaultPath,
    recursive: options.recursive,
    multiple: true,
    directory: true,
  };
  return pickPaths("openDirectories", options, () => tauriOpen(opts));
}

/**
 * 打开"另存为"对话框。
 *
 * @returns 用户确认的目标绝对路径；若取消则为 `null`。
 */
export async function pickSaveFilePath(options: PickSaveOptions = {}): Promise<string | null> {
  const opts: SaveDialogOptions = {
    title: options.title,
    defaultPath: options.defaultPath,
    filters: options.filters,
  };
  return firstPath(await pickPaths("save", options, async () => (await tauriSave(opts)) ?? null));
}

/** 知识库相对子路径段：所有用户选定的根目录下统一补全此结构。 */
export const KNOWLEDGE_BASE_SEGMENTS = ["StablEdge", "KnowledgeBase"] as const;

/**
 * 把用户选定的任意根目录补全为 `<base>/StablEdge/KnowledgeBase`。
 *
 * - 跨平台：按 `base` 自身的分隔符（含 `\` → Windows 反斜杠，否则 `/`）拼接，
 *   不混用，避免落库后路径风格不一致。
 * - 幂等：若 `base` 末尾已是 `StablEdge/KnowledgeBase`（不区分大小写、忽略
 *   尾分隔符），原样返回，防止重复选择导致层层嵌套。
 */
export function withKnowledgeBaseSuffix(base: string): string {
  const trimmed = base.replace(/[\\/]+$/, "");
  const sep = trimmed.includes("\\") ? "\\" : "/";
  const segments = trimmed.split(/[\\/]/);
  const tail = segments.slice(-KNOWLEDGE_BASE_SEGMENTS.length).map((s) => s.toLowerCase());
  const expected = KNOWLEDGE_BASE_SEGMENTS.map((s) => s.toLowerCase());
  const alreadySuffixed =
    tail.length === expected.length && tail.every((s, i) => s === expected[i]);
  if (alreadySuffixed) return trimmed;
  return [trimmed, ...KNOWLEDGE_BASE_SEGMENTS].join(sep);
}

/** Windows extended-length 前缀；比较时与不带前缀的写法视为同一路径。 */
const VERBATIM_PREFIX = "\\\\?\\";
const VERBATIM_UNC_PREFIX = `${VERBATIM_PREFIX}UNC\\`;
/** UNC 路径（`\\server\share`）开头保留的分隔符个数。 */
const UNC_LEADING_SEPARATORS = 2;

/**
 * 路径比较键：与宿主 `storage::paths_ext::comparable_path_key` 的 Windows 口径一致——去掉 `\\?\`、
 * `\` 与 `/` 都算分隔符、折叠重复分隔符与 `.` 段、去掉末尾分隔符、不分大小写。只做字符串处理。
 */
function comparablePathKey(path: string): string {
  const raw = path.startsWith(VERBATIM_UNC_PREFIX)
    ? `\\\\${path.slice(VERBATIM_UNC_PREFIX.length)}`
    : path.startsWith(VERBATIM_PREFIX)
      ? path.slice(VERBATIM_PREFIX.length)
      : path;
  const unified = raw.replace(/\\/g, "/");
  const leading = unified.length - unified.replace(/^\/+/, "").length;
  const body = unified
    .split("/")
    .filter((segment) => segment !== "" && segment !== ".")
    .join("/");
  return ("/".repeat(Math.min(leading, UNC_LEADING_SEPARATORS)) + body).toLowerCase();
}

/** 两个知识库路径规范化后是否相同（大小写、分隔符、末尾斜杠、`\\?\` 前缀的差异都忽略）。 */
export function knowledgeBasePathsEqual(a: string, b: string): boolean {
  return comparablePathKey(a) === comparablePathKey(b);
}

/**
 * `path` 是否为宿主给出的旧整机共享知识库（`~/StablEdge/KnowledgeBase`，0.4.5 起停用）。
 * 前端只做预拦；宿主保存与迁移时同样拒绝，宿主为准。`legacy` 为空视为未知，不拦。
 */
export function isLegacySharedKbPath(path: string, legacy: string | null | undefined): boolean {
  return Boolean(legacy) && knowledgeBasePathsEqual(path, legacy as string);
}

/**
 * 选择知识库根目录；用户选定后**强制**补全 `StablEdge/KnowledgeBase` 子结构，
 * 避免知识库数据与用户其它文件混在同一目录、回溯到无关数据。
 *
 * @returns 补全后的知识库绝对路径；取消则为 `null`。
 */
export async function pickKnowledgeBasePath(
  options: PickDirectoryOptions = {},
): Promise<string | null> {
  const selected = await pickDirectoryPath(options);
  if (!selected) return null;
  return withKnowledgeBaseSuffix(selected);
}
