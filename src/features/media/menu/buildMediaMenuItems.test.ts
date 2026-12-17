import { describe, expect, it } from "vitest";
import { MEDIA_MENU_ID as ID, buildMediaMenuItems } from "./buildMediaMenuItems";

describe("buildMediaMenuItems", () => {
  it("shows the full image menu for a local image in chat", () => {
    expect(
      buildMediaMenuItems({ kind: "image", hasPath: true, inViewer: false, editEnabled: false }),
    ).toEqual({
      groups: [[ID.VIEW], [ID.SAVE_AS, ID.COPY_IMAGE, ID.COPY_PATH, ID.ADD_TO_COMPOSER]],
      withOpenEntries: true,
    });
  });

  it("hides path-only entries for inline images and the view entry inside the viewer", () => {
    expect(
      buildMediaMenuItems({ kind: "image", hasPath: false, inViewer: true, editEnabled: false }),
    ).toEqual({ groups: [[ID.SAVE_AS, ID.COPY_IMAGE]], withOpenEntries: false });
  });

  it("offers edit only for images when enabled", () => {
    const image = buildMediaMenuItems({
      kind: "image",
      hasPath: true,
      inViewer: true,
      editEnabled: true,
    });
    expect(image.groups[0]).toEqual([ID.EDIT]);
    const video = buildMediaMenuItems({
      kind: "video",
      hasPath: true,
      inViewer: false,
      editEnabled: true,
    });
    expect(video.groups).toEqual([[ID.VIEW], [ID.SAVE_AS, ID.COPY_PATH, ID.ADD_TO_COMPOSER]]);
  });

  it("lists convert entries right after save-as, in the given order", () => {
    const layout = buildMediaMenuItems({
      kind: "image",
      hasPath: true,
      inViewer: true,
      editEnabled: false,
      convertFormats: ["png", "jpg"],
    });
    expect(layout.groups).toEqual([
      [ID.SAVE_AS, ID.CONVERT_PNG, ID.CONVERT_JPG, ID.COPY_IMAGE, ID.COPY_PATH, ID.ADD_TO_COMPOSER],
    ]);
  });

  it("never offers convert entries for videos", () => {
    const video = buildMediaMenuItems({
      kind: "video",
      hasPath: true,
      inViewer: true,
      editEnabled: false,
      convertFormats: ["png"],
    });
    expect(video.groups.flat()).not.toContain(ID.CONVERT_PNG);
  });

  it("keeps copy-link for remote images and attach for inline images in a thread", () => {
    const remote = buildMediaMenuItems({
      kind: "image",
      hasPath: false,
      inViewer: true,
      editEnabled: false,
      hasRemoteUrl: true,
    });
    expect(remote).toEqual({
      groups: [[ID.SAVE_AS, ID.COPY_IMAGE, ID.COPY_PATH]],
      withOpenEntries: false,
    });
    const inline = buildMediaMenuItems({
      kind: "image",
      hasPath: false,
      inViewer: true,
      editEnabled: false,
      canAttachInline: true,
    });
    expect(inline.groups).toEqual([[ID.SAVE_AS, ID.COPY_IMAGE, ID.ADD_TO_COMPOSER]]);
  });
});
