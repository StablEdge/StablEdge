"""Image OSS persistence projection helpers.

The application service's success path optionally uploads provider
responses to hub-owned OSS and records the upload before billing. The
projection helper here rebinds the post-OSS-persist URLs into the
domain :class:`ImageGenerationResult` so the downstream billing and
response-projection layers see a single source of truth ("``result``
points at hub-side bytes if OSS persist ran, provider bytes
otherwise").

Extracted in P1-3 so the wire-shape behaviour stays unit-testable
without standing up the full application service graph.
"""

from __future__ import annotations

from stabledge_mh.domain.models.image_generation_result import (
    ImageGenerationResult,
    ImageItem,
)


def apply_oss_urls(
    *,
    result: ImageGenerationResult,
    oss_urls: list[str],
    thumbnail_oss_urls: list[str],
    record_id: str,
    keep_b64_json: bool,
) -> ImageGenerationResult:
    """Replace each ``b64_json`` image item with its OSS URL counterpart.

    Items that did not produce an OSS URL (e.g. provider returned a
    URL response without ``b64_json``) are passed through verbatim so
    existing URLs survive. ``keep_b64_json`` mirrors the
    ``response_format=b64_json`` semantics: when true, both fields
    coexist on the item; when false, ``b64_json`` is cleared once an
    OSS URL is available.
    """
    if not oss_urls:
        result.record_id = record_id
        return result

    url_iter = iter(oss_urls)
    thumbnail_iter = iter(thumbnail_oss_urls)
    new_items: list[ImageItem] = []
    for item in result.images:
        if item.b64_json or item.url:
            try:
                oss_url = next(url_iter)
                thumbnail_url = next(thumbnail_iter)
            except StopIteration:
                new_items.append(item)
                continue
            new_items.append(
                ImageItem(
                    url=oss_url,
                    b64_json=item.b64_json if keep_b64_json else None,
                    thumbnail_url=thumbnail_url,
                    revised_prompt=item.revised_prompt,
                )
            )
        else:
            new_items.append(item)
    result.images = new_items
    result.record_id = record_id
    return result


__all__ = ["apply_oss_urls"]
