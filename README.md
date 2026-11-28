# 大肥鱼 · 云端维护与部署

这套部署包把 QQ 的 NapCat / OneBot 接到 DSH 和 Aurabot，为角色提供对话、记忆、内容浏览与管理台。主 QQ 初装模板选择国服 WorkBuddy 的 `deepseek-v4.1-flash`。DSH 全局默认、主 QQ 的 provider 和管理台后台试聊是三处独立配置。已有实例以运行配置为准，渠道计费与可用性需分别核对。

## 从哪里接手

| 要处理的事 | 源码与验证入口 |
|---|---|
| 收消息、重连、发送及回执 | [主 hub](plugins/aurabot-src/hub.js)、[OneBot 恢复](dafeiyu-recovery/README.md)、[运行质量](runtime-quality/README.md) |
| 模型路由、账号池、流式协议 | [网关](gateway/wb-proxy.mjs)、[Gemini 网关](gemini-gateway/README.md)、[服务模板](services/) |
| 人格、历史、诊断和多角色 | [共栖控制台](ai-character-console/README.md)、[角色世界](claude-world/README.md)、[角色生活](role-life/README.md) |
| 语境注释、记忆边界、聊天约定 | [学习](social-learning/README.md)、[理解](dafeiyu-social-understanding/README.md)、[记忆](memory-discretion/README.md)、[约定](conversation-followup/README.md) |
| 自主浏览、主动搭话和视频任务 | [浏览经历](autonomous-experience/README.md)、[主动搭话](modules/speakup/)、[视频分析](bili-video/README.md)、[小黑盒补丁](plugins/heybox-refresh/README.md) |
| 固定版本、新装、回滚 | [插件提交清单](scripts/plugins.lock)、[基础依赖](scripts/00-deps.sh)、[服务安装](scripts/03-services.sh)、[控制台发布](ai-character-console/deploy/install.sh) |

[维护者交接](docs/MAINTENANCE.md)列出逐服务取证和恢复入口。两个维护终端的私有检出还保存 `AGENTS.md` 与 `docs/handoff/entries/`。接手时先对照最新记录、仓库提交、现场 unit/drop-in、主进程可执行文件、工作目录和源码哈希。公开仓库是可测试源码，生产选用的版本和私有运行配置分别登记。11 月 28 日核对时两个模型网关还使用独立维护的 Node 20 版本，主 DSH 和共栖使用 Node 22.20.0。请勿用当前源码目录直接覆盖线上网关。

## 开发和回归

准备 Node 22.20.0、Python 3.10+、Git 和 Bash。在仓库根目录执行以下命令。浏览器用 Playwright Chromium 和临时账号；Node 测试只允许回环网络。日志、退出码和截图写入指定的证据目录。

```sh
(cd ai-character-console && npm ci --ignore-scripts)
python3 -m venv /tmp/dsh-qa-venv
. /tmp/dsh-qa-venv/bin/activate
python -m pip install playwright
python -m playwright install chromium
python scripts/validate-local-review.py all "$(mktemp -d)"
```

也可以分别运行 `node`、`other`、`browser` 三种模式。快速复查写盘与恢复可执行 `node --test social-learning/learning.test.mjs ai-character-console/test/store-recovery.test.mjs`。测试从当前 Git 可见源码发现，历史故障快照留在证据目录。Node 24 兼容回归与目标 Node 22 分别记录。

## Linux x86-64 首装

1. 在目标 Ubuntu 主机准备一份**已选定提交**的源码副本。在 `conf/aurabot-config.json` 中填写机器人号、管理员、允许的群与私聊名单，核对人格、群策略、模型渠道及其私有凭据引用。不要将填写后的配置上传公开仓库。
2. 在目标 Linux 主机仓库目录，以 root 运行 `bash scripts/00-deps.sh`。这会安装 Node、pnpm、ffmpeg、Docker，并准备系统环境。
3. 在**拥有匹配 DSH runtime 的 Mac** 仓库目录执行下面命令。来源目录应包含 `node_modules/@deepseek-ai/dsh/package.json`，宿主版本为 `0.2.1-rc.3`。运行时属于外部输入，只有打包成 asar 的新版 App 时，请先准备该版本对应的解包目录。脚本校验 Linux 原生包名称、版本和 CLI，已有不同 runtime 必须另行评估迁移。

   ```sh
   DSH_RUNTIME_SOURCE="/path/to/dsh" bash scripts/01-runtime.sh root@your-server
   ```

4. 回到目标 Linux 主机执行 `bash scripts/02-plugins.sh`。脚本按清单取三个插件的固定提交。已有不同 HEAD 会停止；原有 profile、人格、账号与会话优先。脚本安装基础模块，B 站 ASR、额外角色与管理台按各自模块说明接入。
5. 执行 `bash scripts/03-services.sh` 安装主 DSH、国际网关与国服网关。已有受管文件若与候选不同，先按下节流程核对。安装逐项核对服务及 8377、8378、63482 的监听。
6. 执行 `bash scripts/04-napcat.sh` 准备 NapCat。首装设置仅回环监听，重跑保留已有 Compose 的镜像、端口和令牌。用单独的 QQ 小号扫码并核对 WebSocket；WorkBuddy、B 站与小黑盒登录分别完成。持有登录态的目录应限制访问。网页管理入口需要认证。

## 已有实例的升级与恢复

服务模板升级先执行 `bash scripts/03-services.sh --plan`。将输出与交接里的源码、三个 unit 及现场 drop-in 对照，特别确认 Node 路径、账号认证和模型协议。确认候选与目标匹配后才执行 `bash scripts/03-services.sh --upgrade <fingerprint>`。现场文件变化会使旧指纹失效。脚本在 root 私有备份目录保留旧文件和原先状态，服务或端口检查失败会恢复本次已修改的文件及服务状态。现场定制网关应使用对应发布包。

共栖通过 release 目录切换，按[控制台说明](ai-character-console/README.md)保留回滚回执。回滚业务前先看最近交接，避免覆盖后来发布的版本。生产验收分别记服务存活、模型目录可读、QQ 身份和 OneBot 连接、自然消息回执；端口已监听无法证明发送成功。

## 数据、权限和迁移

| 路径 | 需要保全的内容 |
|---|---|
| `/srv/dsh/plugins-data/aurabot/` | 角色配置、记忆、聊天记录、模块数据与会话映射 |
| `/srv/dsh/napcat/`、`/srv/dsh/heybox/` | QQ 设备状态、小黑盒登录与任务配置 |
| `/opt/llm-gateway/auth/` | 网关凭据与账号配置 |
| `/var/lib/cohabit-console/` | SQLite、WAL 和原始 encryption.key |
| `/srv/dsh/nekowhale-stickers/` | 表情库索引及本地资源 |

账号状态、聊天内容、私有配置、密钥和数据库应通过受控备份迁移。控制台凭据恢复必须同时具备配套数据库和密钥。QQ 卡片、非官方客户端登录、模型额度、实体手机收件以及第三方平台行为依赖外部服务。
