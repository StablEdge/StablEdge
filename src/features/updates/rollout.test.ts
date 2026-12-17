import { describe, expect, it } from "vitest";

import { isInRollout, rolloutBucket } from "./rollout";

interface BucketVector {
  deviceId: string;
  version: string;
  bucket: number;
}

// 对照值用另一套实现（Python hashlib）按同一口径算出，防止这边的字节序或取余写错。
const BUCKET_VECTORS: readonly BucketVector[] = [
  { deviceId: "device-a", version: "0.4.5", bucket: 7 },
  { deviceId: "device-a", version: "0.4.6", bucket: 37 },
  { deviceId: "device-b", version: "0.4.5", bucket: 86 },
  { deviceId: "设备-甲", version: "0.4.5", bucket: 84 },
];

describe("rolloutBucket", () => {
  it.each(BUCKET_VECTORS)(
    "$deviceId 在 $version 下落在 $bucket 号桶",
    async ({ deviceId, version, bucket }) => {
      await expect(rolloutBucket(deviceId, version)).resolves.toBe(bucket);
    },
  );

  it("同一台设备、同一个版本，每次结果相同", async () => {
    const first = await rolloutBucket("device-a", "0.4.5");
    await expect(rolloutBucket("device-a", "0.4.5")).resolves.toBe(first);
  });
});

describe("isInRollout", () => {
  it("桶号小于放量比例才算轮到", async () => {
    // device-a 在 0.4.5 下是 7 号桶
    await expect(isInRollout("device-a", "0.4.5", 7)).resolves.toBe(false);
    await expect(isInRollout("device-a", "0.4.5", 8)).resolves.toBe(true);
  });

  it("换一个版本，同一台设备可能轮不到", async () => {
    // device-a 在 0.4.6 下是 37 号桶
    await expect(isInRollout("device-a", "0.4.6", 8)).resolves.toBe(false);
  });

  it("不限时所有设备都算轮到，包括拿不到设备 id 的", async () => {
    await expect(isInRollout("device-b", "0.4.5", 100)).resolves.toBe(true);
    await expect(isInRollout("", "0.4.5", 100)).resolves.toBe(true);
  });

  it("全停时所有设备都轮不到", async () => {
    await expect(isInRollout("device-a", "0.4.5", 0)).resolves.toBe(false);
  });

  it("限量时拿不到设备 id 按没轮到处理", async () => {
    await expect(isInRollout("", "0.4.5", 99)).resolves.toBe(false);
  });
});
