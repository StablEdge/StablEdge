"""样例 j：修订与批注（插入、删除、移动、格式修订、整段删除、表格行删除、批注串、密集与长批注）。"""

from corpus import cn
from ooxml_body import cell, comment_wrap, dele, ins, move, p, r, row, table
from ooxml_package import sect

INDENT = {"firstLineChars": 200, "firstLine": 420}


def revisions_inline():
    parts = [p([r("修订样例：插入、删除、移动与格式修订", b=True)], jc="center")]
    a, b = cn(1), cn(2)
    parts.append(p([r(a[:20]), ins(r("（含下属各分公司）")), r(a[20:])], **INDENT))
    parts.append(p([r(b[:15]), dele(b[15:35]), r(b[35:])], **INDENT))
    parts.append(p([r(cn(3)[:10]), dele("持续"), ins(r("全面")), r(cn(3)[10:])], **INDENT))
    parts.append(p([r(cn(4)[:30]), r(cn(4)[30:50], b=True, rprchange="王芳"), r(cn(4)[50:])], **INDENT))
    parts.append(p([move("本条款自发布之日起执行。", "move1", to=False), r(cn(5))], **INDENT))
    parts.append(p([r(cn(6)), move("本条款自发布之日起执行。", "move1", to=True)], **INDENT))
    parts.append(p([r(cn(7)[:12]), dele(cn(7)[12:60]), ins(r(cn(8)[:40])), r(cn(7)[60:])], **INDENT))
    for i in range(8):
        parts.append(p(cn(i + 8), **INDENT))
    parts.append(p([r(cn(9)[:25]), ins(r(cn(10))), r(cn(9)[25:])], **INDENT))
    return {"body": "".join(parts), "final_sect": sect(grid="lines")}


def revisions_paragraphs():
    parts = [p([r("修订样例：整段删除、连续多段删除、表格行删除", b=True)], jc="center")]
    parts.append(p(cn(0), **INDENT))
    parts.append(p([dele(cn(1))], mark_del="李娜", **INDENT))
    parts.append(p(cn(2), **INDENT))
    for i in range(3):
        parts.append(p([dele(cn(3 + i))], mark_del="李娜", **INDENT))
    parts.append(p(cn(6), **INDENT))
    parts.append(p([r(cn(7)[:30]), dele(cn(7)[30:])], mark_del="张伟", **INDENT))
    parts.append(p(cn(8), **INDENT))
    parts.append(p([ins(r(cn(9)))], mark=ins_mark(), **INDENT))
    widths = [1600, 3400, 3300]
    rows = [row([cell(t, w, shade="E7E6E6") for t, w in zip(["序号", "事项", "备注"], widths, strict=False)])]
    for i in range(6):
        cells = [cell(str(i + 1), widths[0]), cell(cn(i)[:16], widths[1]), cell(cn(i + 1)[:20], widths[2])]
        if i in (2, 3):
            texts = [str(i + 1), cn(i)[:16], cn(i + 1)[:20]]
            cells = [cell(f"<w:p>{dele(c)}</w:p>", w) for c, w in zip(texts, widths, strict=False)]
        rows.append(row(cells, deleted="李娜" if i in (2, 3) else None))
    parts.append(table(rows, widths))
    parts += [p(cn(i + 10), **INDENT) for i in range(4)]
    return {"body": "".join(parts), "final_sect": sect(grid="lines")}


def ins_mark() -> str:
    return '<w:ins w:id="9001" w:author="张伟" w:date="2026-11-10T09:30:00Z"/>'


def comments_basic():
    comments = [
        {"id": 0, "author": "王芳", "text": "这里的数据请再核实一下，与财务报表口径是否一致？"},
        {"id": 1, "author": "张伟", "text": "已与财务部核对，口径一致。", "parent": 0},
        {"id": 2, "author": "李娜", "text": "建议补充具体完成时限。", "done": True},
        {"id": 3, "author": "王芳", "text": "措辞偏口语化。"},
        {"id": 4, "author": "张伟", "text": "同意，另外“五落实”需要列明。"},
        {"id": 5, "author": "李娜", "text": "长批注：" + cn(1) + "\n" + cn(2) + "\n" + cn(3)},
    ]
    c = cn(1)
    parts = [p([r("批注样例", b=True)], jc="center")]
    parts.append(p([r(c[:8]), comment_wrap(0, r(c[8:30])), r(c[30:])], **INDENT))
    parts.append(p([r(cn(2)[:40]), comment_wrap(2, r(cn(2)[40:60])), r(cn(2)[60:])], **INDENT))
    parts.append(p([r(cn(3)[:10]), comment_wrap(3, comment_wrap(4, r(cn(3)[10:24]))), r(cn(3)[24:])], **INDENT))
    parts += [p(cn(i + 4), **INDENT) for i in range(3)]
    parts.append(p([comment_wrap(5, r(cn(8)[:16])), r(cn(8)[16:])], **INDENT))
    parts += [p(cn(i + 9), **INDENT) for i in range(6)]
    return {"body": "".join(parts), "final_sect": sect(grid="lines"), "comments": comments}


def comments_dense():
    comments, parts = [], [p([r("批注密集页", b=True)], jc="center")]
    authors = ["王芳", "张伟", "李娜"]
    for i in range(12):
        text = cn(i)
        cid = len(comments)
        comments.append({"id": cid, "author": authors[i % 3], "text": f"第{i + 1}条意见：" + cn(i + 5)[: 12 + (i % 4) * 14]})
        parts.append(p([r(text[:6]), comment_wrap(cid, r(text[6:14])), r(text[14:])], **INDENT))
    return {"body": "".join(parts), "final_sect": sect(grid="lines"), "comments": comments}


SAMPLES = {
    "j1_rev_inline": ("插入、删除、替换、移动、格式修订", revisions_inline),
    "j2_rev_paragraphs": ("整段删除（含段落标记）、连续多段删除、表格行删除、插入段落", revisions_paragraphs),
    "j3_comments": ("单条、带回复、已解决、同处多条、长批注", comments_basic),
    "j4_comments_dense": ("批注密集的一页", comments_dense),
}
