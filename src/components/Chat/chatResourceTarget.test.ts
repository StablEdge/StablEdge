// @vitest-environment jsdom
import type { MouseEvent } from "react";
import { describe, expect, it } from "vitest";
import { resourceAtTextOffset, resourceFromContextMenu } from "./chatResourceTarget";

function contextMenuOn(html: string): ReturnType<typeof resourceFromContextMenu> {
  const host = document.createElement("div");
  host.innerHTML = html;
  document.body.appendChild(host);
  const target = host.querySelector("span") ?? host.firstElementChild;
  try {
    return resourceFromContextMenu({ target, clientX: 0, clientY: 0 } as unknown as MouseEvent);
  } finally {
    host.remove();
  }
}

describe("resourceFromContextMenu", () => {
  it("站内锚点 / 相对链接不会被补全成应用页地址当作网址", () => {
    expect(contextMenuOn('<a href="#"><span>像素星港.html</span></a>')).toBeNull();
    expect(contextMenuOn('<a href="像素星港.html"><span>x</span></a>')).toBeNull();
  });

  it("绝对 http(s) 链接仍识别为网址", () => {
    expect(contextMenuOn('<a href="https://react.dev/learn"><span>x</span></a>')).toEqual({
      kind: "url",
      value: "https://react.dev/learn",
    });
  });
});

describe("resourceAtTextOffset", () => {
  it("识别自然语言中的 Windows 文件路径且不吞掉后文", () => {
    const text =
      "发出去了：C:\\Users\\alice\\Desktop\\shanghai-gdp-video\\still-title.png 这张是标题帧";
    const offset = text.indexOf("still-title") + 3;
    expect(resourceAtTextOffset(text, offset)).toEqual({
      kind: "path",
      value: "C:\\Users\\alice\\Desktop\\shanghai-gdp-video\\still-title.png",
    });
  });

  it("识别 URL 并剔除句末标点", () => {
    const text = "详情见 https://example.com/docs?q=1。";
    expect(resourceAtTextOffset(text, text.indexOf("docs"))).toEqual({
      kind: "url",
      value: "https://example.com/docs?q=1",
    });
  });

  it("路径中的点号目录不会被误当成文件结尾", () => {
    const text = "C:\\build.v2\\frames\\still.title.final.png";
    expect(resourceAtTextOffset(text, text.indexOf("frames"))).toEqual({
      kind: "path",
      value: text,
    });
  });

  it("同样识别 macOS/Linux 文件地址", () => {
    const text = "结果保存在 /Users/demo/My Project/report.final.pdf，请查看";
    expect(resourceAtTextOffset(text, text.indexOf("report"))).toEqual({
      kind: "path",
      value: "/Users/demo/My Project/report.final.pdf",
    });
  });

  it("普通文本不产生右键资源", () => {
    expect(resourceAtTextOffset("这只是一段普通说明", 3)).toBeNull();
  });
});
