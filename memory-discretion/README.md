# 共同记忆与转述分寸（0.7.0）

按用户确认的方向保留同一角色跨场景的共同记忆，而不是把私聊和每个群拆成互不认识的人格。普通不敏感趣事仍可跨场景想起；模型依据来源、实际关系线索、当事人意愿与全部在场者决定是否自然提起。没有关系证据不能自行假定亲密，群聊不能只考虑被回应的人。

## 边界与分类

记忆 kind：unspecified（旧记录未分类）、fact、interaction、inference、promise。隐私 level：public、ordinary、personal、confidential；sharing：consider、ask、never、allow。旧数据不批量改写或自动视作公开；缺少分类时保留“待核实”语义。明确保密、要求先问与账号凭据有独立约束；私人敏感事项未经明确许可不对其他场景提供。普通趣事的得体与否由模型判断，不保证每次判断准确。

后台「记忆」可纠正文本、性质和转述方式。语义指纹检查冲突，不因命中计数改变而阻止编辑。已人工纠正或面板写入的记忆不会被自动合并/修订覆盖。模型 remember 工具可收紧边界，不能自行授予“已明确允许分享”。

旧人物档案保留供后台审阅；聊天不再直接注入缺少来源的缓存摘要，而从同一个记忆库按当前转述边界准备关于此人的事实片段，避免摘要绕过保密或让已纠正内容继续生效。检索、翻记忆工具、事件注入和整理时的旧事实比对使用相同边界。旧自动相处经验与说话观察降为可纠正参考，不强制套用固定口癖。角色互动不作为常驻人物事实；自动回忆需要当前话题或短句的上一句有词项匹配，不因“关于这个人”就每轮注入无关的送饭等旧事。主动翻记忆工具仍可按人查找，信息没有被删除。

## 部署映射

- `memory.mjs` → 共享 Aurabot `src/features/memory.js`
- `memory-module.mjs` → `src/modules/memory/index.js`
- `../ai-character-console/lib/memory-policy.mjs` → `src/features/memory-discretion.js`
- `../dafeiyu-social-understanding/index.mjs` → 各角色模块；保留角色名称和已有个别口吻调整

三角色内置模块读取各自 DSH_HOME 的数据；共享源码不等于角色间共享记忆。替换前比较线上源文件哈希并备份源码、数据；内置模块变更需要重启 DSH 进程，不重启 NapCat 或清除登录态。既有档案与记忆原文件保留，不做破坏性迁移。

私聊诊断使用被动记录，关联同一轮的 steer 补充和有限记忆准备摘要，不为每条私聊额外调用分析模型。日志只是上下文准备与生成记录，不证明模型确已转述或QQ已送达；旧私聊没有快照不能补造。后台可独立关闭私聊诊断。

验证：`node --test memory-discretion/memory.test.mjs`（隔离目录执行真实补丁源码），工作台 `npm test`、`test/browser_private_qa.py`。不对真实 QQ 发测试消息。

## 混合召回与语义重排（2026-11-04）

`retrieval.mjs` → Aurabot `src/features/memory-retrieval.js`，与本目录记忆主文件和模块配套部署。仅在 `ext.memory-retrieval.enabled=true` 时启用；部署配置片段见 `deploy/retrieval-config.json`，合并该片段，不能覆盖完整运行配置。

在宿主 `prompt` 异步过滤钩子里准备当轮记忆，沿用同步 context 接口，不改核心 hub。BM25 与中文向量各取最多 30 个候选，RRF 合并最多 30 个，再由当前角色模型返回带相关性分数的候选编号；不接受新编文本或未知编号。最终不超过现有 recallCount，相关度不足允许空结果。总检索等待默认最多 4500ms，服务不可用、输出异常或重排忙时退回原 BM25；未结束的模型调用完成前不再开启新的重排请求，避免超时堆积。短句原有上一句 BM25 回退仍保留。当前重排是复用聊天 LLM，并非另部署专用 cross-encoder。

向量由 `embedding-server.py` 在 `127.0.0.1:18379` 本地提供，fastembed 0.7.4 / BAAI/bge-small-zh-v1.5，单线程、CPU 60%、内存上限 450MB。虚拟环境和脚本位置 `/opt/dsh-memory-retrieval/`，系统用户 `dsh-memory`，unit 模板 `deploy/dsh-memory-retrieval.service`；模型缓存在 `/var/cache/dsh-memory-retrieval/`，无需新 API key。按 requirements.txt 安装依赖、复制脚本及 unit，创建系统用户后启动服务；`GET /health` 检查模型是否就绪。部署前核对服务器内存及端口占用，首次下载模型需要网络。

向量派生索引为角色数据目录 `memory-vectors.json`，只存文本哈希与向量，不迁移原记忆。启动及每分钟补建索引，更新文本/更换模型会失效，删除与过期记录在下次构建时清理，查询阶段始终先按当前有效记录与转述权限过滤，异步重排后及最终注入前再次检查当前记录指纹。新记忆在下次索引完成前仍可通过 BM25 检索。模型缓存可共享，角色记忆向量不能跨角色共用。向量数据属于敏感派生数据，不提交 Git 或放交接目录。

`GET /memory/retrieval`（沿用 Aurabot 的认证路由）提供 enabled、lastWarmAt/Ok、lastRecallAt/Mode，不返回记忆内容；现有 recall 日志的 why 会包含语义召回/语义重排。关闭 `ext.memory-retrieval.enabled` 即恢复 BM25；源码回滚需恢复配套文件，勿用完整旧配置覆盖后续其他修改。

验证命令：`node --test memory-discretion/memory.test.mjs memory-discretion/retrieval.test.mjs ai-character-console/test/memory-policy.test.mjs`。测试覆盖同义表达、无关话题空结果、权限过滤、异步期间人工修改/删除、缓存失效及超时回退。效果仍需真实使用观察；记忆重排不能验证事实真伪。


## PA-02：配置变化与派生缓存（2026-11-05）

预热和检索固定本次端点/模型身份与世代；异步嵌入或重排返回后重新核对。配置切换或停用时，旧响应不写入新缓存，也不作为本次语义结果返回；调用方沿原逻辑回退BM25。跨批次预热先暂存，全部完成且身份仍有效时才提交，避免部分旧批次混入新索引。

`memory-vectors.json` 当前采用schema=3。schema2及更早缓存可能已被错误身份或跳转目标标记，首次使用新代码时不加载其向量，按当前有效记忆重新派生；原记忆文件和权限设置不迁移、不删除。schema3且身份相符的缓存可继续复用。有效记录的删除/纠正与可见性复核仍由记忆主模块负责。

正确行为回归：`node --test memory-discretion/identity.test.mjs memory-discretion/retrieval.test.mjs memory-discretion/memory.test.mjs`，覆盖挂起预热时切换配置、跨批次、旧查询向量/重排迟到、A→B→A、停用、旧缓存重建与重启后复用。所有嵌入及重排都是替身。


## PB-03：嵌入请求不跟随重定向（2026-11-05）

嵌入fetch使用redirect=error：307/308及其他跳转均在转发正文前拒绝，不将记忆文本或查询转发到Location，也不把另一端点的向量写成原端点身份。失败沿既有调用链回退BM25；本地非跳转服务正常使用。schema升级为3，schema2和更早派生缓存统一重建，因为旧文件无法判断是否来自未校验跳转；原记忆和权限设置不变。

验证：`node --test memory-discretion/redirect.test.mjs memory-discretion/identity.test.mjs memory-discretion/memory.test.mjs`。真实本地HTTP覆盖307/308、同源跳转、预热/查询、零目标正文转发、旧schema2重建、安全schema3重启复用及实际记忆模块BM25回退，不发送外部请求或真实记忆。
