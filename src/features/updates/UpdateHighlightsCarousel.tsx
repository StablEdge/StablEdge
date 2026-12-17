import { useEffect, useState } from "react";

import type { ReleaseImageData } from "../../generated/commands";
import { loadReleaseImage } from "../../api/releaseImages";
import logoIcon from "../../assets/se.svg";
import { logger } from "../../platform/log";

const AUTO_ADVANCE_MS = 4000;

/**
 * 更新亮点竖向灯箱：图片纵向轮播、自动下滚、悬停暂停、右侧指示点。
 * 图片 URL 契约由管理端（DAB）下发，缺省时展示品牌占位面板。
 */
export function UpdateHighlightsCarousel({ images }: { images: string[] }) {
  const [index, setIndex] = useState(0);
  const [paused, setPaused] = useState(false);
  const [resolvedImages, setResolvedImages] = useState<Array<ReleaseImageData | null>>([]);
  const visibleImages = resolvedImages.filter((image): image is ReleaseImageData => image !== null);
  const count = visibleImages.length;

  useEffect(() => {
    setIndex(0);
  }, [images]);

  useEffect(() => {
    let active = true;
    setResolvedImages(images.map(() => null));
    images.forEach((url, imageIndex) => {
      void loadReleaseImage(url)
        .then((image) => {
          if (!active) return;
          setResolvedImages((current) => {
            const next = [...current];
            next[imageIndex] = image;
            return next;
          });
        })
        .catch((reason) => {
          logger.warn("[updates] release image host load failed", {
            host: hostnameForLog(url),
            reason,
          });
        });
    });
    return () => {
      active = false;
    };
  }, [images]);

  useEffect(() => {
    if (paused || count <= 1) return;
    const timer = setInterval(() => {
      setIndex((current) => (current + 1) % count);
    }, AUTO_ADVANCE_MS);
    return () => clearInterval(timer);
  }, [paused, count]);

  if (count === 0) {
    return (
      <div className="flex h-full w-full items-center justify-center bg-gradient-to-br from-brand-500/15 via-surface-active to-brand-500/5">
        <img src={logoIcon} alt="" className="size-16 opacity-40" draggable={false} />
      </div>
    );
  }

  return (
    <div
      className="relative h-full w-full overflow-hidden"
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
    >
      <div
        className="h-full w-full transition-transform duration-500 ease-out"
        style={{ transform: `translateY(-${index * 100}%)` }}
      >
        {visibleImages.map((image, i) => (
          <div key={`${i}-${image.sourceHost}`} className="h-full w-full">
            <img
              src={image.dataUrl}
              alt=""
              draggable={false}
              className="h-full w-full select-none object-cover"
              loading={i === 0 ? "eager" : "lazy"}
              onError={() => {
                logger.warn("[updates] resolved release image failed to render", {
                  host: image.sourceHost,
                  status: "data-url-render-failed",
                  mime: image.mime,
                  bytes: image.bytes,
                });
              }}
            />
          </div>
        ))}
      </div>

      {count > 1 ? (
        <div className="absolute right-3 top-1/2 flex -translate-y-1/2 flex-col gap-1.5">
          {visibleImages.map((_, i) => (
            <button
              key={i}
              type="button"
              aria-label={`${i + 1}/${count}`}
              onClick={() => setIndex(i)}
              className={`size-1.5 rounded-full transition-all ${
                i === index ? "h-4 bg-on-scrim shadow-sm" : "bg-on-scrim/50 hover:bg-on-scrim/80"
              }`}
            />
          ))}
        </div>
      ) : null}
    </div>
  );
}

function hostnameForLog(raw: string): string {
  try {
    return new URL(raw).hostname || "<invalid>";
  } catch {
    return "<invalid>";
  }
}
