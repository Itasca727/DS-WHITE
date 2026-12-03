# WHITE Pro V13.1 — 历史整理与人工审核
基线：已部署的 V13，提交 2578701ff09c1ebd8f63143d81c007b7283d6167。本包为源码增量，保留官方 API、基础 system、缓存哈希和请求组装、V13 最终窗口预算、记忆库及品牌。不得在 V11 或 V12 强制安装。

## 使用
- 上下文管理 → 历史整理 → 输入轮数 → 预审。预审为本地操作，无 API。按当前可用问答的早期范围列出每一批，排除、保护、附件、工具或已有档案单独标记；短事件默认保留，可重新勾选。不是判定内容无用。可拆批直到单轮，支持直接保护整批原文。
- 生成候选：额外调用官方摘要 API，单次最多 48 次。进度以选定范围已处理轮数计算，保留、失败也计入已处理，但不计归档。当前批、收到的字符数、耗时来自真实过程；至少两个批次后估计剩余时间。暂停取消当前请求，已保存候选保留；继续仅处理待处理批次。连续两个请求异常停止，手动继续或重新整理。不保证每轮能节省 Token。
- 点任何批次可看实际原文、AI 原稿、摘要或对照；编辑须重新通过来源/细节/短句和收益校验。通过审核后仍不进入上下文；点应用才保存摘要并替换请求原文。拒绝、未审核、失败及跳过均保留原文。保留原文不等同永久保护；永久保护用发送范围列表。保护、排除及旧分支无法强制发送。现有有效档案继续使用，支持单块恢复及回退。
- 自动审核默认人工，自动整理触发后先生成候选。辅助审核：较高估算收益、没有短句、通过规则校验的批次可自动应用；全自动：通过规则校验的可自动应用；均非语义保真保证，显式切换。待审核、失败或保留原文的自动任务暂停新自动整理，需人工处置后明确恢复。最终预算检查不变；容量不足时先整理并审核再发，不偷偷截断。
- 审核任务保存在当前会话本地数据库，未生成任何聊天消息。保留最近一次任务；开始新任务前清除上次审核记录，已应用档案和原文不变。候选文本是私人数据；同原聊天存储级别，不声称保险库已覆盖聊天数据库。显式删除相关轮次清除相关任务。不要上传私人备份。历史跨设备导入/导出是否携带审核任务尚未验证。
- UI 删除原主面板的长篇解释，改为数字、分组列表、进度条及简短状态。保留详细计量及诊断功能，详情为数字行而非说明书。仅动上下文/诊断 UI，不修改普通聊天主题。

## 安装
1. 手机导出原始聊天备份；上传 `WHITE-v13-to-v13.1-install.py` 到仓库根目录。同步源码后执行 `python3 WHITE-v13-to-v13.1-install.py --check`。任何指纹失败停止。
2. 执行 `python3 WHITE-v13-to-v13.1-install.py`，然后 `pnpm type`、`pnpm build`、`node tests/review-compaction-v131.test.cjs`。可再执行 V12/V13 原有测试。任何失败先不要推送。
3. `git add src/services/chat/compaction.ts src/services/chat/store.ts src/services/chat/types.ts src/services/chat/deleteRounds.ts src/services/chat/reviewCompaction.ts src/components/session/ContextPanel.tsx src/components/session/ContextAccountingPanel.tsx src/components/session/CacheDiagnosticsDialog.tsx src/components/session/CompressionReviewPanel.tsx src/components/session/WhiteV131.css tests/review-compaction-v131.test.cjs WHITE-V13.1-README.md`，`git --no-pager diff --cached --stat`，确认后 `git commit -m "Upgrade WHITE Pro to V13.1"`，`git push origin main`。Actions 绿色后刷新手机，不清站点数据。

## 局限
当前容器无法克隆完整远程工程。局部测试使用真实模块代码与模拟 API/依赖；完整类型检查、构建、手机实际布局、真实 API、记忆语义保真与真实缓存仍待验收。时间分组为启发式候选，不保证理解语义事件；短句全原文有时无法产生有效节省。审核并不等于模型记忆永久无损。V13.1 仍保留 V13 保守估算，不是精确 tokenizer。
