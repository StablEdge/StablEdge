import { useTranslation } from "react-i18next";
import type { useComposerResize } from "./useComposerResize";
import {
  COMPOSER_DEFAULT_STOP_LINES,
  COMPOSER_SINGLE_STOP,
  type ComposerHeightStop,
} from "./composerResizeStops";

type ComposerResize = ReturnType<typeof useComposerResize>;

function useStopLabel(): (stop: ComposerHeightStop) => string {
  const { t } = useTranslation("chat");
  return (stop) => {
    if (stop === "max") return t("composer.resize.max");
    if (stop === COMPOSER_SINGLE_STOP) return t("composer.resize.single");
    if (stop === COMPOSER_DEFAULT_STOP_LINES) return t("composer.resize.default");
    return t("composer.resize.lines", { n: stop });
  };
}

/**
 * 输入框顶边的拖动条（P-039）：平时只是一条看不见的热区，悬停或拖动时出一根短横条；
 * 拖动中在上方提示松手会落到哪一档（一行 / 默认 / N 行 / 最高）。双击回默认。
 */
export function ComposerResizeGrip({ resize }: { resize: ComposerResize }) {
  const { t } = useTranslation("chat");
  const stopLabel = useStopLabel();
  const dragging = resize.drag !== null;
  return (
    <div
      role="separator"
      aria-orientation="horizontal"
      aria-label={t("composer.resize.grip")}
      title={t("composer.resize.grip")}
      data-testid="composer-resize-grip"
      data-dragging={dragging ? "" : undefined}
      className="group absolute inset-x-10 -top-1.5 z-20 flex h-3 cursor-ns-resize touch-none select-none justify-center"
      {...resize.gripProps}
    >
      <span
        className={`mt-1 h-1 w-8 rounded-full transition-colors ${
          dragging ? "bg-fg-muted" : "bg-transparent group-hover:bg-fg-subtle"
        }`}
      />
      {resize.drag ? (
        <span
          data-testid="composer-resize-tip"
          className="pointer-events-none absolute bottom-full mb-1 rounded-chat-control bg-chat-inset px-2 py-0.5 text-micro text-fg-secondary"
        >
          {stopLabel(resize.drag.target)}
        </span>
      ) : null}
    </div>
  );
}
