import { useEffect, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { ChevronRight, ListChecks } from "../../../shared/ui/icons";
import { Collapse, COLLAPSE_DURATION_MS } from "../../../shared/ui/Collapse";
import { useLazyMount } from "./useLazyMount";
import { useExpandProcessFolds } from "./useExpandProcessFolds";
import { useOnFindHit } from "../../conversation-find/useFindRevealHit";
import {
  TURN_FOLD_BODY_CLASS,
  TURN_FOLD_CHEVRON_CLASS,
  TURN_FOLD_CHEVRON_OPEN_CLASS,
  TURN_FOLD_CLASS,
  TURN_FOLD_ICON_SIZE,
  TURN_FOLD_TRIGGER_CLASS,
} from "./constants";

export interface TurnProcessFoldProps {
  toolCount: number;
  /** 折叠内的推理段数；为 0 时标题只写工具数。 */
  thinkingCount?: number;
  /**
   * 本轮刚在眼前跑完：先以展开态出现（与流式时所见一致），下一帧再收起，
   * 用户看到的是过程被收拢，而不是一大段内容瞬间消失。历史轮次直接收起。
   */
  collapseOnMount: boolean;
  /** 展开时才调用：收起状态下过程内容既不渲染也不挂载。 */
  renderBody: () => ReactNode;
  /** 折叠内可被对话内查找命中的正文段；命中时自动展开。 */
  findSegmentIds?: readonly string[];
}

const NO_SEGMENTS: readonly string[] = [];

/** 一轮回答里「执行过程」的大折叠：思考、探索、工具调用与过程说明都收在这里。 */
export function TurnProcessFold({
  toolCount,
  thinkingCount = 0,
  collapseOnMount,
  renderBody,
  findSegmentIds = NO_SEGMENTS,
}: TurnProcessFoldProps) {
  const { t } = useTranslation("chat");
  // 「展开所有执行过程」开着时默认展开（含历史轮）；手动收起只是这一轮的临时状态。
  const [expandAll] = useExpandProcessFolds();
  const [open, setOpen] = useState(collapseOnMount || expandAll);
  const bodyMounted = useLazyMount(open, COLLAPSE_DURATION_MS);
  useOnFindHit(findSegmentIds, () => setOpen(true));

  useEffect(() => {
    if (!collapseOnMount || expandAll) return;
    const frame = requestAnimationFrame(() => setOpen(false));
    return () => cancelAnimationFrame(frame);
    // 只在挂载时收一次；之后完全由用户控制。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 开关切换时已挂着的折叠一起跟着变，不只对新轮次生效。
  const appliedExpandAll = useRef(expandAll);
  useEffect(() => {
    if (appliedExpandAll.current === expandAll) return;
    appliedExpandAll.current = expandAll;
    setOpen(expandAll);
  }, [expandAll]);

  return (
    <div data-testid="turn-process-fold" className={TURN_FOLD_CLASS}>
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
        className={TURN_FOLD_TRIGGER_CLASS}
      >
        <ListChecks size={TURN_FOLD_ICON_SIZE} className="shrink-0" />
        <span>
          {thinkingCount > 0
            ? t("tool.processFoldSummary", { tools: toolCount, thinking: thinkingCount })
            : t("tool.processFold", { count: toolCount })}
        </span>
        <ChevronRight
          size={TURN_FOLD_ICON_SIZE}
          className={`${TURN_FOLD_CHEVRON_CLASS} ${open ? TURN_FOLD_CHEVRON_OPEN_CLASS : ""}`}
        />
      </button>
      <Collapse open={open}>
        <div className={TURN_FOLD_BODY_CLASS}>{bodyMounted && renderBody()}</div>
      </Collapse>
    </div>
  );
}
