/**
 * 横向缩略图条（产物卡方案 C）：一行正好 4 块，超出横向滚动，两端出渐隐和箭头。
 *
 * 键盘：条本身可聚焦（Tab 进来），左右键滚一块；焦点在某一块上时左右键移到相邻一块，
 * Home / End 到第一块 / 最后一块，移过去的那块自动滚进可视区。箭头按钮只给鼠标用（不进 Tab 序）。
 */
import { useCallback, useEffect, useRef, useState, type KeyboardEvent } from "react";
import { useTranslation } from "react-i18next";
import { ChevronLeft, ChevronRight } from "../../shared/ui/icons";
import { ARTIFACT_TILE_ATTR, ArtifactTile } from "./ArtifactTile";
import {
  ARTIFACT_GALLERY_ICON_SIZE,
  ARTIFACT_STRIP_ARROW_LEFT_CLASS,
  ARTIFACT_STRIP_ARROW_RIGHT_CLASS,
  ARTIFACT_STRIP_EDGE_EPSILON_PX,
  ARTIFACT_STRIP_FADE_LEFT_CLASS,
  ARTIFACT_STRIP_FADE_RIGHT_CLASS,
  ARTIFACT_STRIP_SCROLLER_CLASS,
  ARTIFACT_STRIP_STEP_PX,
} from "./galleryConstants";
import type { ArtifactItem } from "./types";

interface StripEdges {
  left: boolean;
  right: boolean;
}

const NO_EDGES: StripEdges = { left: false, right: false };
const NAV_KEYS: ReadonlySet<string> = new Set(["ArrowLeft", "ArrowRight", "Home", "End"]);

function scrollStrip(el: HTMLElement, delta: number): void {
  if (typeof el.scrollBy === "function") el.scrollBy({ left: delta, behavior: "smooth" });
  else el.scrollLeft += delta;
}

function edgesOf(el: HTMLElement): StripEdges {
  return {
    left: el.scrollLeft > ARTIFACT_STRIP_EDGE_EPSILON_PX,
    right: el.scrollLeft + el.clientWidth < el.scrollWidth - ARTIFACT_STRIP_EDGE_EPSILON_PX,
  };
}

/** 按键对应的目标下标；`current` 为 -1 表示焦点在条本身。 */
function targetIndex(key: string, current: number, count: number): number {
  if (key === "Home") return 0;
  if (key === "End") return count - 1;
  const next = key === "ArrowLeft" ? current - 1 : current + 1;
  return Math.min(Math.max(next, 0), count - 1);
}

export function ArtifactStrip({ items, label }: { items: ArtifactItem[]; label: string }) {
  const { t } = useTranslation("artifacts");
  const scrollerRef = useRef<HTMLDivElement>(null);
  const [edges, setEdges] = useState<StripEdges>(NO_EDGES);

  const updateEdges = useCallback(() => {
    const el = scrollerRef.current;
    if (!el) return;
    const next = edgesOf(el);
    setEdges((prev) => (prev.left === next.left && prev.right === next.right ? prev : next));
  }, []);

  useEffect(() => {
    updateEdges();
    const el = scrollerRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(updateEdges);
    observer.observe(el);
    return () => observer.disconnect();
  }, [updateEdges, items.length]);

  const page = (direction: -1 | 1) => {
    const el = scrollerRef.current;
    if (!el) return;
    // 一次翻过可视区里完整的几块，留一块做衔接；可视区太窄时至少滚一块。
    const span = Math.max(ARTIFACT_STRIP_STEP_PX, el.clientWidth - ARTIFACT_STRIP_STEP_PX);
    scrollStrip(el, direction * span);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (!NAV_KEYS.has(event.key)) return;
    const el = scrollerRef.current;
    if (!el) return;
    const tiles = Array.from(el.querySelectorAll<HTMLElement>(`[${ARTIFACT_TILE_ATTR}]`));
    if (tiles.length === 0) return;
    const target = event.target as Node;
    const current = tiles.findIndex((tile) => tile.contains(target));
    event.preventDefault();
    if (current < 0 && (event.key === "ArrowLeft" || event.key === "ArrowRight")) {
      scrollStrip(el, event.key === "ArrowLeft" ? -ARTIFACT_STRIP_STEP_PX : ARTIFACT_STRIP_STEP_PX);
      return;
    }
    const next = tiles[targetIndex(event.key, current, tiles.length)];
    next.focus();
    next.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  };

  return (
    <div className="relative" data-testid="artifact-strip">
      <div
        ref={scrollerRef}
        role="list"
        aria-label={label}
        tabIndex={0}
        className={`${ARTIFACT_STRIP_SCROLLER_CLASS} focus:outline-none focus-visible:ring-2 focus-visible:ring-focus`}
        onScroll={updateEdges}
        onKeyDown={onKeyDown}
      >
        {items.map((item, index) => (
          <div role="listitem" className="shrink-0" key={item.id ?? `${item.storedPath}-${index}`}>
            <ArtifactTile item={item} />
          </div>
        ))}
      </div>
      {edges.left ? (
        <>
          <span className={ARTIFACT_STRIP_FADE_LEFT_CLASS} aria-hidden="true" />
          <button
            type="button"
            tabIndex={-1}
            className={ARTIFACT_STRIP_ARROW_LEFT_CLASS}
            aria-label={t("strip.scrollLeft")}
            title={t("strip.scrollLeft")}
            onClick={() => page(-1)}
          >
            <ChevronLeft size={ARTIFACT_GALLERY_ICON_SIZE} aria-hidden="true" />
          </button>
        </>
      ) : null}
      {edges.right ? (
        <>
          <span className={ARTIFACT_STRIP_FADE_RIGHT_CLASS} aria-hidden="true" />
          <button
            type="button"
            tabIndex={-1}
            className={ARTIFACT_STRIP_ARROW_RIGHT_CLASS}
            aria-label={t("strip.scrollRight")}
            title={t("strip.scrollRight")}
            onClick={() => page(1)}
          >
            <ChevronRight size={ARTIFACT_GALLERY_ICON_SIZE} aria-hidden="true" />
          </button>
        </>
      ) : null}
    </div>
  );
}
