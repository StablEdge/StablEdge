/**
 * ECharts 版 `ChartRenderer`：进入视口附近才动态加载运行时并建实例，离开就 dispose。
 *
 * 一段长对话里可能有几十张图；全部常驻会让每张图各占一个 canvas 和一份 zrender 动画循环。
 * 视口判定复用 `useNearViewport`（上下各留一个视口的预留带，滚到时通常已画好）。
 */
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { logger } from "../../../platform/log";
import { useNearViewport } from "../render-window/useNearViewport";
import type { ChartRendererProps } from "./chartRenderer";
import { readChartPalette } from "./chartPalette";
import { compileToEcharts } from "./compileToEcharts";
import type { MountedChart } from "./echartsRuntime";

type RuntimeState = "idle" | "ready" | "failed";

export function ChartCanvas({ spec, theme, size, onReady }: ChartRendererProps) {
  const { t } = useTranslation("chat");
  const [element, setElement] = useState<HTMLDivElement | null>(null);
  const near = useNearViewport(element);
  const [state, setState] = useState<RuntimeState>("idle");
  const mountedRef = useRef<MountedChart | null>(null);
  const onReadyRef = useRef(onReady);
  onReadyRef.current = onReady;

  useEffect(() => {
    if (!element || !near) return;
    let cancelled = false;
    void import("./echartsRuntime")
      .then(({ mountChart }) => {
        if (cancelled) return;
        const palette = readChartPalette(element);
        const mounted = mountChart(element, compileToEcharts(spec, palette));
        mountedRef.current = mounted;
        setState("ready");
        onReadyRef.current?.({ toPngDataUrl: () => mounted.toPngDataUrl(palette.surface) });
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        logger.warn("[chart] 渲染器加载失败", error);
        setState("failed");
      });
    return () => {
      cancelled = true;
      mountedRef.current?.dispose();
      mountedRef.current = null;
      onReadyRef.current?.(null);
    };
    // theme 变化时重建：配色从 CSS token 现读，切换明暗后要重新读一遍。
  }, [element, near, spec, theme]);

  if (state === "failed") {
    return <div className="px-3 py-2 text-caption text-fg-muted">{t("chart.loadFailed")}</div>;
  }
  return (
    <div
      ref={setElement}
      role="img"
      aria-label={spec.title ?? t("chart.ariaLabel")}
      data-chart-type={spec.type}
      style={{ height: size.height }}
      className="w-full"
    />
  );
}
