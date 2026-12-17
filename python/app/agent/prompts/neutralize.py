"""不可信正文里伪造标签的中和：`<tag` / `</tag` 的 `<` 换成全角 `＜`，模型读到的仍是原意。

与宿主 `src-tauri/src/peer/format.rs` 的 `neutralize` 逐字对齐（同一组测试向量见
`test_neutralize.py::test_matches_host_vector` 与 Rust `shared_vector_matches_sidecar`）：
标签名按 ASCII 不区分大小写的前缀比较，`<` 与名字之间只允许一个可选的 `/`，其它 `<` 原样保留。
"""

from __future__ import annotations

#: 需要中和的标签名前缀（小写）；与宿主 `GUARDED_TAG_PREFIXES` 取值、顺序一致。
GUARDED_TAG_PREFIXES: tuple[str, ...] = ("definition", "peer-message", "question")
NEUTRAL_LT = "＜"
_LT = "<"
_CLOSE = "/"


def _guarded(after: str) -> bool:
    name = after[1:] if after.startswith(_CLOSE) else after
    for prefix in GUARDED_TAG_PREFIXES:
        head = name[: len(prefix)]
        if head.isascii() and head.lower() == prefix:
            return True
    return False


def neutralize(text: str) -> str:
    """把受保护标签开头的 `<` 换成 `＜`；比较符、HTML 片段等其它 `<` 不动。"""
    parts = text.split(_LT)
    out = [parts[0]]
    for part in parts[1:]:
        out.append(NEUTRAL_LT if _guarded(part) else _LT)
        out.append(part)
    return "".join(out)
