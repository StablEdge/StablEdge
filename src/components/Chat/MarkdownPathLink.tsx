import { useEffect, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { expandHomePath, expandHomePathSync } from "../../platform/homeDir";
import { logger } from "../../platform/log";
import { openChatFile, wantsDirectOpen } from "../../features/chat-peek/openFromChat";
import { OpenInEditorMenu } from "./chatCards/OpenInEditorMenu";
import { useCardContextMenu } from "./chatCards/CardOpenMenu";
import { openWith } from "../../features/open-with/openWith";
import type { LocalPathRef } from "./localPathRef";
import { cachedPathKind, loadPathKind, type PathKind } from "./pathKind";
import { FileLinkBadge } from "../../features/chat/surface/LinkIconBadge";
import {
  PATH_KIND_MISSING_TTL_MS,
  PATH_MISSING_RECHECK_LIMIT,
} from "../../features/chat/markdown-links/constants";

interface ResolvedPath {
  /** 展开 `~` 后的引用；stat、打开、菜单都用它，不再用原始 `target`。 */
  ref: LocalPathRef;
  kind?: PathKind;
}

function openInBuiltin({ path, line }: LocalPathRef, direct: boolean): Promise<void> {
  return openChatFile(path, { range: line ? { start: line, end: line } : undefined, direct });
}

/**
 * 回复中确实存在的本机路径：点击后文件按「打开方式」设置打开（默认预览窗 / 编辑器标签）、
 * 文件夹在资源管理器中打开；右侧 ↗ 提供其他打开方式。路径不存在时原样渲染 `fallback`。
 */
export function MarkdownPathLink({
  target,
  variant,
  children,
  fallback,
}: {
  target: LocalPathRef;
  /** `code`：行内代码样式；`link`：普通链接样式。 */
  variant: "code" | "link";
  children: ReactNode;
  fallback: ReactNode;
}) {
  const { t } = useTranslation("chat");
  // `~/…` 先展开成主目录下的绝对路径再 stat / 打开；主目录未缓存时首帧按不存在渲染。
  const [resolved, setResolved] = useState<ResolvedPath | null>(() => {
    const path = expandHomePathSync(target.path);
    return path ? { ref: { path, line: target.line }, kind: cachedPathKind(path) } : null;
  });
  const kind = resolved?.kind;
  // 右键与 ↗ 同一份菜单；否则会落到对话区的通用资源菜单，把 href="#" 当成网址。
  const contextMenu = useCardContextMenu(kind === "file" || kind === "dir");

  // 不存在时隔 {@link PATH_KIND_MISSING_TTL_MS}（缓存到期）再 stat，最多
  // {@link PATH_MISSING_RECHECK_LIMIT} 次：agent 常先提到路径、稍后才写出文件，
  // 已定稿块因 memo 不会重挂载，只能自己重查。
  const [recheck, setRecheck] = useState(0);
  useEffect(() => setRecheck(0), [target.path, target.line]);
  useEffect(() => {
    let active = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    void expandHomePath(target.path).then(async (path) => {
      const next = await loadPathKind(path);
      if (!active) return;
      setResolved({ ref: { path, line: target.line }, kind: next });
      if (next === "missing" && recheck < PATH_MISSING_RECHECK_LIMIT) {
        timer = setTimeout(() => setRecheck((n) => n + 1), PATH_KIND_MISSING_TTL_MS);
      }
    });
    return () => {
      active = false;
      if (timer !== undefined) clearTimeout(timer);
    };
  }, [target.path, target.line, recheck]);

  if (!resolved || (kind !== "file" && kind !== "dir")) return <>{fallback}</>;

  const ref = resolved.ref;
  const isDirectory = kind === "dir";
  const onClick = (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    const range = ref.line ? { start: ref.line, end: ref.line } : undefined;
    const action = openWith(
      { path: ref.path, source: "chatPath", isDirectory, direct: wantsDirectOpen(e) },
      { range, line: ref.line ?? null },
    );
    action.catch((err: unknown) => logger.warn("[path-link] 打开路径失败", ref.path, err));
  };

  const label =
    variant === "code" ? (
      <code className="cursor-pointer text-brand-500 underline-offset-2 group-hover/path:underline">
        {children}
      </code>
    ) : (
      <span className="cursor-pointer text-brand-500 group-hover/path:underline">{children}</span>
    );

  return (
    <span
      className="group/path inline-flex max-w-full items-baseline gap-0.5 align-baseline"
      onContextMenu={contextMenu.onContextMenu}
    >
      <a
        href="#"
        role="link"
        data-testid="chat-path-link"
        title={t(isDirectory ? "tool.pathLinkOpenFolder" : "tool.pathLinkOpenFile", {
          path: ref.path,
        })}
        onClick={onClick}
        className="inline-flex min-w-0 items-baseline gap-1 break-all no-underline"
      >
        <FileLinkBadge path={ref.path} isDirectory={isDirectory} />
        {label}
      </a>
      <span className="self-center">
        <OpenInEditorMenu
          path={ref.path}
          isDirectory={isDirectory}
          onOpenBuiltin={() => void openInBuiltin(ref, true)}
          resolveLine={async () => ref.line}
          contextAnchor={contextMenu.anchor}
          onContextClose={contextMenu.close}
        />
      </span>
    </span>
  );
}
