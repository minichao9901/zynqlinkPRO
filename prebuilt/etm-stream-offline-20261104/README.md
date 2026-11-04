# ETM 流式解码 / 增量统计：固定镜像离线原型

2026-11-04，分支 `codex/etm-block-cache-20261104`。`etm_storebuild.exe` / `libdwarf.dll` 是20秒模拟持续输入及补充场景的实际测试字节，不是正式bridge更新。

程序增加 `stream-experiment` / `stream-full-reference` 研究命令。使用仓库 `tools/bench_etm_streaming.py --help` 及 `check_etm_streaming_scenarios.py --help` 发现参数。仅固定raw+不可变ELF；研究缓存默认关闭，由离线测试子进程显式启用。F103 1倍速尚未通过，H743存在短时积压；没有硬件/USB持续流式验收，也不保存无限完整历史。

[实现、对拍、性能及边界](../../docs/validation/etm-stream-offline-20261104/README.md)，[SHA/源码/证据身份](../../docs/validation/etm-stream-offline-20261104/manifest.json)。内嵌buildSha仍是配置时的 `41e2cee`，本次源码改动以提交和manifest中的文件SHA为准。

现有 OpenCSD / Capstone / libdwarf 的许可证及来源继续由仓库 vendor 目录提供。未修改FPGA/PS或固定程序，没有推送。
