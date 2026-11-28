# 小黑盒自主浏览刷新

已部署版 dsh-xiaoheihe 的自动浏览曾跨轮沿持久化 offset 继续向后翻，只有空流才回到顶部，容易错过后来插入的推荐。`apply.mjs` 在每个 browse 轮从 offset=0 开始，保留 seen/actions、轮内分页、五页限制、权限、额度和取消机制，不改账户、凭据或配置。

此补丁刷新的是当前推荐流，不保证上游只推荐新发布帖子。它不启动任务、模型、评论、回复或服务。

`scripts/02-plugins.sh` 已接入此步骤，重跑不会重复修改。适配源码限定 SHA-256 `bd420d5df33a1a4dda9edadaed330bb44ed2d41f92b0c8c211df7d80f92e7826`；输出限定 `4d42ee29ce2926dae66097c8db3ce85d091ac94a59b23bf6dc8cd7153e29dea2`。其他上游版本拒绝覆盖，需要审查并合并，不根据注释或单个字符串猜测已经修好。

只读检查：`node plugins/heybox-refresh/apply.mjs --check <插件目录>/lib/automation.js`。实际应用前按仓库交接规则核对并行任务、备份源码与运行状态；部署使用单文件补丁，不为更新此功能运行全量安装器。

回归：`node --import ./scripts/test-network-guard.mjs --test plugins/heybox-refresh/refresh.test.mjs`。包括六项行为探针、幂等/权限保留及拒绝未知源/符号链接，还有固定部署源码自带的26项自动化保护。fixtures 仅用于隔离验证，不作为运行载荷。
