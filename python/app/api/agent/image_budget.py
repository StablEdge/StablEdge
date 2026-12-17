"""human 消息里用户附件图片的额度分配（自 `message_builder` 拆出）。

两类失败必须分开：

- payload **无法恢复**（`resolve_attachment_block` 返回 ``block is None``）：抛结构化 422
  `ImageAttachmentRecoveryRequired`，前端提示重新附加；
- 图片完好、只是**超出额度**：不是恢复失败，重新附图也没用。跳过放不下的图片（按附件顺序
  尽量放入），原位留中性占位；当前轮再在最后一张图片之后加一行汇总，让模型如实转达。

占位与汇总都落在 ``</definition-body>`` 之前，按协议属于 body，所以文案是中性的附件描述，
不自称系统通知（文案单一来源：`image_media_constants`）。

跨轮总额（`REQUEST_IMAGE_BUDGET`）由整个请求的三类图片共用：当前轮用户图片、历史轮用户图片、
工具截图回放（`image_injection_replay`）。`allocate_request_images` 先分配当前轮（按单条规则，
可跳过大图继续放小图），其余带图消息按它们在最终消息序列里的位置**由新到旧**统一分配：同一轮里
用户图在前、该轮工具截图在后，所以截图比同轮用户图新。任何一张放不下时额度即耗尽，它以及所有
更早的图片都只留原位占位，不再读盘解码，也就不会触发 422。

为什么不是「当前轮 → 全部回放 → 全部历史用户图」：回放和历史用户图在时间线上交错，按类别分段
会出现「上一轮刚附的图被丢、十轮前的截图还在」，丢弃边界也不止一条。按位置统一由新到旧，丢的
永远是最早的一段，边界只有一条，prompt cache 的失效点也最靠后。

已知取舍：总额超出以后，每新增一轮图片，这条丢弃边界都会后移，较早消息的内容随之改变，prompt
cache 从变化的位置开始失效。只有超过总额时才会发生，这次接受这个代价。
"""

from __future__ import annotations

import os
from collections.abc import Callable, Sequence
from typing import Any

from fastapi import HTTPException

from app.primitives.messages import BaseMessage, HumanMessage

from .contracts import ImageAttachment
from .image_attachment_media import resolve_attachment_block
from .image_media_constants import (
    IMAGE_NOT_SENT_NOTE_TEMPLATE,
    IMAGE_OVER_LIMIT_SUMMARY_TEMPLATE,
    IMAGE_OVER_MESSAGE_LIMIT_REASON,
    IMAGE_OVER_REQUEST_LIMIT_REASON,
    IMAGE_REPLAY_OVER_REQUEST_LIMIT_REASON,
)
from .image_payload_store import REQUEST_IMAGE_BUDGET, TOTAL_IMAGE_BUDGET

ImageBlocks = list[dict[str, Any]]
#: 与 `image_payload_store` 产出的 data URL 同形（图片块只存 media_type + base64 正文）。
_DATA_URL_PREFIX_TEMPLATE = "data:{media_type};base64,"


class RequestImageBudget:
    """整个请求剩余的图片额度；当前轮之外的图片放不下时耗尽，更早的图片不再解析。"""

    def __init__(self, total: int) -> None:
        self.remaining = total
        self.exhausted = False

    def admits(self) -> bool:
        """读 payload 之前先问：额度归零或已耗尽时返回 False，调用方直接留占位。"""
        if self.remaining <= 0:
            self.exhausted = True
        return not self.exhausted

    def fits(self, size: int) -> bool:
        """放不下时耗尽（单一丢弃边界：不再往后试更小的图），返回 False；不扣额度。"""
        if size > self.remaining:
            self.exhausted = True
        return not self.exhausted

    def take(self, size: int) -> bool:
        """放得下就扣额度并返回 True；否则同 ``fits``。"""
        if not self.admits() or not self.fits(size):
            return False
        self.remaining -= size
        return True

    def checkpoint(self) -> tuple[int, bool]:
        return self.remaining, self.exhausted

    def rollback(self, checkpoint: tuple[int, bool]) -> None:
        self.remaining, self.exhausted = checkpoint


DeferredImageFactory = Callable[[RequestImageBudget | None], BaseMessage | None]


class DeferredImageMessages:
    """带图消息先放占位，整条消息序列（含工具截图回放）定下来后再按位置由新到旧分配总额。

    占位是空内容的 HumanMessage，按对象身份登记（配对修复与回放都原样保留非工具消息对象）。
    工厂只在 ``materialize`` 时调用，此前不读任何 payload；产出的消息沿用占位的 ``id``（前端锚点），
    工厂返回 None 时删掉占位。
    """

    def __init__(self) -> None:
        self._slots: dict[int, tuple[BaseMessage, DeferredImageFactory]] = {}

    def defer(self, factory: DeferredImageFactory) -> HumanMessage:
        placeholder = HumanMessage(content=[])
        self._slots[id(placeholder)] = (placeholder, factory)
        return placeholder

    def defer_human(
        self, build: Callable[..., HumanMessage], attachments: list[ImageAttachment] | None, ctx: dict[str, str]
    ) -> HumanMessage:
        """历史 human 消息；不带图时直接构造。``build(image_blocks=...)`` 是已绑好正文的构造函数，
        ``ctx`` 为 thread_id / stream_id / model_key。"""
        if not attachments:
            return build(image_blocks=None)

        def factory(budget: RequestImageBudget | None) -> HumanMessage:
            return build(image_blocks=message_image_blocks(attachments, historical=True, request_budget=budget, **ctx))

        return self.defer(factory)

    def materialize(self, messages: Sequence[BaseMessage], budget: RequestImageBudget) -> list[BaseMessage]:
        out = list(messages)
        for index in range(len(out) - 1, -1, -1):
            slot = self._slots.get(id(out[index]))
            if slot is None or slot[0] is not out[index]:
                continue
            built = slot[1](budget)
            if built is None:
                del out[index]
                continue
            built.id = out[index].id
            out[index] = built
        return out


IMAGE_RECOVERY_ERROR_CODE = "image_attachment_recovery_required"


class ImageAttachmentRecoveryRequired(HTTPException):
    """图片 payload 无法稳定恢复；必须在进入 DAB 前终止本轮。"""

    def __init__(self, att: ImageAttachment, *, position: int, historical: bool) -> None:
        phase = "history" if historical else "current"
        super().__init__(
            status_code=422,
            detail={
                "code": IMAGE_RECOVERY_ERROR_CODE,
                "recoverable": True,
                "recovery_action": "reattach_images",
                "phase": phase,
                "missing_images": [{"name": att.name, "position": position}],
                "message": (
                    f"无法恢复{('历史' if historical else '当前')}图片“{att.name}”；"
                    "请求未发送给模型。请重新附加该图片后再试。"
                ),
            },
        )


def image_not_sent_block(att: ImageAttachment, reason: str) -> dict[str, str]:
    """被跳过的图片在原位置留下的占位（中性描述：文件名 + 原因）。"""
    return {"type": "text", "text": IMAGE_NOT_SENT_NOTE_TEMPLATE.format(name=att.name or att.path, reason=reason)}


def replay_image_not_sent_block(path: str, reason: str = IMAGE_REPLAY_OVER_REQUEST_LIMIT_REASON) -> dict[str, str]:
    """工具截图回放没发送时在图片原位置留的占位（中性描述：文件名 + 原因，默认是超出总额）。"""
    att = ImageAttachment(path=path, name=os.path.basename(path))
    return image_not_sent_block(att, reason)


def image_block_payload_size(block: dict[str, Any]) -> int:
    """原生图片块计入总额的大小，与用户图片同口径：对应 data URL（或 URL）的长度。"""
    source = block.get("source") or {}
    if source.get("type") != "base64":
        return len(source.get("url") or "")
    return len(_DATA_URL_PREFIX_TEMPLATE.format(media_type=source.get("media_type") or "")) + len(
        source.get("data") or ""
    )


def budget_image_blocks(
    content: Sequence[dict[str, Any]], paths: Sequence[str], budget: RequestImageBudget
) -> ImageBlocks:
    """已读出的回放附图逐张扣总额；放不下的换成原位占位。图片块与 ``paths`` 同序。"""
    out: ImageBlocks = []
    pending = iter(paths)
    for block in content:
        if block.get("type") != "image":
            out.append(block)
            continue
        path = next(pending, "")
        out.append(block if budget.take(image_block_payload_size(block)) else replay_image_not_sent_block(path))
    return out


def image_over_limit_summary_block(count: int) -> dict[str, str]:
    return {"type": "text", "text": IMAGE_OVER_LIMIT_SUMMARY_TEMPLATE.format(count=count)}


def message_image_blocks(
    image_attachments: list[ImageAttachment],
    *,
    thread_id: str,
    stream_id: str,
    model_key: str,
    historical: bool,
    request_budget: RequestImageBudget | None = None,
) -> ImageBlocks:
    """按附件顺序解析图片，单条消息内总量 ≤ `TOTAL_IMAGE_BUDGET`；返回放在两段文本之间的块。

    文本降级块（SVG / 非白名单）``b64_size`` 为 0，不占额度。放不下的图片跳过、继续尝试
    后面更小的图片；当前轮有跳过时末尾追加汇总，历史轮只留原位占位。

    带 ``request_budget`` 时同时扣跨轮总额：当前轮放不下按单条规则跳过；历史轮放不下则总额
    耗尽，这一张及更早的历史图片都不再解析。
    """
    blocks: ImageBlocks = []
    used = 0
    skipped = 0
    for position, att in enumerate(image_attachments):
        if historical and request_budget is not None and not request_budget.admits():
            blocks.append(image_not_sent_block(att, IMAGE_OVER_REQUEST_LIMIT_REASON))
            continue
        resolved = resolve_attachment_block(att, thread_id=thread_id, stream_id=stream_id, model_key=model_key)
        if resolved.block is None:
            raise ImageAttachmentRecoveryRequired(att, position=position, historical=historical)
        over_request = request_budget is not None and resolved.b64_size > request_budget.remaining
        if historical and over_request and request_budget is not None:
            request_budget.exhausted = True
            blocks.append(image_not_sent_block(att, IMAGE_OVER_REQUEST_LIMIT_REASON))
            continue
        if over_request or used + resolved.b64_size > TOTAL_IMAGE_BUDGET:
            blocks.append(image_not_sent_block(att, IMAGE_OVER_MESSAGE_LIMIT_REASON))
            skipped += 1
            continue
        used += resolved.b64_size
        if request_budget is not None:
            request_budget.remaining -= resolved.b64_size
        blocks.append(resolved.block)
    if skipped and not historical:
        blocks.append(image_over_limit_summary_block(skipped))
    return blocks


def allocate_request_images(
    messages: Sequence[BaseMessage],
    deferred: DeferredImageMessages,
    current: list[ImageAttachment] | None,
    *,
    thread_id: str,
    stream_id: str,
    model_key: str,
) -> tuple[ImageBlocks | None, list[BaseMessage]]:
    """按「当前轮 → 其余带图消息按位置由新到旧」分配整个请求的图片总额（理由见模块说明）。

    ``messages`` 是不含当前轮的完整序列（历史 human 与工具截图回放都已在 ``deferred`` 里
    登记占位）。返回当前轮的图片块（没有当前轮图片时为 None）与换好占位的消息序列。
    """
    budget = RequestImageBudget(REQUEST_IMAGE_BUDGET)
    ctx = {"thread_id": thread_id, "stream_id": stream_id, "model_key": model_key}
    current_blocks = message_image_blocks(current, historical=False, request_budget=budget, **ctx) if current else None
    return current_blocks, deferred.materialize(messages, budget)
