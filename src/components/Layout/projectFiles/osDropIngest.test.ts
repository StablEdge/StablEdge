import { describe, expect, it, vi } from "vitest";
import { ingestOsDrop } from "./osDropIngest";

describe("ingestOsDrop", () => {
  it("本地目标逐个 copyInto 后刷新目标目录", async () => {
    const copyInto = vi.fn(async (src: string) => src);
    const startTransfer = vi.fn();
    const reload = vi.fn();
    await ingestOsDrop({
      sources: ["C:\\a.txt", "C:\\b.txt"],
      destDir: "D:\\ws",
      remote: false,
      copyInto,
      startTransfer,
      reload,
    });
    expect(copyInto).toHaveBeenCalledTimes(2);
    expect(copyInto).toHaveBeenNthCalledWith(1, "C:\\a.txt", "D:\\ws");
    expect(startTransfer).not.toHaveBeenCalled();
    expect(reload).toHaveBeenCalledWith("D:\\ws");
  });

  it("远程目标改走 startTransfer，不走本机 copyInto", async () => {
    const copyInto = vi.fn();
    const startTransfer = vi.fn(async (_sources, _dest, onComplete: () => void) => {
      onComplete();
    });
    const reload = vi.fn();
    await ingestOsDrop({
      sources: ["C:\\drop.png"],
      destDir: "/home/wna/proj",
      remote: true,
      copyInto,
      startTransfer,
      reload,
    });
    expect(copyInto).not.toHaveBeenCalled();
    expect(startTransfer).toHaveBeenCalledWith(
      ["C:\\drop.png"],
      "/home/wna/proj",
      expect.any(Function),
    );
    expect(reload).toHaveBeenCalledWith("/home/wna/proj");
  });

  it("远程目标但没有 startTransfer 时不复制", async () => {
    const copyInto = vi.fn();
    const reload = vi.fn();
    await ingestOsDrop({
      sources: ["C:\\drop.png"],
      destDir: "/home/wna/proj",
      remote: true,
      copyInto,
      reload,
    });
    expect(copyInto).not.toHaveBeenCalled();
    expect(reload).not.toHaveBeenCalled();
  });
});
