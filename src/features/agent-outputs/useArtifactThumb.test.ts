import { beforeEach, describe, expect, it, vi } from "vitest";
import { CMD } from "../../platform/commands";

const invokeCmdMock = vi.hoisted(() => vi.fn());
const isRemoteMock = vi.hoisted(() => vi.fn(() => false));

vi.mock("../../platform/invoke", () => ({ invokeCmd: invokeCmdMock }));
vi.mock("../../stores/remoteWorkspacePath", () => ({ isRemoteWorkspacePath: isRemoteMock }));

import {
  ARTIFACT_PREVIEW_CACHE_LIMIT,
  ARTIFACT_PREVIEW_MAX_CONCURRENT,
  resetArtifactPreviewStateForTests,
  runArtifactPreviewTask,
} from "./artifactPreviewCache";
import {
  ARTIFACT_THUMB_FALLBACK_MAX_BYTES,
  ARTIFACT_THUMB_STATUS,
  loadArtifactThumb,
} from "./useArtifactThumb";

const THUMB = "data:image/jpeg;base64,THUMB";
const ORIGINAL = "data:image/webp;base64,ORIGINAL";

function image(name: string, fileSize = 1024) {
  return {
    fileName: name,
    storedPath: `conv/t1/${name}`,
    threadId: "t1",
    fileSize,
    createdAt: 100,
  };
}

/** 宿主命令桩：resolve 把 storedPath 映射到 D:/abs/...，缩略图返回 `thumb`。 */
function hostWith({ thumb = THUMB, resolveFails = false } = {}) {
  invokeCmdMock
    .mockReset()
    .mockImplementation(async (cmd: string, args: { storedPath?: string }) => {
      if (cmd === CMD.AGENT_OUTPUT_RESOLVE) {
        if (resolveFails) throw new Error("AGENT_OUTPUT_NOT_FOUND");
        return `D:/abs/${args.storedPath}`;
      }
      if (cmd === CMD.FS_READ_IMAGE_THUMBNAIL) return { thumbnail_data_url: thumb };
      if (cmd === CMD.FS_READ_AS_DATA_URL) return ORIGINAL;
      return undefined;
    });
}

const calls = (cmd: string) => invokeCmdMock.mock.calls.filter(([name]) => name === cmd);

beforeEach(() => {
  resetArtifactPreviewStateForTests();
  isRemoteMock.mockReset().mockReturnValue(false);
  hostWith();
});

describe("loadArtifactThumb", () => {
  it("先 resolve，再用解析出的绝对路径读缩略图（不拿 storedPath 直接读）", async () => {
    const state = await loadArtifactThumb(image("a.png"));

    expect(invokeCmdMock.mock.calls.map(([cmd]) => cmd)).toEqual([
      CMD.AGENT_OUTPUT_RESOLVE,
      CMD.FS_READ_IMAGE_THUMBNAIL,
    ]);
    expect(invokeCmdMock).toHaveBeenNthCalledWith(1, CMD.AGENT_OUTPUT_RESOLVE, {
      storedPath: "conv/t1/a.png",
      threadId: "t1",
    });
    expect(invokeCmdMock).toHaveBeenNthCalledWith(2, CMD.FS_READ_IMAGE_THUMBNAIL, {
      path: "D:/abs/conv/t1/a.png",
    });
    expect(state).toEqual({
      status: ARTIFACT_THUMB_STATUS.READY,
      path: "D:/abs/conv/t1/a.png",
      src: THUMB,
    });
  });

  it("resolve 失败就是「文件已不在原位置」，什么也不读", async () => {
    hostWith({ resolveFails: true });
    const state = await loadArtifactThumb(image("gone.png"));

    expect(state).toEqual({ status: ARTIFACT_THUMB_STATUS.MISSING });
    expect(invokeCmdMock).toHaveBeenCalledTimes(1);
    expect(calls(CMD.FS_READ_IMAGE_THUMBNAIL)).toHaveLength(0);
    expect(calls(CMD.FS_READ_AS_DATA_URL)).toHaveLength(0);
  });

  it("非图片只 resolve，不读缩略图", async () => {
    const state = await loadArtifactThumb(image("表.xlsx"));
    expect(state).toEqual({
      status: ARTIFACT_THUMB_STATUS.NO_THUMB,
      path: "D:/abs/conv/t1/表.xlsx",
    });
    expect(calls(CMD.FS_READ_IMAGE_THUMBNAIL)).toHaveLength(0);
  });

  it("缩略图为空串时：正好 5 MB 回退读原图，多 1 字节就显示「图片较大」", async () => {
    hostWith({ thumb: "" });
    const atLimit = await loadArtifactThumb(image("at.webp", ARTIFACT_THUMB_FALLBACK_MAX_BYTES));
    expect(atLimit).toMatchObject({ status: ARTIFACT_THUMB_STATUS.READY, src: ORIGINAL });
    expect(calls(CMD.FS_READ_AS_DATA_URL)).toEqual([
      [CMD.FS_READ_AS_DATA_URL, { path: "D:/abs/conv/t1/at.webp" }],
    ]);

    const over = await loadArtifactThumb(image("over.webp", ARTIFACT_THUMB_FALLBACK_MAX_BYTES + 1));
    expect(over).toEqual({
      status: ARTIFACT_THUMB_STATUS.TOO_LARGE,
      path: "D:/abs/conv/t1/over.webp",
    });
    expect(calls(CMD.FS_READ_AS_DATA_URL)).toHaveLength(1);
  });

  it("远程（SSH）工作区不回退读原图", async () => {
    hostWith({ thumb: "" });
    isRemoteMock.mockReturnValue(true);
    const state = await loadArtifactThumb(image("remote.png"));

    expect(state).toEqual({
      status: ARTIFACT_THUMB_STATUS.NO_THUMB,
      path: "D:/abs/conv/t1/remote.png",
    });
    expect(calls(CMD.FS_READ_AS_DATA_URL)).toHaveLength(0);
  });

  it("缩略图命令报错按空串处理；原图也读不到时显示图标", async () => {
    invokeCmdMock.mockReset().mockImplementation(async (cmd: string) => {
      if (cmd === CMD.AGENT_OUTPUT_RESOLVE) return "D:/abs/x.png";
      throw new Error("boom");
    });
    const state = await loadArtifactThumb(image("x.png"));
    expect(state).toEqual({ status: ARTIFACT_THUMB_STATUS.NO_THUMB, path: "D:/abs/x.png" });
  });
});

describe("缩略图 LRU", () => {
  it("同一文件第二次命中缓存，不再读缩略图（仍然先 resolve）", async () => {
    await loadArtifactThumb(image("a.png"));
    await loadArtifactThumb(image("a.png"));
    expect(calls(CMD.AGENT_OUTPUT_RESOLVE)).toHaveLength(2);
    expect(calls(CMD.FS_READ_IMAGE_THUMBNAIL)).toHaveLength(1);
  });

  it("大小或登记时间变了就是另一条，不用旧图", async () => {
    await loadArtifactThumb(image("a.png", 10));
    await loadArtifactThumb(image("a.png", 11));
    expect(calls(CMD.FS_READ_IMAGE_THUMBNAIL)).toHaveLength(2);
  });

  it(`超过 ${ARTIFACT_PREVIEW_CACHE_LIMIT} 条时淘汰最久没用的那条`, async () => {
    const names = Array.from({ length: ARTIFACT_PREVIEW_CACHE_LIMIT }, (_, i) => `${i}.png`);
    for (const name of names) await loadArtifactThumb(image(name));
    // 读一次 0.png，它变成最新；再加一条时被淘汰的是 1.png。
    await loadArtifactThumb(image("0.png"));
    await loadArtifactThumb(image("extra.png"));
    const before = calls(CMD.FS_READ_IMAGE_THUMBNAIL).length;

    await loadArtifactThumb(image("0.png"));
    expect(calls(CMD.FS_READ_IMAGE_THUMBNAIL)).toHaveLength(before);
    await loadArtifactThumb(image("1.png"));
    expect(calls(CMD.FS_READ_IMAGE_THUMBNAIL)).toHaveLength(before + 1);
  });
});

describe("读取并发闸", () => {
  function deferred() {
    let resolve: () => void = () => undefined;
    const promise = new Promise<void>((done) => {
      resolve = done;
    });
    return { promise, resolve };
  }

  it(`最多同时 ${ARTIFACT_PREVIEW_MAX_CONCURRENT} 个，完成一个才放下一个；轮到时已取消的直接跳过`, async () => {
    const gates = Array.from({ length: 5 }, deferred);
    const started: number[] = [];
    const cancelled = new Set<number>();
    const results = gates.map((gate, index) =>
      runArtifactPreviewTask(
        async () => {
          started.push(index);
          await gate.promise;
          return index;
        },
        () => cancelled.has(index),
      ),
    );

    expect(started).toEqual([0, 1, 2]);
    cancelled.add(3);
    gates[0].resolve();
    await results[0];
    // 名额在任务收尾（finally）里释放，等微任务都跑完再看。
    await new Promise((done) => setTimeout(done, 0));
    // 3 号已取消：不占名额，直接轮到 4 号。
    expect(started).toEqual([0, 1, 2, 4]);
    await expect(results[3]).resolves.toBeNull();

    for (const gate of gates) gate.resolve();
    await expect(Promise.all(results)).resolves.toEqual([0, 1, 2, null, 4]);
  });

  it("任务抛错返回 null，并释放名额", async () => {
    const failed = await runArtifactPreviewTask(
      () => Promise.reject(new Error("x")),
      () => false,
    );
    expect(failed).toBeNull();
    const started: number[] = [];
    await Promise.all(
      [0, 1, 2].map((index) =>
        runArtifactPreviewTask(
          async () => {
            started.push(index);
          },
          () => false,
        ),
      ),
    );
    expect(started).toEqual([0, 1, 2]);
  });
});
