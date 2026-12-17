import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { ChevronDown, ChevronRight, FileText } from "../../shared/ui/icons";
import { AssistantTurnBody } from "../../components/Chat/AssistantTurnBody";
import { MarkdownPathLink } from "../../components/Chat/MarkdownPathLink";
import { parseInlinePathRef } from "../../components/Chat/localPathRef";
import { logger } from "../../platform/log";
import { useChatStore } from "../../stores/chatStore";
import { useThreadHistoryHold, useThreadOnScreenWatch } from "../chat/keep-alive";
import { TEAM_MICRO_ICON_SIZE } from "./constants";
import { processTurn } from "./memberSteps";

const LOAD = { IDLE: "idle", FAILED: "failed" } as const;

/** 成员结论下的「展开过程」：展开时才读他的隐藏线程。 */
export function MemberProcess({ threadId, workerId }: { threadId: string; workerId: string }) {
  const { t } = useTranslation("pages");
  const [open, setOpen] = useState(false);
  const [load, setLoad] = useState<(typeof LOAD)[keyof typeof LOAD]>(LOAD.IDLE);
  const ensureThreadHydrated = useChatStore((state) => state.ensureThreadHydrated);
  const segments = useChatStore((state) => (open ? state.segmentsByThread[threadId] : undefined));
  useThreadHistoryHold(threadId, open);
  useThreadOnScreenWatch(threadId, open);

  useEffect(() => {
    if (!open) return;
    ensureThreadHydrated(threadId).catch((error: unknown) => {
      logger.warn("member process load failed:", error);
      setLoad(LOAD.FAILED);
    });
  }, [open, threadId, ensureThreadHydrated]);

  const turn = useMemo(
    () => (segments ? processTurn(segments, threadId, workerId) : null),
    [segments, threadId, workerId],
  );
  const Chevron = open ? ChevronDown : ChevronRight;
  let content = null;
  // 这里展示的就是成员的执行过程，不再套一层「执行过程」折叠。
  if (open && turn) content = <AssistantTurnBody turn={turn} foldProcess={false} />;
  else if (open && (segments || load === LOAD.FAILED)) {
    content = (
      <p className="text-micro text-fg-subtle">
        {t(load === LOAD.FAILED ? "agentTeam.chat.processFailed" : "agentTeam.chat.processEmpty")}
      </p>
    );
  }

  return (
    <div className="mt-1">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
        className="inline-flex items-center gap-0.5 text-micro text-fg-muted transition-colors hover:text-fg-secondary"
      >
        <Chevron size={TEAM_MICRO_ICON_SIZE} />
        {t(open ? "agentTeam.chat.hideProcess" : "agentTeam.chat.showProcess")}
      </button>
      {content && <div className="mt-1.5 border-l-2 border-line pl-3">{content}</div>}
    </div>
  );
}

/** 成员交付时列的文件；本机能找到的点了就打开。 */
export function DeliveredFiles({ files }: { files: string[] }) {
  return (
    <div className="mt-1.5 flex flex-wrap gap-1">
      {files.map((file) => {
        const name = file.split(/[\\/]/).pop() || file;
        const plain = <span className="truncate">{name}</span>;
        const target = parseInlinePathRef(file);
        return (
          <span
            key={file}
            title={file}
            className="inline-flex max-w-full items-center gap-1 rounded-md border border-line bg-surface px-1.5 py-0.5 text-micro text-fg-secondary"
          >
            <FileText size={TEAM_MICRO_ICON_SIZE} className="shrink-0" />
            {target ? (
              <MarkdownPathLink target={target} variant="link" fallback={plain}>
                {name}
              </MarkdownPathLink>
            ) : (
              plain
            )}
          </span>
        );
      })}
    </div>
  );
}
