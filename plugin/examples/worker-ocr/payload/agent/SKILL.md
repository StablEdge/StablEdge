---
name: plugin.example.worker-ocr
description: 调用示例 OCR 服务，并在服务缺失时使用插件内轻量回退。
allowed-tools:
  - plugin_workspace
  - plugin_worker
---

# Worker OCR Example

1. 先用 `plugin_workspace` 读取当前绑定实例的 context。
2. OCR 调用只使用 `plugin_worker`，优先请求 `com.stabledge.ocr` 的 `ocr.recognize`。
3. 服务不可用时可调用 manifest 声明的 `ocr_fallback`；该回退不含 OCR 模型，只返回输入提示。
4. 不传绝对路径、图片正文或长期凭据。只有新版 snapshot 出现结果后才能报告完成。
