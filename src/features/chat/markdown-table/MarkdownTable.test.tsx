import { describe, expect, it, vi, beforeEach } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { csvFileName, imageExportText, readTableMatrix, toCsv, toTsv } from "./tableExport";
import { MARKDOWN_IMAGE_ALT_ATTR, MARKDOWN_IMAGE_SOURCE_ATTR } from "./constants";
import { LiveMarkdownBlockContext } from "../markdown-links/liveMarkdownBlock";

const copyTextMock = vi.fn(async (_text: string) => true);
vi.mock("../../../components/Chat/messageText", () => ({
  copyText: (text: string) => copyTextMock(text),
}));
const pickSaveMock = vi.fn(async (_options: unknown): Promise<string | null> => "D:/out.csv");
vi.mock("../../../platform/dialog", () => ({
  pickSaveFilePath: (options: unknown) => pickSaveMock(options),
}));
const invokeMock = vi.fn(async (_cmd: string, _args: unknown) => undefined);
vi.mock("../../../platform/invoke", () => ({
  invokeCmd: (cmd: string, args: unknown) => invokeMock(cmd, args),
}));

import { MarkdownTable, MarkdownTableCell, MarkdownTableHeaderCell } from "./MarkdownTable";
// 顶层静态导入：ChatMarkdown 模块图冷加载约 4.3–4.5 秒，放在用例内动态 import 会把加载
// 时间算进用例超时；收集阶段加载则不计入。
import { ChatMarkdown } from "../../../components/Chat/ChatMarkdown";

function tableElement() {
  return (
    <MarkdownTable domNode={{}} streamStatus="done">
      <thead>
        <tr>
          <MarkdownTableHeaderCell>名称</MarkdownTableHeaderCell>
          <MarkdownTableHeaderCell>说明</MarkdownTableHeaderCell>
        </tr>
      </thead>
      <tbody>
        <tr>
          <MarkdownTableCell>a,b</MarkdownTableCell>
          <MarkdownTableCell>{'say "hi"'}</MarkdownTableCell>
        </tr>
      </tbody>
    </MarkdownTable>
  );
}

function renderTable() {
  return render(tableElement());
}

const COPY_NAME = /复制|markdownTable\.copy/;
const COPIED_NAME = /已复制|markdownTable\.copied/;
const DOWNLOAD_NAME = /CSV|markdownTable\.download/;
const REMOTE_BLOCKED_TEXT = /外网图片未加载|markdownTable\.remoteImageBlocked/;

describe("tableExport", () => {
  it("TSV 按制表符分列，单元格内的制表符被替换", () => {
    expect(
      toTsv([
        ["a\tb", "c"],
        ["1", "2"],
      ]),
    ).toBe("a b\tc\n1\t2");
  });

  it("CSV 对逗号、引号、换行加引号并转义", () => {
    expect(toCsv([["a,b", 'say "hi"', "x\ny", "plain"]])).toBe('"a,b","say ""hi""","x\ny",plain');
  });

  it("空表导出为空串", () => {
    expect(toTsv([])).toBe("");
    expect(toCsv([])).toBe("");
  });

  it("文件名带本地时间戳", () => {
    expect(csvFileName("table", "csv", new Date(2026, 9, 24, 8, 5, 9))).toBe(
      "table-20261024-080509.csv",
    );
  });

  it("图片导出为「替代文字 (路径)」，没有替代文字只写路径，data URL 不写", () => {
    expect(imageExportText("assets/a.png", "示意图")).toBe("示意图 (assets/a.png)");
    expect(imageExportText("assets/a.png", "")).toBe("assets/a.png");
    expect(imageExportText("https://example.com/a.png", "")).toBe("https://example.com/a.png");
    expect(imageExportText("data:image/png;base64,AAAA", "图")).toBe("图");
    expect(imageExportText("data:image/png;base64,AAAA", "")).toBe("");
  });

  it("从 DOM 读单元格时图片按原始地址写出，不写显示用的 data URL", () => {
    const { container } = render(
      <MarkdownTable>
        <tbody>
          <tr>
            <MarkdownTableCell>
              前
              <img
                src="data:image/png;base64,AAAA"
                alt="示意图"
                {...{
                  [MARKDOWN_IMAGE_SOURCE_ATTR]: "assets/a.png",
                  [MARKDOWN_IMAGE_ALT_ATTR]: "示意图",
                }}
              />
              后
            </MarkdownTableCell>
            <MarkdownTableCell>
              <img
                src="data:image/png;base64,AAAA"
                alt=""
                {...{ [MARKDOWN_IMAGE_SOURCE_ATTR]: "b.png" }}
              />
            </MarkdownTableCell>
          </tr>
        </tbody>
      </MarkdownTable>,
    );
    const table = container.querySelector("table") as HTMLTableElement;
    expect(readTableMatrix(table)).toEqual([["前 示意图 (assets/a.png) 后", "b.png"]]);
  });

  it("从 DOM 读出折叠空白后的单元格文本", () => {
    const { container } = renderTable();
    const table = container.querySelector("table") as HTMLTableElement;
    expect(readTableMatrix(table)).toEqual([
      ["名称", "说明"],
      ["a,b", 'say "hi"'],
    ]);
  });
});

describe("ChatMarkdown 接入", () => {
  it("GFM 表格经 XMarkdown 渲染进带描边与工具条的容器", () => {
    const { container } = render(<ChatMarkdown content={"| A | B |\n| - | - |\n| 1 | 2 |"} />);
    const table = container.querySelector("table") as HTMLTableElement;
    expect(table.closest(".border-line")).not.toBeNull();
    expect(screen.getAllByRole("separator")).toHaveLength(2);
    expect(readTableMatrix(table)).toEqual([
      ["A", "B"],
      ["1", "2"],
    ]);
  });

  it("单元格里的外网图显示紧凑占位，导出写替代文字和原地址", () => {
    const { container } = render(
      <ChatMarkdown content={"| 图 |\n| - |\n| ![标志](https://example.com/a.png) |"} />,
    );
    expect(screen.getByText(REMOTE_BLOCKED_TEXT)).toBeTruthy();
    expect(container.querySelector("td img")).toBeNull();
    const table = container.querySelector("table") as HTMLTableElement;
    expect(readTableMatrix(table)).toEqual([["图"], ["标志 (https://example.com/a.png)"]]);
  });
});

describe("MarkdownTable", () => {
  beforeEach(() => {
    copyTextMock.mockClear();
    pickSaveMock.mockClear();
    invokeMock.mockClear();
  });

  it("带描边容器，XMarkdown 私有字段不落到 DOM", () => {
    const { container } = renderTable();
    const table = container.querySelector("table") as HTMLTableElement;
    expect(table.closest(".border-line")).not.toBeNull();
    expect(table.getAttribute("domNode")).toBeNull();
    expect(table.getAttribute("streamStatus")).toBeNull();
  });

  it("工具条是右上角悬停浮层：只有图标按钮，带 aria-label 与 title，默认透明", () => {
    renderTable();
    const toolbar = screen.getByRole("toolbar");
    expect(toolbar.className).toContain("absolute");
    expect(toolbar.className).toContain("opacity-0");
    expect(toolbar.className).toContain("group-focus-within/table:opacity-100");
    expect(toolbar.className).toContain("[@media(hover:none)]:opacity-100");
    expect(toolbar.parentElement?.className).toContain("group/table");
    for (const name of [COPY_NAME, DOWNLOAD_NAME]) {
      const button = screen.getByRole("button", { name });
      expect(button.getAttribute("title")).toBe(button.getAttribute("aria-label"));
      expect(button.textContent).toBe("");
    }
  });

  it("流式在写块里的表格不出浮层", () => {
    render(
      <LiveMarkdownBlockContext.Provider value>{tableElement()}</LiveMarkdownBlockContext.Provider>,
    );
    expect(screen.queryByRole("toolbar")).toBeNull();
  });

  it("单元格带图片尺寸上限", () => {
    const { container } = renderTable();
    const cell = container.querySelector("td") as HTMLTableCellElement;
    expect(cell.className).toContain("[&_img]:max-h-24");
    expect(cell.className).toContain("[&_img]:max-w-40");
  });

  it("复制按钮以 TSV 写入剪贴板并显示已复制，反馈期间浮层保持显示", async () => {
    renderTable();
    fireEvent.click(screen.getByRole("button", { name: COPY_NAME }));
    await waitFor(() => expect(copyTextMock).toHaveBeenCalledWith('名称\t说明\na,b\tsay "hi"'));
    await waitFor(() => expect(screen.getByRole("button", { name: COPIED_NAME })).toBeTruthy());
    const toolbar = screen.getByRole("toolbar");
    expect(toolbar.getAttribute("data-pinned")).toBe("true");
    expect(toolbar.className).toContain("opacity-100");
    expect(toolbar.className).not.toContain("opacity-0");
    expect(toolbar.className).toContain("pointer-events-auto");
  });

  it("下载按钮写出带 BOM 的 CSV；取消保存时不写文件", async () => {
    renderTable();
    const download = screen.getByRole("button", { name: DOWNLOAD_NAME });
    fireEvent.click(download);
    await waitFor(() => expect(invokeMock).toHaveBeenCalledTimes(1));
    const [, args] = invokeMock.mock.calls[0];
    expect(args).toEqual({
      path: "D:/out.csv",
      content: '\ufeff名称,说明\r\n"a,b","say ""hi"""',
    });

    pickSaveMock.mockResolvedValueOnce(null);
    fireEvent.click(download);
    await waitFor(() => expect(pickSaveMock).toHaveBeenCalledTimes(2));
    expect(invokeMock).toHaveBeenCalledTimes(1);
  });

  it("拖拽表头分隔条后切换为固定列宽，双击恢复自动", () => {
    const { container } = renderTable();
    const table = container.querySelector("table") as HTMLTableElement;
    const [handle] = screen.getAllByRole("separator");
    fireEvent.pointerDown(handle, { clientX: 100 });
    fireEvent.pointerMove(window, { clientX: 300 });
    fireEvent.pointerUp(window);
    expect(table.style.tableLayout).toBe("fixed");
    expect(container.querySelectorAll("col")).toHaveLength(2);
    fireEvent.doubleClick(handle);
    expect(table.style.tableLayout).toBe("");
    expect(container.querySelector("colgroup")).toBeNull();
  });
});
