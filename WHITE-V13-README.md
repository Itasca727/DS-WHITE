# WHITE Pro V13 — V11 直升合并版

基线：Itasca727/DS-WHITE main 941a8fae5cff3f165030566419f34797f868c0ee。合并原 V12 安装脚本的压缩与 UI 变更，并加上 V13 风险预算、续写预览、品牌改造。无需先装 V12。本脚本只改源码/静态资源及测试，不访问或改写浏览器聊天数据、API Key、记忆库或存储键。保留原作者签名与原始图标文件。原 API endpoint、基础 system prompt、请求拼接、缓存哈希算法保持不变。

## 变更
- V12 继承：短事件预检、相邻事件候选（不是已验证的语义事件分段）、分批验收、失败批次原文保留、限制额外整理请求、原文索引/召回与简洁折叠界面。V11 尚未完成的手动压缩请求不会自动付费重跑。
- V13：每个正常聊天（包括纯净、关闭自动压缩和续写）在最终 body 完整组装后检查风险预算，不改变 body。自动压缩预判用 high，预览包含续写前缀；必要时尝试多选早期可压缩轮次。最终智能检索、附件补传或前缀导致的预算增加会再检查。若保守预算加 96k 规划预留超过 1M，提示并停止发送；不自动二次付费压缩、不偷偷排除历史。保守估计可能提前阻止实际可发送的请求，不是服务端硬保证。
- 独立 V13 预算使用同会话、模型/工具/思考配置、粗略语言类型、记忆配置和库选择分组。至少 3 个同组纯文本样本才校准。真实首步 input 计数单独记录，不与最终计费用量相加；没有首步用量时仅用完整非实际工具请求的最终输入参考。匹配附件/网页指纹时，用首步真实输入与可见正文估算差值做风险参考；V11 非工具旧记录仅在同会话、配置及不透明块数量相符时参考（未验证相同附件，不用于校准）。最终联网累计计费绝不当成单步输入。指纹是本地非加密比较提示，不作权限证明；普通诊断新增数字、配置及不透明指纹，不记录正文、附件文件名、Key、URL 或签名原文。已有普通诊断仍有会话 ID 等元数据。
- 图片按当前 Flash 官方文档每张 1024 tokens 上限作风险参考；文档按本地大小/MIME/后缀保守占位，未知文档初始 32768；密文长度仅风险代理，不做解密、不视为精确 tokenizer。真实解析可能远高或低于预估。已匹配实测输入后用历史残差修正。保留旧 V11 计量字段用于缓存预测兼容，风险预算另算，避免旧记录混用。
- 旧 recall.ts 字符/2 估算改为现有 V11 加权估算；未进行全仓遗留算法穷举。续写预览取最后可续写回复，保留前缀与授权快照；预览不上传文件、调用 AI 或主动整理。实际发送仍可能变化。
- 品牌 WHITE Pro（开屏/欢迎页原签名下方自绘渐变 cursive pro，原作者的签名 PNG 不是可调用字体，故不宣称精确同字体）；网页标题、PWA manifest、i18n appName、关于页版本、favicon 与主屏幕 PNG 图标、SW 壳缓存版本同步。保留原 PNG；同域名与路径、数据库及 localStorage key 不变。设备已安装的 PWA 名称图标可能由系统缓存延迟更新。

## 尚未完成与限制
官方 tokenizer 文档有下载入口，但当前无法下载、核实与实际 DeepSeek Flash 模型对应的词表/许可证和浏览器端构建；继续使用现有加权估算，不声称官方 tokenizer 已接入。文档/工具结果无法离线精确获知；首次请求尤其不确定。V13 保留 V12 的事件候选索引而非完整语义记忆保真测试。完整工程类型检查、生产构建、实际浏览器/真实 API 必须在 Codespaces/设备验收。不要将本地模拟视为真实 API 测试。

## 手机/电脑 Codespaces
1. 先在 WHITE 导出本地备份，不上传到公开 GitHub；确认密码保险库密码。下载并上传 `WHITE-v11-to-v13-install.py` 到 fork 的 main 根目录。
2. Codespaces 内 `git status --short`，如果仅有原先无关的未跟踪文件可保留。如果有修改的源码，不要强行 pull/reset。工作区源码干净时 `git pull --ff-only origin main`。
3. `python3 WHITE-v11-to-v13-install.py --check`；成功才运行 `python3 WHITE-v11-to-v13-install.py`。如果下载文件名有 `(1)` 要加引号。脚本要求全部原始 V11 指纹一致，拒绝覆盖未知或已改文件；所有计划先生成，再写文件，写失败回滚本次已写文件。不自动提交/推送。
4. 依次 `pnpm type`、`pnpm build`、`node tests/event-compaction-v12.test.cjs`、`node tests/window-budget-v13.test.cjs`。有报错立即停止；构建通过不代表 API 真实验证。
5. `git add src public tests/event-compaction-v12.test.cjs tests/window-budget-v13.test.cjs WHITE-V12-README.md WHITE-V13-README.md`；`git --no-pager diff --cached --stat`；`git status --short`，确认只有源码资源与测试，不提交聊天、Key 或备份；`git commit -m "Upgrade WHITE Pro to V13"`；`git push origin main`。Actions 绿色后用原浏览器普通刷新，不要清除站点数据。
6. 先用非珍贵测试会话确认短对话、部分整理失败、原文恢复、真实缓存、附件及 read_link；再用长会话。只导出脱敏诊断，不发敏感正文比较文件。

## 回退
未提交：不要直接 reset 丢弃其他改动；核对本次改动并恢复已追踪的 V11 文件、仅删除本次明确新增的文件。已发布：在确认没有后续混合改动后 `git revert <V13提交>` 再 push；注意旧 V11 不理解部分新元数据，应先备份聊天并检查压缩状态。不会通过清理浏览器数据回退。

参考（2026-12-03 查询）：https://api-docs.deepseek.com/quick_start/token_usage/ ，https://api-docs.deepseek.com/guides/vision/ ，https://api-docs.deepseek.com/guides/web_tools/ ，https://api-docs.deepseek.com/guides/anthropic_api/ 。
