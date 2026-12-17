/**
 * HTML 预览的注释模式（0.4.5 §2.28）：右上角按钮开关；开启后透明覆盖层拦下指针，
 * 悬停高亮元素并显示 `tag#id.class · W×H`，点选（或拖拽框选一块区域）打开评论框，保存后
 * 加编号圆点并把注释 chip（可带截图）写进当前对话输入框。
 * Esc 逐级退出：拖拽中 → 评论框 → 选中 → 注释模式。
 * 选区浮条的「进行注释」经 `textRequest` 进来：打开注释模式并对选中的文字直接开评论框。
 *
 * 只读 iframe 的 DOM（sandbox 只放开同源、不放开脚本），不改页面内容。
 *
 * 预览刷新（srcDoc 替换）会让元素引用失效：截图中或评论框打开时经 `onHoldRefresh` 让预览
 * 暂缓替换；万一仍被替换，load 后按选中时记下的选择器重新绑定，评论文字保存在本层不丢。
 */
import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import { useTranslation } from "react-i18next";
import { MousePointerClick } from "../../../shared/ui/icons";
import { AreaBox, HighlightBox, PinMarkers } from "./AnnotationMarks";
import { boxOf, shiftBox, shotStatusPosition, type BoxRect } from "./geometry";
import { locateInFrame, selectionLabelOf } from "./layerLabels";
import { useSaveToNewChat } from "./useSaveToNewChat";
import { useTextCommentRequest, type TextCommentRequest } from "./useTextCommentRequest";
import { CommentBox } from "./CommentBox";
import {
  HTML_ANNOTATION_MAX_PER_MESSAGE,
  HTML_ANNOTATION_MAX_TARGETS,
} from "../../../generated/htmlAnnotationProtocol";
import {
  FEEDBACK_MS,
  HTML_ANNOTATION_SHOT_MAX_KIB,
  HTML_ANNOTATION_SHOT_TOTAL_MAX_MIB,
  SHOT_STATUS_HEIGHT_PX,
  SHOT_STATUS_WIDTH_PX,
} from "./constants";
import { useHtmlAnnotationStore, usePinsOf } from "./htmlAnnotationStore";
import { elementLabel } from "./snapshot";
import { frameDocument, useFrameTracking } from "./useFrameTracking";
import { useSaveAnnotation } from "./useSaveAnnotation";
import { FEEDBACK_KEY, feedbackOf, isAddedOutcome, type Feedback } from "./saveFeedback";
import { useChipRemovalSync } from "./useChipRemovalSync";
import { pickAreaHint } from "./areaSelect";
import { frameScroll } from "./shotRegion";
import { useAreaDrag } from "./useAreaDrag";
import { useLayerReports } from "./useLayerReports";
import {
  clickSelection,
  selectedElements,
  selectionBox,
  useAnnotationSelection,
  type LayerSelection,
} from "./useAnnotationSelection";
import { useLayerKeys } from "./useLayerKeys";
import { useSpacePassThrough } from "./useSpacePassThrough";
import { useElementNav } from "./useElementNav";

export interface HtmlAnnotationLayerProps {
  iframeRef: RefObject<HTMLIFrameElement | null>;
  /** 被预览的 HTML 文件路径。 */
  path: string;
  /** 截图进行中或评论框打开时为 true：预览应暂缓替换文档。 */
  onHoldRefresh?: (held: boolean) => void;
  /** 注释模式开 / 关：脚本预览据此切到可点选的静态画面。 */
  onActiveChange?: (active: boolean) => void;
  /** 当前预览实际渲染用的源文本（行号反查用）；拿不到返回 null。 */
  getSource?: () => string | null;
  /** 编辑器里有未保存修改：行号按缓冲区算、标 approx。 */
  dirty?: boolean;
  /** 选区浮条请求对选中的文字写注释；接手后调 `onTextRequestDone`。 */
  textRequest?: TextCommentRequest | null;
  onTextRequestDone?: () => void;
}

/** 截图时从画面上拿掉、但不卸载（保住焦点与状态）。 */
const SHOT_HIDDEN_CLASS = "invisible";
const TOGGLE_CLASS =
  "absolute right-3 top-3 z-40 flex h-8 items-center gap-1.5 rounded-full border px-3 text-caption shadow-md transition-colors";

export function HtmlAnnotationLayer({
  iframeRef,
  path,
  onHoldRefresh,
  onActiveChange,
  getSource,
  dirty,
  textRequest = null,
  onTextRequestDone,
}: HtmlAnnotationLayerProps) {
  const { t } = useTranslation("editor");
  const [active, setActive] = useState(false);
  const [hover, setHover] = useState<Element | null>(null);
  const [hidden, setHidden] = useState(false);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<Feedback | null>(null);
  const overlayRef = useRef<HTMLDivElement | null>(null);
  const feedbackTimer = useRef<number | null>(null);
  const { tick, hitTest, forwardWheel } = useFrameTracking(iframeRef, active);
  const pins = usePinsOf(path);
  useChipRemovalSync();
  const save = useSaveAnnotation({ file: path, iframeRef, setHidden, getSource, dirty });
  const saveNewChat = useSaveToNewChat({ file: path, getSource, dirty });

  // 选中状态与预览刷新后的重新绑定（B2 / B7）。
  const { selection, commentOpen, comment, setComment, select, closeComment } =
    useAnnotationSelection(iframeRef, () => setHover(null));

  const onArea = useCallback(
    (region: BoxRect) => {
      const scroll = frameScroll(iframeRef.current);
      const doc = frameDocument(iframeRef.current);
      const hint = doc ? pickAreaHint(doc, shiftBox(region, -scroll.x, -scroll.y)) : null;
      setHover(null);
      select({ kind: "area", region, hint }, { openComment: true });
    },
    [iframeRef, select],
  );
  const isNewChat = useTextCommentRequest(textRequest, {
    activate: () => setActive(true),
    select,
    onConsumed: onTextRequestDone,
  });
  const drag = useAreaDrag(iframeRef, { enabled: active && !busy, onArea });
  // 按住 Space：覆盖层不拦指针，可以直接滚动 / 点击页面。截图中不放行。
  const passing = useSpacePassThrough(iframeRef, active) && !busy;

  const held = busy || (selection !== null && commentOpen);
  useLayerReports(held, active, { onHoldRefresh, onActiveChange });

  const flash = useCallback((next: Feedback) => {
    setFeedback(next);
    if (feedbackTimer.current !== null) window.clearTimeout(feedbackTimer.current);
    feedbackTimer.current = window.setTimeout(() => setFeedback(null), FEEDBACK_MS);
  }, []);
  useEffect(
    () => () => {
      if (feedbackTimer.current !== null) window.clearTimeout(feedbackTimer.current);
    },
    [],
  );

  const exit = useCallback(() => {
    setActive(false);
    setHover(null);
    select(null);
    closeComment();
    useHtmlAnnotationStore.getState().clearPins(path);
  }, [path, select, closeComment]);

  // ↑ / ↓ 切父 / 子元素。
  const onNavKey = useElementNav({ selection, comment, commentOpen, select });
  useLayerKeys(iframeRef, active, {
    onKey: (event) => !busy && onNavKey(event),
    onEscape: () => {
      if (drag.cancel()) return;
      if (commentOpen) closeComment();
      else if (selection) select(null);
      else exit();
    },
  });

  // 进入注释模式、评论框关掉后，焦点留在覆盖层上：Esc 只在焦点位于预览内时生效，
  // 评论框卸载会让焦点掉到 body。焦点已在别处（对话输入框等）时不抢。
  useEffect(() => {
    if (!active || commentOpen) return;
    const focused = document.activeElement;
    if (
      focused &&
      focused !== document.body &&
      !overlayRef.current?.parentElement?.contains(focused)
    )
      return;
    overlayRef.current?.focus({ preventScroll: true });
  }, [active, commentOpen]);

  // 文件换了：旧元素引用已失效。
  useEffect(() => {
    setHover(null);
    select(null);
    closeComment();
  }, [path, select, closeComment]);

  const onSave = async (target: LayerSelection, text: string) => {
    setBusy(true);
    try {
      const result = await (isNewChat(target) ? saveNewChat : save)(target, text);
      flash(feedbackOf(result));
      if (isAddedOutcome(result.outcome)) {
        select(null);
        closeComment();
      }
    } catch {
      flash({ key: FEEDBACK_KEY.failed, title: "" });
    } finally {
      setBusy(false);
    }
  };

  const locate = (selector: string) => locateInFrame(iframeRef.current, selector);

  const overlay = overlayRef.current;
  const bounds = { width: overlay?.clientWidth ?? 0, height: overlay?.clientHeight ?? 0 };
  // tick 参与渲染：iframe 滚动 / 缩放后重新读取元素位置与滚动量。
  const scroll = tick >= 0 ? frameScroll(iframeRef.current) : { x: 0, y: 0 };
  const selectedBox = selection ? selectionBox(selection, scroll) : null;
  // 放行期间指针在页面上，不画悬停高亮。
  const hoverBox = !selection && !passing && hover ? boxOf(hover) : null;
  const picked = selectedElements(selection);
  const statusAt = hidden ? shotStatusPosition(selectedBox, bounds) : null;
  const onPick = (target: Element | null, multi: boolean) => {
    const { next, overflow, keepComment } = clickSelection(selection, target, multi);
    if (overflow) {
      flash({ key: "htmlAnnotate.targetsLimit", title: "" });
      return;
    }
    select(next, { openComment: true, keepComment });
  };

  return (
    <>
      <button
        type="button"
        aria-pressed={active}
        data-testid="html-annotation-toggle"
        title={active ? t("htmlAnnotate.escHint") : t("htmlAnnotate.hint")}
        className={`${TOGGLE_CLASS} ${
          active
            ? "border-brand-500 bg-brand-500 text-on-accent"
            : "border-line bg-surface-elevated text-fg-muted hover:text-fg"
        } ${hidden ? SHOT_HIDDEN_CLASS : ""}`}
        onClick={() => (active ? exit() : setActive(true))}
      >
        <MousePointerClick size={14} aria-hidden="true" />
        <span>{active ? t("htmlAnnotate.toggleOff") : t("htmlAnnotate.toggle")}</span>
      </button>
      {feedback && (
        <span
          role="status"
          className={`absolute right-3 top-12 z-40 rounded-md bg-surface-elevated px-2.5 py-1 text-caption text-fg shadow-md ${
            hidden ? SHOT_HIDDEN_CLASS : ""
          }`}
        >
          {t(feedback.key, {
            title: feedback.title,
            max: HTML_ANNOTATION_MAX_PER_MESSAGE,
            maxTargets: HTML_ANNOTATION_MAX_TARGETS,
            maxKb: HTML_ANNOTATION_SHOT_MAX_KIB,
            maxMb: HTML_ANNOTATION_SHOT_TOTAL_MAX_MIB,
          })}
        </span>
      )}
      {active && (
        <div
          ref={overlayRef}
          data-testid="html-annotation-overlay"
          tabIndex={-1}
          aria-busy={hidden}
          data-passing={passing || undefined}
          className={`absolute inset-0 z-20 outline-none ${hidden ? "cursor-wait" : "cursor-crosshair"} ${
            passing ? "pointer-events-none" : ""
          }`}
          onPointerDown={drag.onPointerDown}
          onPointerUp={drag.onPointerUp}
          onPointerCancel={drag.onPointerCancel}
          onPointerMove={(event) => {
            if (drag.onPointerMove(event)) {
              setHover(null);
              return;
            }
            if (!commentOpen && !busy)
              setHover(hitTest(event.clientX, event.clientY, event.currentTarget));
          }}
          onPointerLeave={() => setHover(null)}
          onWheel={(event) => forwardWheel(event.deltaX, event.deltaY)}
          onClick={(event) => {
            // 刚拖完一个框（或 Esc 取消了拖拽）：这次 click 是拖拽的尾巴，不再点选。
            if (drag.consumeClick()) return;
            // 截图 / 保存期间覆盖层仍拦着指针，点击不换元素。
            if (busy) return;
            const target = hitTest(event.clientX, event.clientY, event.currentTarget);
            onPick(target, event.shiftKey || event.ctrlKey || event.metaKey);
          }}
        >
          {/* 截图时只拿掉会进画面的标记，覆盖层本身留着拦指针、显示「截图中」。 */}
          <div
            data-testid="html-annotation-marks"
            className={`contents ${hidden ? SHOT_HIDDEN_CLASS : ""}`}
          >
            <PinMarkers pins={pins} locate={locate} scroll={scroll} />
            {hover && hoverBox && (
              <HighlightBox box={hoverBox} label={elementLabel(hover)} selected={false} />
            )}
            {picked.map((el, index) => (
              <HighlightBox key={index} box={boxOf(el)} label={elementLabel(el)} selected />
            ))}
            {selection?.kind === "area" && selectedBox && <AreaBox box={selectedBox} />}
            {drag.draft && <AreaBox box={drag.draft} />}
          </div>
          {statusAt && (
            <span
              data-testid="html-annotation-capturing"
              aria-live="polite"
              className="pointer-events-none absolute z-30 flex items-center justify-center rounded-full bg-surface-elevated text-caption text-fg-muted shadow-md"
              style={{ ...statusAt, width: SHOT_STATUS_WIDTH_PX, height: SHOT_STATUS_HEIGHT_PX }}
            >
              {t("htmlAnnotate.capturing")}
            </span>
          )}
          {selection && commentOpen && selectedBox && (
            <CommentBox
              key={pins.length}
              anchor={selectedBox}
              bounds={bounds}
              label={selectionLabelOf(selection, selectedBox, t)}
              saveLabel={isNewChat(selection) ? t("htmlAnnotate.saveNewChat") : undefined}
              busy={busy}
              suspended={hidden}
              comment={comment}
              onCommentChange={setComment}
              onSave={(text) => void onSave(selection, text)}
              onCancel={closeComment}
            />
          )}
        </div>
      )}
    </>
  );
}
