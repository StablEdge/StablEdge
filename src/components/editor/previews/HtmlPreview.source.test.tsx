/**
 * C2：HtmlPreview 把「当前 srcDoc 由哪份源文本生成」交给注释层做行号反查，
 * 挂起的新文档（注释层暂缓刷新时）换上之后才算数；dirty 原样透传。
 */
import { act, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { HtmlAnnotationLayerProps } from "../../../features/editor/html-annotations/HtmlAnnotationLayer";

const layerProps = vi.hoisted(() => ({ current: null as HtmlAnnotationLayerProps | null }));

vi.mock("../../../platform/invoke", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../platform/invoke")>()),
  invokeCmd: vi.fn(() => Promise.reject(new Error("no host in test"))),
}));
vi.mock("../../../features/editor/html-annotations/HtmlAnnotationLayer", () => ({
  HtmlAnnotationLayer: (props: HtmlAnnotationLayerProps) => {
    layerProps.current = props;
    return null;
  },
}));

import { HtmlPreview } from "./HtmlPreview";

const PAGE = "D:/proj/page.html";
const SETTLE = { timeout: 2000 };
const srcdoc = () => screen.getByTestId("html-preview").getAttribute("srcdoc") ?? "";
const source = () => layerProps.current?.getSource?.() ?? null;

describe("HtmlPreview · 渲染源文本（C2）", () => {
  beforeEach(() => {
    layerProps.current = null;
  });

  it("记下当前文档对应的源文本，并透传 dirty", async () => {
    render(<HtmlPreview path={PAGE} content="<p>v1</p>" dirty />);
    await waitFor(() => expect(srcdoc()).toContain("v1"));
    expect(source()).toBe("<p>v1</p>");
    expect(layerProps.current?.dirty).toBe(true);
  });

  it("暂缓刷新期间仍是旧文档的源文本，换上挂起文档后才更新", async () => {
    const { rerender } = render(<HtmlPreview path={PAGE} content="<p>v1</p>" />);
    await waitFor(() => expect(srcdoc()).toContain("v1"));
    act(() => layerProps.current?.onHoldRefresh?.(true));
    rerender(<HtmlPreview path={PAGE} content="<p>v2</p>" />);
    await waitFor(() => screen.getByTestId("html-preview-refresh-held"), SETTLE);
    expect(source()).toBe("<p>v1</p>");
    act(() => layerProps.current?.onHoldRefresh?.(false));
    await waitFor(() => expect(srcdoc()).toContain("v2"));
    expect(source()).toBe("<p>v2</p>");
    expect(layerProps.current?.dirty).toBe(false);
  });

  it("换了文件、新文档还没渲染：不拿上一个文件的源文本", async () => {
    const { rerender } = render(<HtmlPreview path={PAGE} content="<p>a</p>" />);
    await waitFor(() => expect(srcdoc()).toContain("<p>a</p>"));
    act(() => layerProps.current?.onHoldRefresh?.(true));
    rerender(<HtmlPreview path="D:/proj/other.html" content="<p>b</p>" />);
    expect(source()).toBeNull();
  });
});
