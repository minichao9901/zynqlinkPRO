# 历史分支与worktree清理归档

2026-11-04。用户授权清理ETM研究分支、Golden对拍worktree、旧HTML冻结构建worktree；先归档有效资料，保留tag，不改main及主目录数据，不推送、不操作硬件。

- `archive/etm-offline-research-20261104` 保留未采纳ETM实验的完整源码、候选程序及证据；删除的只是本地 `codex/etm-block-cache-20261104` 分支名。
- `archive/main-before-etm-cpp-20261103` 保留 `06452f2` 的完整历史对拍基准。原 `etm-golden-main-20261103` 目录没有未提交源码，build/tmp-long为空，只有可重建Python缓存。
- `archive/flame-html-build-20261102` 固定 `59284b9` 的HTML双标签/框选缩放源码，功能已在main。旧 `flame-html-build-20261102` 构建目录移除前，检查包内无data/records；文件SHA逐项与主目录独立历史归档比较。
- `archive/historical-worktree-cleanup-20261104` 保留本目录的完整清单、唯一差异文件、验证记录及清理审计。

`manifest.json`列明旧包所有路径/大小/SHA、独立保留的基座包及差异文件。字节相同的运行库/程序仍保留在主目录 `E:/zynqlinkPRO/build/bridge-archive/`，本次没有移动或改写；不同文件在 `preserved/<包名>/`。恢复旧包需按该包完整清单从基座选取相同文件并覆盖差异，逐项验SHA，不能只拿一个EXE当自包含安装包。不要删除主目录基座后再声称本差异归档包含全部运行依赖；固定源码tag仍可用于重新构建。

这里的旧包和结果是带时间的快照，不是当前bridge交付，也不表示当前板上配对。main旧文档中的已移除worktree路径同样为历史记录；如需对拍，需在新目录取回固定tag，不能未经用户新需求恢复已暂停研究。

本清理没有切换、提交或回退main，也没有写入主目录工作文件；另一会话在清理前推进main到ce4c150，按实际保护快照保留。本归档提交建立在旧HTML构建的detached HEAD上，只由tag保留，不合入main。完整清理结果见 `cleanup.json`。
