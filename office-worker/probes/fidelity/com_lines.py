"""用 COM 逐段取行：每行起始字符（段内偏移）、所在页、行顶 Y（相对页顶，磅）。

Range.Information：3 = 所在页（wdActiveEndPageNumber），6 = 相对页面的垂直位置（行顶），
5 = 相对页面的水平位置，12 = 是否在表格内。段内 (页, Y) 单调递增，所以用倍增 + 二分找每行起点；
分栏文档里同一页的 Y 会回退，改为逐字线性扫描并结合 X 回退判断换行。
"""

import hashlib

WD_PAGE = 3
WD_HPOS = 5
WD_VPOS = 6
WD_IN_TABLE = 12
GALLOP_START = 16
CONTROL_CHARS = {"\r", "\x07", "\x0b", "\x0c", "\x01", "\x02", "\x05", "\x13", "\x14", "\x15"}
WHITESPACE = {" ", "\u3000", "\t", "\u00a0"}


def norm(text: str) -> str:
    """比较口径：去掉控制符与空白（各端对空格、制表、段落标记的计数不同）。"""
    return "".join(ch for ch in text if ch not in CONTROL_CHARS and ch not in WHITESPACE)


def text_hash(text: str) -> str:
    return hashlib.sha1(norm(text).encode("utf-8")).hexdigest()[:10]


class LineScanner:
    def __init__(self, doc, linear: bool):
        self.doc = doc
        self.linear = linear
        self.calls = 0

    def key(self, pos: int) -> tuple[int, float]:
        rng = self.doc.Range(pos, pos)
        self.calls += 2
        return int(rng.Information(WD_PAGE)), round(float(rng.Information(WD_VPOS)), 2)

    def hpos(self, pos: int) -> float:
        self.calls += 1
        return float(self.doc.Range(pos, pos).Information(WD_HPOS))

    def _next_change(self, cur: int, end: int, k0) -> int:
        """[cur, end) 里第一个 key != k0 的位置；没有则返回 end。"""
        step = GALLOP_START
        lo = cur
        while True:
            probe = lo + step
            if probe >= end:
                if self.key(end - 1) == k0:
                    return end
                hi = end - 1
                break
            if self.key(probe) == k0:
                lo = probe
                step *= 2
            else:
                hi = probe
                break
        while hi - lo > 1:
            mid = (lo + hi) // 2
            if self.key(mid) == k0:
                lo = mid
            else:
                hi = mid
        return hi

    def lines(self, start: int, end: int) -> list[dict]:
        """段落 [start, end)（不含段落标记）的行；空段返回段落标记所在的一行。"""
        if end <= start:
            page, y = self.key(start)
            return [{"offset": 0, "page": page, "y": y}]
        if self.linear:
            return self._linear(start, end)
        out = []
        cur = start
        while cur < end:
            k0 = self.key(cur)
            out.append({"offset": cur - start, "page": k0[0], "y": k0[1]})
            cur = self._next_change(cur, end, k0)
        return out

    def _linear(self, start: int, end: int) -> list[dict]:
        out = []
        prev = None
        prev_x = None
        for pos in range(start, end):
            k = self.key(pos)
            x = self.hpos(pos)
            if prev is None or k != prev or (prev_x is not None and x < prev_x - 1):
                out.append({"offset": pos - start, "page": k[0], "y": k[1]})
            prev, prev_x = k, x
        return out


def _visible(raw: str, start: int, hidden: list[tuple[int, int]]) -> str:
    """去掉最终版里不显示的字符（删除 / 移出修订），Range.Text 仍包含它们。"""
    if not hidden:
        return raw
    end = start + len(raw)
    spans = [(max(a, start), min(b, end)) for a, b in hidden if a < end and b > start]
    if not spans:
        return raw
    return "".join(ch for i, ch in enumerate(raw) if not any(a <= start + i < b for a, b in spans))


def scan_paragraphs(doc, linear: bool, keep_text: bool, max_pages: int | None = None,
                    hidden: list[tuple[int, int]] | None = None) -> tuple[list[dict], int]:
    """max_pages：只扫前 N 页（超长文档冒烟），段落起始页超过 N 就停。
    hidden：最终版不显示的字符区间（绝对位置），哈希与行偏移都不计它们。"""
    hidden = hidden or []
    scanner = LineScanner(doc, linear)
    paragraphs = []
    para = doc.Paragraphs(1) if doc.Paragraphs.Count else None
    index = 0
    while para is not None:
        index += 1
        rng = para.Range
        para = para.Next()
        start, end = rng.Start, rng.End
        if max_pages and scanner.key(start)[0] > max_pages:
            break
        text = rng.Text or ""
        body_end = end - 1 if text.endswith(("\r", "\x07")) else end
        raw = text[: body_end - start]
        shown = _visible(raw, start, hidden)
        item = {
            "index": index - 1,
            "start": start,
            "len": len(norm(shown)),
            "hash": text_hash(shown),
            "inTable": bool(rng.Information(WD_IN_TABLE)),
            "lines": scanner.lines(start, body_end),
        }
        # 行起点换算成比较口径（去控制符与空白、去隐藏修订）下的偏移。
        for line in item["lines"]:
            line["normOffset"] = len(norm(_visible(raw[: line["offset"]], start, hidden)))
        if hidden and len(item["lines"]) > 1:
            # 隐藏字符与前一可见字符同位置，可能产生偏移相同的假行：合并。
            merged = [item["lines"][0]]
            for line in item["lines"][1:]:
                if line["normOffset"] == merged[-1]["normOffset"]:
                    continue
                merged.append(line)
            item["lines"] = merged
        if keep_text:
            item["text"] = norm(shown)
        paragraphs.append(item)
    return paragraphs, scanner.calls
