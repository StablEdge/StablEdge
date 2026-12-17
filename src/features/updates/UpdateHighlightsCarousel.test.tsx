import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { render, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const loadReleaseImage = vi.hoisted(() => vi.fn());
const loggerWarn = vi.hoisted(() => vi.fn());

vi.mock("../../api/releaseImages", () => ({ loadReleaseImage }));
vi.mock("../../platform/log", () => ({
  logger: { warn: loggerWarn },
}));

import { UpdateHighlightsCarousel } from "./UpdateHighlightsCarousel";

beforeEach(() => {
  vi.clearAllMocks();
});

describe("UpdateHighlightsCarousel", () => {
  it("uses the host-provided data URL instead of the signed OSS URL", async () => {
    const remote =
      "https://release-images.example.com/release/a.png?Signature=secret";
    loadReleaseImage.mockResolvedValue({
      dataUrl: "data:image/png;base64,aW1hZ2U=",
      mime: "image/png",
      bytes: 5,
      sourceHost: "release-images.example.com",
    });
    const { container } = render(<UpdateHighlightsCarousel images={[remote]} />);

    await waitFor(() =>
      expect(
        [...container.querySelectorAll("img")].some(
          (image) => image.getAttribute("src") === "data:image/png;base64,aW1hZ2U=",
        ),
      ).toBe(true),
    );
    expect(loadReleaseImage).toHaveBeenCalledWith(remote);
    expect(
      [...container.querySelectorAll("img")].some((image) => image.getAttribute("src") === remote),
    ).toBe(false);
  });

  it("logs only the original host when host loading fails", async () => {
    loadReleaseImage.mockRejectedValue(new Error("status=403; mime=unknown; bytes=0"));
    render(
      <UpdateHighlightsCarousel
        images={[
          "https://release-images.example.com/a.png?Signature=secret",
        ]}
      />,
    );

    await waitFor(() =>
      expect(loggerWarn).toHaveBeenCalledWith(
        "[updates] release image host load failed",
        expect.objectContaining({
          host: "release-images.example.com",
        }),
      ),
    );
    expect(JSON.stringify(loggerWarn.mock.calls)).not.toContain("Signature=secret");
  });

  it("keeps production CSP restricted while allowing host-converted data images", () => {
    const config = JSON.parse(
      readFileSync(resolve(process.cwd(), "src-tauri/tauri.conf.json"), "utf8"),
    ) as { app: { security: { csp: string } } };
    const imageDirective = config.app.security.csp
      .split(";")
      .find((directive) => directive.trim().startsWith("img-src"));
    const imageSources = imageDirective?.trim().split(/\s+/) ?? [];

    expect(imageDirective).toContain("data:");
    expect(imageSources).not.toContain("https:");
    expect(imageDirective).not.toContain("oss-cn-shanghai.aliyuncs.com");
  });
});
