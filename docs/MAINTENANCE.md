# 维护者交接

先记下待维护实例、当前提交和上次发布回执，再按下表检查现场。服务单元、drop-in、进程和源码文件可能分别来自不同发布。

| 组件 | 运行依据 | 核验与恢复 |
|---|---|---|
| 主 QQ 与 Aurabot | `dsh-web` 的 FragmentPath、DropInPaths、MainPID、进程可执行文件与工作目录，实例目录下的配置和 modules | 读回 state 接口中的模块运行状态、OneBot 与登录身份。业务验证单独记录发送回执。恢复模块后重新检查加载结果 |
| 两个 WorkBuddy 网关 | 分别检查 `wb-proxy`、`wb-proxy-cn` 和各自监听器。记录两者实际读取的源码、Node 版本、认证文件引用 | 用 `scripts/03-services.sh --plan` 对照候选。在自定义安装中保留现场源文件、主单元和 drop-in，逐一验端口与服务 |
| 共栖控制台 | `/opt/cohabit-console/current` 的实际目标、服务主单元和角色绑定、SQLite 与配套密钥 | 编号 release 切换，保存回滚回执。检查健康端点、页面资源和角色绑定。恢复数据时使用同一批次的数据库和密钥 |
| 外部依赖 | DSH 宿主与原生包，三个插件提交，profile 锁文件 | 参照根 README 首装。在独立目录验证，再修改正在使用的实例 |

使用 `systemctl show <unit> -p FragmentPath -p DropInPaths -p MainPID` 获取现场路径。用 `readlink -f /proc/<PID>/exe`、`readlink -f /proc/<PID>/cwd`、`sha256sum <文件>` 核验。含有运行参数、用户数据、凭据或内部地址的证据保存在私有交接中。

每次变更的私有记录至少应包含以下内容。

- 时间、维护终端、任务范围、基线提交、分支及实际部署实例。
- 变更前后的源码摘要、受管路径、运行配置差异和需要保全的数据。
- 验证命令、所用版本、实际结果、失败时的副作用及未覆盖的真实环境。
- 版本目录、回滚回执、备份位置、具体恢复入口，以及回滚后要重验的指标。
- 部署状态、远端与本地差异、下一位维护者仍需完成的操作。

## 网关源码导航

`createProxyServer` 负责 HTTP 路由。模型清单和单模型详情分别由 `sendModelList`、`sendModelDetail` 提供。三个推理协议入口是 `handleChat`、`handleResponses` 和 `handleMessages`。变更流式终态时，同时运行 `gateway/terminal-state.test.mjs`、`gateway/messages.test.mjs` 和相邻协议测试。发布器复制单文件网关，修改依赖结构时也要更新安装和恢复清单。

插件的上游仓库和提交见 `scripts/plugins.lock`。随源码分发的 Aurabot 和小黑盒测试夹具保留上游许可，见 `plugins/aurabot-src/LICENSE` 和 `plugins/heybox-refresh/fixtures/LICENSE`。整个项目的授权范围应由权利人确认。
