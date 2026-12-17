import type { ReactNode } from "react";
import { ProviderLogo } from "./providerLogos";

/** 一行 36 高，列表最多露 8 行（36×8=288）；小窗时不超过窗口高度的一半左右。 */
export const ME_MODEL_LINE_PX = 36;
const VIEWPORT_ROWS = 8;
const VIEWPORT_STYLE = { maxHeight: `min(${ME_MODEL_LINE_PX * VIEWPORT_ROWS}px, 48vh)` };

/**
 * 连续模型列表的外框（用户 12-14 和设计会话定的 Dify 式连续列表）：不分小卡片，不折叠；
 * 不足 8 行按实际高度，超出只在列表里滚，搜索栏和底部操作不跟着滚。
 */
export function MeModelViewport({
  label,
  children,
  testId,
}: {
  label: string;
  children: ReactNode;
  testId?: string;
}) {
  return (
    <div
      className="-mx-2 overflow-y-auto overflow-x-hidden overscroll-contain [scrollbar-gutter:stable] [scrollbar-width:thin]"
      style={VIEWPORT_STYLE}
      role="list"
      aria-label={label}
      tabIndex={0}
      data-testid={testId}
    >
      {children}
    </div>
  );
}

/** 灰色小标签（上下文、能力、「已添加」）。 */
export function MeModelTags({ tags }: { tags: readonly string[] }) {
  if (!tags.length) return null;
  return (
    <span className="flex min-w-0 shrink items-center gap-1 overflow-hidden">
      {tags.map((tag) => (
        <span
          key={tag}
          className="shrink-0 rounded bg-chat-inset px-1.5 text-caption leading-5 text-fg-subtle"
        >
          {tag}
        </span>
      ))}
    </span>
  );
}

/**
 * 列表里的一行：服务商 logo、模型名、标签，右边放勾选框或开关。
 * `as="label"` 时整行点一下就勾选（选模型）；管理列表用 div，名字自己是按钮。
 */
export function MeModelLine({
  logo,
  name,
  tags,
  trailing,
  muted = false,
  as = "div",
  testId,
  children,
}: {
  logo: string | null | undefined;
  /** 名字：字符串原样写；管理列表里传进详情的按钮。 */
  name: ReactNode;
  tags: readonly string[];
  trailing?: ReactNode;
  muted?: boolean;
  as?: "div" | "label";
  testId?: string;
  /** 行下面附加的一块（测试结果）。 */
  children?: ReactNode;
}) {
  const Tag = as;
  return (
    <div role="listitem" data-testid={testId}>
      <Tag
        className={`group flex h-9 min-w-0 items-center gap-2 rounded-lg px-2 transition-colors hover:bg-surface-hover focus-within:bg-surface-hover ${as === "label" && !muted ? "cursor-pointer" : ""}`}
      >
        <span className={muted ? "text-fg-subtle" : "text-fg-muted"}>
          <ProviderLogo logo={logo} size="xs" />
        </span>
        <span
          className={`min-w-0 shrink truncate text-body ${muted ? "text-fg-subtle" : "text-fg"}`}
        >
          {name}
        </span>
        <MeModelTags tags={tags} />
        <span className="min-w-0 flex-1" />
        {trailing}
      </Tag>
      {children}
    </div>
  );
}
