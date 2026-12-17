import type { ReactNode } from "react";
import {
  MessageSquareShare,
  PackagePlus,
  Sparkles,
  Terminal,
  Wrench,
} from "../../../shared/ui/icons";
import memoryRaw from "../../../assets/system/memory.svg?raw";
import powerpointRaw from "../../../assets/file-icons/powerpoint.svg?raw";

/** shell / 终端类工具：统一显示为 "shell" + 终端图标（运行代码/装包/脚本统一入口）。 */
const SHELL_TOOLS = new Set(["shell_execute", "terminal"]);

/**
 * 已下线的远端会话专属工具前缀。
 *
 * 这些工具不再存在（见 `legacyToolLabels.ts`），前缀只用来给旧
 * 记录里的那几轮配一个对得上的图标。不会再有新工具落进这个分支。
 */
const LEGACY_REMOTE_TOOL_PREFIX = "remote_";

/** 把内联 SVG 改用 currentColor，尺寸跟随上下文。 */
function rawSvgIcon(raw: string, size: number) {
  return raw
    .replace(/fill="#[0-9a-fA-F]+"/g, 'fill="currentColor"')
    .replace(/width="\d+"/, `width="${size}"`)
    .replace(/height="\d+"/, `height="${size}"`);
}

/** 把 memory.svg 内联并改用 currentColor，尺寸跟随上下文。 */
function MemoryIcon({ size = 12 }: { size?: number }) {
  return (
    <span
      aria-hidden
      className="inline-flex shrink-0 items-center justify-center"
      style={{ width: size, height: size }}
      dangerouslySetInnerHTML={{ __html: rawSvgIcon(memoryRaw, size) }}
    />
  );
}

function PowerPointIcon({ size = 12 }: { size?: number }) {
  return (
    <span
      aria-hidden
      className="inline-flex shrink-0 items-center justify-center"
      style={{ width: size, height: size }}
      dangerouslySetInnerHTML={{ __html: rawSvgIcon(powerpointRaw, size) }}
    />
  );
}

/**
 * 工具调用的展示名与图标。
 *
 * - shell / 终端命令（含内置 python/node/git 运行时）→ "shell" + 终端图标
 * - 其余工具 → 原名 + 扳手图标（不脱敏）
 */
export function getToolDisplay(toolName: string, size = 12): { label: string; icon: ReactNode } {
  if (SHELL_TOOLS.has(toolName)) {
    // 与终端卡片头部同一枚图标，同一类工具不出现两种外观。
    return { label: "shell", icon: <Terminal size={size} className="shrink-0" /> };
  }
  if (toolName === "memory" || toolName.startsWith("memory_")) {
    return { label: toolName, icon: <MemoryIcon size={size} /> };
  }
  if (toolName === "office" || toolName === "office_pptx") {
    return { label: toolName, icon: <PowerPointIcon size={size} /> };
  }
  if (toolName === "skill") {
    return { label: toolName, icon: <Sparkles size={size} /> };
  }
  if (toolName === "skill_install" || toolName === "mcp_install" || toolName === "cli_install") {
    return { label: toolName, icon: <PackagePlus size={size} /> };
  }
  if (toolName.startsWith(LEGACY_REMOTE_TOOL_PREFIX)) {
    return { label: toolName, icon: <MessageSquareShare size={size} /> };
  }
  return { label: toolName, icon: <Wrench size={size} /> };
}
