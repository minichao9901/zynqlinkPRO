# ETMv3分页后继缓存 / 组合统计：离线研究程序

2026-11-04，`codex/etm-block-cache-20261104`。`etm_storebuild.exe` / `libdwarf.dll` 是本轮最终实测字节，不是bridge发布更新。新开关默认关闭；仅验证固定代码镜像的Cortex-M/Thumb及本报告输入，未达到F103原速持续流式能力。

使用仓库 `tools/bench_etm3_paged.py --help` 查看离线实验入口。[评估、分项测速、对拍、失败及复测](../../docs/validation/etmv3-jlink-analysis-20261104/README.md)，[完整SHA及源码身份](../../docs/validation/etmv3-jlink-analysis-20261104/manifest.json)。内嵌buildSha是早期配置HEAD，准确来源以manifest和同次提交的源码为准。

没有依赖或加载商业J-Link DLL；OpenCSD/Capstone/libdwarf许可证继续由仓库vendor目录提供。未上板、未合main、未替换固定程序、未推送。
