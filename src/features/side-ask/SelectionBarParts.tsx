import type { ReactNode } from "react";

/** 选区浮条（对话区 / 文件预览 / 终端 / Office）共用的按钮与分隔线。文字不折行、按钮不被压缩。 */
export const SELECTION_BAR_ITEM_CLASS =
  "flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg px-2.5 font-medium text-fg-secondary transition-colors hover:bg-surface-hover hover:text-fg";

/**
 * 浮条外框：调用方再给 top / left / zIndex。w-max：宽度按内容撑开。fixed 元素不写宽度时只能占
 * 「视口宽 − left」，靠近右边时会被压窄，量宽夹边也只量到压窄后的宽度（文字折行的根因）。
 */
export const SELECTION_BAR_CLASS =
  "fixed flex w-max -translate-x-1/2 items-center gap-0.5 rounded-xl border border-line bg-surface-elevated p-1 text-caption shadow-lg";

export function SelectionBarDivider() {
  return <span aria-hidden="true" className="mx-0.5 h-4 w-px shrink-0 bg-line" />;
}

export function SelectionBarButton(props: {
  icon: ReactNode;
  label: string;
  onClick: () => void;
  testId?: string;
}) {
  return (
    <button
      type="button"
      className={SELECTION_BAR_ITEM_CLASS}
      onClick={props.onClick}
      data-testid={props.testId}
    >
      {props.icon}
      {props.label}
    </button>
  );
}
