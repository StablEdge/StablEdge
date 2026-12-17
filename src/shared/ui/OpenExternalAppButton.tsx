import type { ReactNode } from "react";
import type { OpenExternalAppButtonSize } from "./openExternalAppButtonConstants";

/**
 * 文档工具条右侧「用系统应用打开」的方形快捷按钮：描边方块里放目标应用的图标，
 * 悬停提示写明打开方式与应用名。Office（Word / Excel / PowerPoint）与 HTML（系统浏览器）共用这一个外观。
 *
 * - `md`：解析失败等空状态里的居中按钮；
 * - `sm`：Office 自带工具条（行高 28px）；
 * - `xs`：编辑器文件工具条（行高 24px），放进去不撑高这一行。
 */
const BUTTON_SIZE_CLASS: Record<OpenExternalAppButtonSize, string> = {
  xs: "h-6 w-6",
  sm: "h-7 w-7",
  md: "h-8 w-8",
};

export function OpenExternalAppButton({
  title,
  onClick,
  size = "sm",
  testId,
  children,
}: {
  /** 悬停提示与无障碍名称，如「用系统应用打开 - WPS Office」。 */
  title: string;
  onClick: () => void;
  size?: OpenExternalAppButtonSize;
  testId?: string;
  /** 应用图标，尺寸取 openExternalAppButtonConstants 的 OPEN_EXTERNAL_APP_ICON_PX。 */
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      title={title}
      aria-label={title}
      data-testid={testId}
      className={`flex ${BUTTON_SIZE_CLASS[size]} shrink-0 items-center justify-center rounded-md border border-line bg-surface hover:bg-surface-hover`}
    >
      {children}
    </button>
  );
}
