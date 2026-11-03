# ETMv4 不可变镜像基本块缓存：离线实验程序

2026-11-04，分支 `codex/etm-block-cache-20261104`。仅用于固定 raw + 固定代码镜像离线对照，默认关闭缓存。`ETM_EXPERIMENT_IMMUTABLE_BLOCK_CACHE=1` 才开启；动态代码/实时内存没有失效接口，不能直接推广。不是正式 bridge 更新，不包含/改变任何 FPGA bit 或 PS ELF。

目录内 `etm_storebuild.exe`、`libdwarf.dll` 为本次实测原字节。构建基线 `41e2cee` 加报告 manifest 所列两个 OpenCSD 文件改动；内嵌 buildSha 是配置时基线 HEAD，实际源码以已提交改动和 SHA 为准。

[评估、测速、验收与风险](../../docs/validation/etm-block-cache-20261104/README.md)，[完整 SHA/来源](../../docs/validation/etm-block-cache-20261104/manifest.json)。依赖及许可证仍按仓库现有 vendor OpenCSD/Capstone/libdwarf 目录提供。未合入主线、未替换固定程序、未推送。
