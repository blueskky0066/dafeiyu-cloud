# 运行质量第一批（本地实现）

## 已接入的行为

- `hub.sendSegments` 在真正调用 OneBot 前保存发送意图，之后保存结果。文字、图片、表情、语音经过同一入口；`deliver` 的气泡共享 roundId，各有序号。直接 send 使用独立 roundId。
- 状态区分 `pending`、`accepted`、`rejected`、`not_sent`、`unknown`。accepted 只表示网关接受且提供有效 message_id，不代表接收端显示或已读。进程重启后遗留 pending 投影为 unknown，不重放。
- 发送前写盘失败会阻止该次网络调用；发送后写盘失败保留原意图，并记录警告，不能据此再次发送。语音结果未知不再回退发送文字；合成失败或明确拒绝仍可按旧路径退回文字。
- 成功统计只计有效网关接受。部分气泡失败、被过滤或没有实际发送时，不把整段生成文本写成已发送聊天或触发整轮成功 activity。已成功的气泡仍可从回执查到。
- HTTP/WS 客户端保留默认 data 返回值；`responseEnvelope:true` 额外提供协议状态。明确拒绝与传输结果未知分开；冲突的 status/retcode 不认成功。只读 HTTP 传输失败仍可回退 WS，写操作不自动回退重发。
- 网关分类保留 Credits exhausted→quota，修正 rate limit exceeded 和 context length exceeded 被宽泛 exceeded 规则误判额度的问题。没有更换路由、模型或账户。

## 上下文范围

`claude-world/context-budget.mjs` 为纯函数整块预算器。世界书入口已使用它：优先保留角色、规则、当前状态和常驻条目；关键词条目及表达示例按剩余字符预算整条选择。必需内容超过预算时完整保留并报告 `requiredOverflow`，不切断否定/规则，也不悄悄删掉必需内容。默认世界书预算4500字符、组合预算14000字符，计数单位明确为 UTF-16 字符，不冒充 token。

hub 记录本实例最近100个会话的插件上下文规模、工具数/定义字符数、当前输入文字/图片数和 roundId，仅内存元数据，不保存文本。不会裁剪宿主历史、工具调用配对或用户消息。

**尚未接入 DSH 宿主历史自动摘要、全局工具筛选或真实 token 预算。** 当前能确认的宿主接口只有动态上下文；这些能力不能通过修改本地代理字符串硬凑。自然聊天、真实成本/P95、服务器资源与长期稳定性也未验收。

## 查看结果

用户模块 `runtime-quality` 提供 `GET /aurabot/api/ext/runtime-quality/status`，读取当前绑定 hub，其他方法拒绝。路由沿用宿主的认证与仅回环部署要求，不另外创建公网接口。尚未在共栖面板添加新页面。

持久化位置为当前实例的 Aurabot 数据目录 `quality/receipts/*.json`；目录700、文件600。每条只记录随机关联号、目标会话散列引用、动作/媒体类型、时间、结果分类、必要消息ID和协议状态，不保存内容、异常原文、Cookie或令牌。散列引用不是匿名化保证。保留最近500条记录，当前进程在途记录不主动淘汰；损坏文件不当成功记录。原子 rename 不等于断电级事务保证，未做 fsync/掉电验收。单条消息使用独立文件，迟到结果写回发起时的目录。

当前仅覆盖经过 hub 的 `send_private_msg`/`send_group_msg`。戳一戳、插件绕过 hub 直接调 OneBot、外部客户端发送，不在这批回执覆盖内；不会把它们纳入成功证明。

## 评测基线

`scenarios.json` 包含32个合成多轮场景：纠正、否定、身份、转述分寸、交付证据、观看范围、话题连续性和表达。无真实聊天。

导出实际世界书装配后的合成输入：

```bash
node runtime-quality/evaluate.mjs --export
```

评估已有回复文件：

```bash
node runtime-quality/evaluate.mjs --responses /path/to/run.json
```

文件格式：

```json
{
  "run": {"model": "实际模型名", "configRevision": "配置版本或哈希"},
  "responses": [{"id": "correction-01", "reply": "周五"}]
}
```

必须自行收集实际回复；脚本不调用模型、不发QQ、不安装第三方框架。报告记录场景哈希与运行标识。未提供的回复是 missing，词项检查失败是 failed，其余仍是 needs_review，需按 rubric 人工比较；不会把关键词命中称为聊天质量通过。未知/重复场景ID或畸形回复会拒绝。输入走真实世界书模块，但不是完整 DSH 会话、记忆召回或 QQ 端到端重放。

## 安装映射与回滚

| 本机源码 | 运行位置 |
|---|---|
| `plugins/aurabot-src/hub.js` | 当前角色宿主 `src/chat/hub.js` |
| `runtime-quality/delivery-store.mjs` | 同宿主 `src/features/delivery-store.mjs` |
| `claude-world/context-budget.mjs` | 同宿主 `src/features/context-budget.mjs` |
| `dafeiyu-recovery/onebot-client.mjs` | 同宿主 `src/onebot/client.js` |
| `runtime-quality/index.mjs` | 当前角色 `modules/runtime-quality/index.mjs` |
| `claude-world/world.mjs`、`context-budget.mjs` | 使用世界模块的角色目录；两文件一起发布，保留角色卡和数据 |

`scripts/02-plugins.sh` 已包含主实例的 hub 依赖、OneBot与运行质量模块安装映射；未替其他角色安装。`runtime-quality/context-budget.mjs` 仅为仓库内 re-export，部署 features 时应复制表中的独立实现，而非这个 re-export。

本次未部署。上线前须重新读取服务器最新交接、核对共享源码被哪些角色使用并保存受控备份，只发布本次审核后的文件，不能拿本机旧整文件覆盖另一终端线上改动。回滚先核对后续修改，再撤销本次独立差异；hub 与 helper 保持配套。回执文件属于运行数据，回滚源码不清理它们。无需覆盖记忆、人格或登录态。

## P0复审补充与继续验证

OneBot `status: async` 或数值 `retcode: 1` 只表示异步提交，结果归为 unknown；冲突或畸形状态同样不能触发语音补发。明确失败仍保留文字回退。结果落盘失败留下的 pending 文件在内存中已结束，后续清理按未知历史记录处理，不会永久占用在途豁免。

在完整仓库、允许本地回环监听的终端运行：

```bash
python3 scripts/verify-quality-release.py --manifest /path/to/SOURCE_MANIFEST.json --output /path/to/new-evidence-directory
```

候选包的清单用于校验本批源码；包本身不含完整宿主、全部测试依赖或运行配置，不能当独立安装包。先核对文件指纹，随后监听预检、全仓Node测试、安装替身测试及验证器自测。非零退出立即记录失败，监听受限记为 environment_blocked；通过只代表 local_suites_passed，不代表生产验收。全仓其他源码仍以执行时工作区为准。

候选源码保留共享文件中原有修改，必须与服务器逐项比对，不能整包覆盖。
## 连发与宿主能力核对（后续本地候选）

允许的私聊新输入、需要回应的群输入会更新输入版本。发送前和异步发送hook返回后核对生成时版本与机器人身份；不同版本停止旧回复剩余气泡。TTS完成后同样检查，已发出的请求仍记录实际结果，不能撤销或重发。重置聊天会使待发回复失效；无关群聊不触发这一规则。直接呼叫群聊的合并等待不超过500ms，其余沿用已有合并上限和steer。不能仅凭插件层检查证明宿主模型已经消费了某次steer；完整宿主竞态仍需联测。

等上一轮结束的本地队列现在会在原有4分钟busy截止时重新检查，即使缺失turn/end也不会永久困在插件等待标记中。这只保证重新尝试交给宿主，不表示强制取消了宿主中的旧模型任务。

hub新增 `subscribeDeliveries(listener)`，返回取消订阅函数；提供真实调用结果和实际文字气泡，内容只在进程内供当前绑定模块处理，不随通用回执落盘。模拟capture不产生此事件。订阅失败只警告，不改变发送结论或重发。相处约定和经历冷却已接入。

quality状态新增 `hostCompaction`，只检测当前宿主是否暴露原生 `compactNow` 接口；`automaticPolicy: not_inspected` 明确未检查生效策略。不会调用压缩、改模型或历史。本机安装包已发现原生自动压缩/工具结果修剪能力，后续应核对线上版本和挂载策略，不另写字符串截断历史；本机包存在不等于服务器已经启用。
