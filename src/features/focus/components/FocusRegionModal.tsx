import { useCallback, useEffect, useRef, useState, type PointerEvent, type ReactNode } from "react";
import { Crop, EyeOff, RefreshCw, X } from "../../../shared/ui/icons";
import { useTranslation } from "react-i18next";
import {
  AppModal,
  AppModalBody,
  AppModalFooter,
  AppModalHeader,
} from "../../../shared/ui/AppModal";
import { CMD } from "../../../platform/commands";
import { invokeCmd } from "../../../platform/invoke";
import { logger } from "../../../platform/log";
import {
  EMPTY_FOCUS_REGIONS,
  MAX_FOCUS_MASKS,
  rectFromPoints,
  rectStyle,
  relativePoint,
  type FocusRegions,
  type RelativePoint,
} from "../focusRegions";
import type { FocusCandidate } from "../focusTargets";
import { useCandidateLabel } from "../useCandidateLabel";

const PREVIEW_WIDTH = 1280;

type Tool = "crop" | "mask";

/** 在目标的大图上拖框：裁切框只留一个，蒙版可画多块。 */
export function FocusRegionModal({
  candidate,
  initial,
  onSave,
  onCancel,
}: {
  candidate: FocusCandidate;
  initial: FocusRegions | null | undefined;
  onSave: (regions: FocusRegions | null) => void;
  onCancel: () => void;
}) {
  const { t } = useTranslation("chat");
  const label = useCandidateLabel()(candidate);
  const [regions, setRegions] = useState<FocusRegions>(() => ({
    crop: initial?.crop ?? null,
    masks: initial?.masks ?? [],
  }));
  const [tool, setTool] = useState<Tool>(regions.crop ? "mask" : "crop");
  /** `undefined` = 还在取；`null` = 取不到。 */
  const [preview, setPreview] = useState<string | null | undefined>(undefined);
  const [drag, setDrag] = useState<{ from: RelativePoint; to: RelativePoint } | null>(null);
  const surfaceRef = useRef<HTMLDivElement>(null);
  const masks = regions.masks ?? [];
  const masksFull = masks.length >= MAX_FOCUS_MASKS;

  const loadPreview = useCallback(async () => {
    setPreview(undefined);
    try {
      setPreview(
        await invokeCmd(CMD.FOCUS_PREVIEW, { target: candidate.target, maxWidth: PREVIEW_WIDTH }),
      );
    } catch (error) {
      logger.debug("focus region preview unavailable:", error);
      setPreview(null);
    }
  }, [candidate.target]);

  useEffect(() => {
    void loadPreview();
  }, [loadPreview]);

  const pointAt = (event: PointerEvent) => {
    const bounds = surfaceRef.current?.getBoundingClientRect();
    return bounds ? relativePoint(event.clientX, event.clientY, bounds) : { x: 0, y: 0 };
  };

  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || (tool === "mask" && masksFull)) return;
    event.currentTarget.setPointerCapture?.(event.pointerId);
    const point = pointAt(event);
    setDrag({ from: point, to: point });
  };
  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    if (drag) setDrag({ ...drag, to: pointAt(event) });
  };
  const onPointerUp = (event: PointerEvent<HTMLDivElement>) => {
    if (!drag) return;
    const rect = rectFromPoints(drag.from, pointAt(event));
    setDrag(null);
    if (!rect) return;
    setRegions((current) =>
      tool === "crop"
        ? { ...current, crop: rect }
        : { ...current, masks: [...(current.masks ?? []), rect].slice(0, MAX_FOCUS_MASKS) },
    );
  };

  const removeMask = (index: number) =>
    setRegions((current) => ({
      ...current,
      masks: (current.masks ?? []).filter((_, i) => i !== index),
    }));

  const draftRect = drag ? rectFromPoints(drag.from, drag.to) : null;
  const toolButton = (value: Tool, icon: ReactNode, text: string) => (
    <button
      type="button"
      onClick={() => setTool(value)}
      aria-pressed={tool === value}
      className={`flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-body transition-colors ${
        tool === value
          ? "bg-brand-500 text-on-accent"
          : "text-fg-muted hover:bg-surface-hover hover:text-fg"
      }`}
    >
      {icon}
      {text}
    </button>
  );

  return (
    <AppModal variant="workspace" onClose={onCancel}>
      <AppModalHeader
        title={t("focus.region.title", { name: label })}
        description={t("focus.region.note")}
        icon={<Crop size={16} className="text-brand-500" />}
        closeLabel={t("focus.region.cancel")}
      />
      <AppModalBody className="flex min-h-0 flex-col gap-3">
        <div className="flex flex-wrap items-center gap-2">
          {toolButton("crop", <Crop size={14} />, t("focus.region.toolCrop"))}
          {toolButton("mask", <EyeOff size={14} />, t("focus.region.toolMask"))}
          <span className="min-w-0 flex-1 text-caption text-fg-subtle">
            {tool === "crop"
              ? t("focus.region.hintCrop")
              : t("focus.region.hintMask", { count: MAX_FOCUS_MASKS })}
          </span>
          <button
            type="button"
            onClick={() => void loadPreview()}
            disabled={preview === undefined}
            className="flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-body text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg disabled:opacity-50"
          >
            <RefreshCw size={14} className={preview === undefined ? "animate-spin" : ""} />
            {t("focus.region.refresh")}
          </button>
        </div>

        <div className="flex min-h-0 flex-1 items-center justify-center rounded-lg bg-surface-active p-3">
          {preview ? (
            <div
              ref={surfaceRef}
              data-testid="focus-region-surface"
              className="relative max-h-full max-w-full cursor-crosshair touch-none select-none overflow-hidden"
              onPointerDown={onPointerDown}
              onPointerMove={onPointerMove}
              onPointerUp={onPointerUp}
              onPointerCancel={() => setDrag(null)}
            >
              <img
                src={preview}
                alt=""
                draggable={false}
                className="block max-h-[440px] max-w-full object-contain"
              />
              {regions.crop && (
                <div
                  className="pointer-events-none absolute border-2 border-brand-400"
                  style={{
                    ...rectStyle(regions.crop),
                    boxShadow: "0 0 0 9999px rgb(0 0 0 / 0.55)",
                  }}
                />
              )}
              {masks.map((mask, index) => (
                <div
                  key={`${mask.x}-${mask.y}-${index}`}
                  className="group absolute border border-danger bg-privacy-mask/85"
                  style={rectStyle(mask)}
                >
                  <button
                    type="button"
                    onPointerDown={(event) => event.stopPropagation()}
                    onClick={() => removeMask(index)}
                    aria-label={t("focus.region.removeMask")}
                    className="absolute right-0.5 top-0.5 rounded-full bg-privacy-mask/70 p-0.5 text-on-scrim"
                  >
                    <X size={10} />
                  </button>
                </div>
              ))}
              {draftRect && (
                <div
                  className={`pointer-events-none absolute border-2 border-dashed ${
                    tool === "crop" ? "border-brand-400" : "border-danger bg-privacy-mask/50"
                  }`}
                  style={rectStyle(draftRect)}
                />
              )}
            </div>
          ) : (
            <p className="text-center text-body text-fg-subtle">
              {preview === null ? t("focus.region.unavailable") : t("focus.region.loading")}
            </p>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-3 text-caption text-fg-muted">
          <span>
            {regions.crop ? t("focus.region.summaryCrop") : t("focus.region.summaryNoCrop")}
          </span>
          {regions.crop && (
            <button
              type="button"
              onClick={() => setRegions((current) => ({ ...current, crop: null }))}
              className="text-brand-500 hover:underline"
            >
              {t("focus.region.clearCrop")}
            </button>
          )}
          <span>{t("focus.region.summaryMasks", { count: masks.length })}</span>
        </div>
      </AppModalBody>
      <AppModalFooter align="between">
        <button
          type="button"
          onClick={() => setRegions(EMPTY_FOCUS_REGIONS)}
          className="rounded-lg px-3 py-2 text-body text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg"
        >
          {t("focus.region.clearAll")}
        </button>
        <div className="flex gap-3">
          <button
            type="button"
            onClick={onCancel}
            className="rounded-lg px-4 py-2 text-body text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg"
          >
            {t("focus.region.cancel")}
          </button>
          <button
            type="button"
            onClick={() => onSave(regions)}
            className="rounded-lg bg-brand-500 px-4 py-2 text-body text-on-accent transition-opacity hover:opacity-90"
          >
            {t("focus.region.save")}
          </button>
        </div>
      </AppModalFooter>
    </AppModal>
  );
}
