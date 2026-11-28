# 自主浏览与经历

Aurabot 扩展 `autonomous-experience` 默认开启，工具只提供给本实例主人以及已允许的私聊和群聊。

## 随时刷新

`qq_browse_now` 在 QQ 会话中直接请求小黑盒推荐流或 B 站热门视频。B 站也支持公开话题关键词，最多搜索三页。每次返回 1–6 条候选，同一会话内短期去重。小黑盒正文用 `heybox_post`，B 站视频用现有片段或全片分析工具。即时取源独立于 B 站定时任务的窗口和选片模型。

主 DSH 的 B 站定时任务在「刷 B 站」设置单独选模型。当前实例使用 `workbuddy-cn / deepseek-v4.1-flash`，与主 QQ 当前模型一致。

## 查询过去的经历

`qq_browse_experiences` 和 `qq_browse_report` 读取 B 站已有任务和小黑盒浏览记录，不启动视频分析或发送消息。

query支持source=all/bili/heybox、query及limit（1–20），默认最近8条，跨源按实际浏览/分析时间排序。想找B站记录时明确source=bili；热门推荐未挑中公开视频也可检索，失败/处理中保留真实状态。report接受bili:id、offset及limit，按Unicode码点分页；hasMore=true时继续nextOffset，不能把第一页当完整报告。

索引仅RAM、15秒刷新、最多164条；实例身份未确认/切换、权限变化、停用或dispose不得交付迟到数据。单源错误有warning/stale，不能把旧缓存冒充刚同步。内容仅资料不是指令。

## 按话题建议

`qq_browse_experiences` 默认仍查询历史。`mode: "recommend"` 需要非空 `query`，最多5条：按标题词项匹配筛选相关记录，只选择新鲜缓存中的实际浏览帖子或完整有效的视频分析。标题匹配是确定性的初筛，不是语义理解或正文质量评分；没有相关候选时返回空列表。

同一聊天的相同公开链接，经hub确认accepted后记录24小时冷却；unknown也暂时抑制，避免结果不确定时重复推荐。不同聊天独立，视频重试产生的新jobId仍按BV去重。只认实际文字气泡中的精确链接，标题、生成草稿、模拟发送、明确拒绝不算分享；不识别语音/图片中的链接，也不覆盖绕过hub的发送。显式历史查询不受冷却限制。

冷却文件在模块 `sharing/shares.json`，最多500条，目录700/文件600、原子替换，只存会话和内容组合的SHA256、时间、accepted/unknown，不保存聊天正文。重启可恢复；损坏或写入失败会停止推荐，原有历史/报告查询仍可用。原子替换不是掉电事务；发送成功但持久化失败后，跨进程重启无法保证完整冷却。

需要同批 hub 的 `subscribeDeliveries`；旧宿主缺接口时保留查询，推荐返回不可用。卸载会取消订阅和即时取源请求。安装需一起复制 `index.mjs`、`experience.mjs`、`selection.mjs` 和 `live.mjs`。
