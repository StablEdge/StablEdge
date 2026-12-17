import { CircleSlash, ImageOff, Loader2, Sparkles } from "../../../shared/ui/icons";
import type { CSSProperties, ReactNode } from "react";
import { useTranslation } from "react-i18next";
import {
  TOOL_ICON_SIZE_SMALL,
  TOOL_STATUS_INTERRUPTED,
  TOOL_STATUS_RUNNING,
  TOOL_STATUS_SUCCESS,
} from "../constants";
import { isFailedToolStatus, type ToolCallStatus } from "./ToolCallCards";
import { truncateToolOutput } from "./truncateToolOutput";
import { cleanToolErrorText } from "../../../features/chat/tool-output/toolOutputDisplay";
import { TEAM_BILLING } from "../../../flavor/teamBilling";
import { TEAM_AUTH } from "../../../flavor/teamAuth";
import { CreativePromptOverlay } from "./CreativePromptOverlay";
import { ToolImageGrid } from "./ToolImageGrid";
import { TOOL_IMAGE_GRID_MAX_COLUMNS, type CreativeImageCardInfo } from "./toolImages";
import {
  TOOL_IMAGE_GRID_CELL_CLASS,
  TOOL_IMAGE_GRID_FRAME_CLASS,
  TOOL_IMAGE_HIDE_WHEN_ALL_FAILED_CLASS,
  TOOL_IMAGE_RATIO_PLACEHOLDER_WIDTH_CLASS,
  TOOL_IMAGE_RATIO_VAR,
  TOOL_IMAGE_SINGLE_FRAME_CLASS,
} from "./toolImageLayout";

/** 生图被个人身份门槛拦下（余额不足 402 / 未实名 403）时换成一句说明加对应入口；其余失败返回 null。 */
function creativeRefusalNotice(output: string | undefined): ReactNode {
  const { BalanceInsufficientNotice, isPersonalBalanceInsufficient } = TEAM_BILLING;
  if (isPersonalBalanceInsufficient(output)) return <BalanceInsufficientNotice />;
  if (TEAM_AUTH.isRealNameRequiredToolOutput(output)) return <TEAM_AUTH.RealNameRequiredNotice />;
  return null;
}

const CREATIVE_PLACEHOLDER_CLASS =
  "flex animate-pulse flex-col items-center justify-center gap-1.5 rounded-lg bg-surface-hover text-fg-subtle";
const CREATIVE_GRID_CELL_CLASS = `${CREATIVE_PLACEHOLDER_CLASS} ${TOOL_IMAGE_GRID_CELL_CLASS}`;
/**
 * 悬停浮层：右上角工具名（生图时跟模型名），底部提示词见 `CreativePromptOverlay`。
 * 图片失败收成一行提示时隐藏，免得压住文字。
 */
const LABEL_OVERLAY_CLASS = `pointer-events-none absolute right-1.5 top-1.5 flex items-center gap-1 rounded bg-scrim-soft px-1.5 py-0.5 text-micro text-on-scrim opacity-0 transition-opacity group-hover/image-tool:opacity-100 ${TOOL_IMAGE_HIDE_WHEN_ALL_FAILED_CLASS}`;
/** 右上角标签里模型名与「N 张」之间的分隔。 */
const LABEL_DETAIL_SEPARATOR = " · ";

/** `creative_image.aspect_ratio`（如 `16:9`）→ 宽 / 高；`auto` 等无法解析时按方图。 */
function parseAspect(aspectRatio: string): [number, number] {
  const m = aspectRatio.match(/^\s*(\d+(?:\.\d+)?)\s*[:/xX]\s*(\d+(?:\.\d+)?)\s*$/);
  const width = m ? Number(m[1]) : 0;
  const height = m ? Number(m[2]) : 0;
  return width > 0 && height > 0 ? [width, height] : [1, 1];
}

/**
 * 单张生图占位：按请求比例预估成图的显示尺寸（长边到缩略图边长、高度不超过单张上限）。
 * 宽高比写进 CSS 变量，宽度由 {@link TOOL_IMAGE_RATIO_PLACEHOLDER_WIDTH_CLASS} 算，高度由 aspect-ratio 推出，
 * 窄栏时随 max-w-full 一起缩。
 */
function singlePlaceholderStyle(aspectRatio: string): CSSProperties {
  const [width, height] = parseAspect(aspectRatio);
  return {
    aspectRatio: `${width} / ${height}`,
    [TOOL_IMAGE_RATIO_VAR]: width / height,
  } as CSSProperties;
}

function PlaceholderBody() {
  const { t } = useTranslation("chat");
  return (
    <>
      <Sparkles size={16} />
      <span className="flex items-center gap-1 text-micro">
        <Loader2 size={TOOL_ICON_SIZE_SMALL} className="animate-spin" />
        {t("tool.creatingImage")}
      </span>
    </>
  );
}

/** 生图占位与成图版式一致：单张按比例，多张是 1:1 方格。 */
function CreativePlaceholders({ count, aspectRatio }: { count: number; aspectRatio: string }) {
  if (count <= 1) {
    return (
      <div data-testid="creative-image-placeholders" className={TOOL_IMAGE_SINGLE_FRAME_CLASS}>
        <div
          className={`${CREATIVE_PLACEHOLDER_CLASS} ${TOOL_IMAGE_RATIO_PLACEHOLDER_WIDTH_CLASS} max-w-full`}
          style={singlePlaceholderStyle(aspectRatio)}
        >
          <PlaceholderBody />
        </div>
      </div>
    );
  }
  const columns = Math.min(count, TOOL_IMAGE_GRID_MAX_COLUMNS);
  return (
    <div
      data-testid="creative-image-placeholders"
      className={`grid gap-1.5 ${TOOL_IMAGE_GRID_FRAME_CLASS}`}
      style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }}
    >
      {Array.from({ length: columns }, (_, index) => (
        <div key={index} className={CREATIVE_GRID_CELL_CLASS}>
          <PlaceholderBody />
        </div>
      ))}
    </div>
  );
}

function InterruptedImageLine({ label }: { label: string }) {
  const { t } = useTranslation("chat");
  return (
    <div
      data-testid="image-tool-call-card"
      className="flex items-center gap-1.5 text-caption text-fg-subtle"
    >
      <CircleSlash size={TOOL_ICON_SIZE_SMALL} className="shrink-0" />
      {label && <span>{label}</span>}
      <span>{t("tool.status.interrupted")}</span>
    </div>
  );
}

/**
 * 图片类工具结果（截屏 / 网页截图 / 查看图片 / 视觉分析 / 创作图片）。
 *
 * 图片本身就是结果，所以不套工具卡框、不放工具头：工具名（`action_name` 或默认名）
 * 只在悬停时浮在右上角；视觉分析只展示首张图并把回答跟在下面；创作中按 `count` /
 * `aspect_ratio` 预先占位，模型名跟在工具名后，提示词悬停时浮在底部、点开看全文。
 */
export function ImageToolCallCard({
  label,
  detail,
  paths,
  output,
  status,
  analysisText,
  creative,
  hideLabel = false,
}: {
  label: string;
  detail?: string;
  paths: string[];
  output?: string;
  status: ToolCallStatus;
  /** 视觉分析类：产物即模型回答，直接展示。 */
  analysisText?: string;
  creative?: CreativeImageCardInfo;
  /** 外层已经显示过步骤名（如浏览器步骤线）时不再重复浮出。 */
  hideLabel?: boolean;
}) {
  const running = status === TOOL_STATUS_RUNNING;
  const failedText = isFailedToolStatus(status)
    ? (output && cleanToolErrorText(output)) || label
    : "";
  const showAnalysis = status === TOOL_STATUS_SUCCESS && !!analysisText;
  const visiblePaths = analysisText !== undefined ? paths.slice(0, 1) : paths;
  const single = visiblePaths.length > 0 ? visiblePaths.length === 1 : (creative?.count ?? 1) <= 1;
  const frameClass = single ? TOOL_IMAGE_SINGLE_FRAME_CLASS : TOOL_IMAGE_GRID_FRAME_CLASS;
  const caption = creative?.prompt
    ? { prompt: creative.prompt, ...(creative.model ? { model: creative.model } : {}) }
    : undefined;
  const labelDetail = [creative?.model, detail].filter(Boolean).join(LABEL_DETAIL_SEPARATOR);

  if (failedText) {
    // 个人余额不足 / 未实名被拒：换成一句说明加入口，不糊服务端原文。
    const refusal = creative ? creativeRefusalNotice(output) : null;
    return (
      <div
        data-testid="image-tool-call-card"
        className="flex items-start gap-1.5 text-caption text-danger"
      >
        <ImageOff size={TOOL_ICON_SIZE_SMALL} className="mt-0.5 shrink-0" />
        {refusal ?? (
          <span className="font-mono break-all whitespace-pre-wrap">
            {truncateToolOutput(failedText)}
          </span>
        )}
      </div>
    );
  }

  if (status === TOOL_STATUS_INTERRUPTED && visiblePaths.length === 0) {
    return <InterruptedImageLine label={hideLabel ? "" : label} />;
  }

  const showPlaceholders = running && creative && visiblePaths.length === 0;
  if (running && !showPlaceholders && visiblePaths.length === 0) {
    return (
      <div
        data-testid="image-tool-call-card"
        className="flex items-center gap-1.5 text-caption text-fg-subtle"
      >
        <Loader2 size={TOOL_ICON_SIZE_SMALL} className="animate-spin" />
        {!hideLabel && <span>{label}</span>}
      </div>
    );
  }

  return (
    <div data-testid="image-tool-call-card" className="space-y-1.5">
      <div className={`group/image-tool relative ${frameClass}`}>
        {showPlaceholders ? (
          <CreativePlaceholders count={creative.count} aspectRatio={creative.aspectRatio} />
        ) : (
          <ToolImageGrid paths={visiblePaths} reloadKey={status} caption={caption} />
        )}
        {!hideLabel && (
          <span className={LABEL_OVERLAY_CLASS}>
            <span>{label}</span>
            {labelDetail && <span className="text-on-scrim/70">{labelDetail}</span>}
          </span>
        )}
        {caption && <CreativePromptOverlay caption={caption} path={visiblePaths[0]} />}
      </div>
      {showAnalysis && (
        <div className="whitespace-pre-wrap break-words text-caption leading-relaxed text-fg-secondary">
          {analysisText}
        </div>
      )}
    </div>
  );
}
