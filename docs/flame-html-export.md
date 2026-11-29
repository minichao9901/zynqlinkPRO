# 可缩放的火焰图 HTML

在 Web 的火焰图中选定执行区间，点击 **导出交互火焰图 HTML**。也可在“记录与导出”选择“当前区间交互火焰图 HTML”。双击下载文件即可离线查看，不需要启动工作台或连接板卡。每个文件包含 **Timeline · 执行顺序** 和 **周期权重火焰图** 两个标签页，默认打开 Timeline。

- `＋/−`、滚轮：放大/缩小，滚轮以指针位置为中心。
- 鼠标左键拖动：显示蓝色选择区，松开后放大该区间，支持从左向右或从右向左框选。
- `Shift＋左键拖动`：横向平移；“复位”回到文件包含的完整区间，“上一级”返回之前的视窗。
- 点击调用段查看完整函数名、原始范围和调用路径；双击或“放大选中调用”定位该调用。
- 查找函数后用“上一个/下一个”定位，其他调用仍保留；深调用栈可纵向滚动。
- 键盘 `+/-` 缩放、左右方向键平移、`Home` 复位；`Esc` 取消尚未完成的框选/平移。
- 两个标签页分别记住缩放、历史、搜索、选中调用和纵向滚动位置。标签按钮可用左右方向键切换。

“按执行顺序”导出始终使用原始执行序号和完整调用深度，不合并重复调用、不使用页面显示分桶；横轴不是逐指令精确时间。事件和未知祖先标记保留。像素过窄时不显示文字，放大或悬停可看完整名称，数据仍在文件里。周期页按相同区间的真实周期计数对调用路径聚合，宽度代表累计周期，保留周期计数的归属说明，不将指令记录数换算为耗时。没有周期计数时仍显示第二个标签页，并明确说明不可用。周期计数不等于每条指令都有精确时间戳。

HTML自包含，无外部脚本、字体或网络请求。导出范围不能在离线文件里扩大到未包含的区间；需要更多数据时回工作台重新选区间导出。每个视图仍限制200000个调用段，超过时明确提示缩小区间。SVG兼容导出继续保留。

## CLI

```powershell
# 本工程统一入口；默认timeline，也可显式指定。
python -X utf8 toolbox.py trace export --record <记录目录> --format flame-html --flame-mode timeline --from-seq 7 --to-seq 42571 --out cdc-init.html
# 新bridge EXE的离线接口，不需要本机Python/Node，不启动Web服务。
.\dist\zynq-etm-bridge\zynq-etm-bridge.exe --trace-cli export --record <记录目录> --format flame-html --flame-mode timeline --from-seq 7 --to-seq 42571 --out cdc-init.html
.\dist\zynq-etm-bridge\zynq-etm-bridge.exe --trace-cli query --record <记录目录> --view summary --compact
```

HTML始终包含两个视图并默认Timeline；旧 `--flame-mode/--flame-weight` 参数继续校验，显式聚合节点 `--flame-root` 应用于周期页。SVG仍按原参数导出单个视图。两个视图各自受200000调用段上限约束，聚合导出也需其Timeline区间能够导出。

`--trace-cli --help`列出离线记录命令；`--trace-cli export --help`查看格式/范围参数。该EXE接口明确拒绝capture/target等硬件命令。一般启动仍双击EXE进入工作台；请保留整个程序目录及`_internal`。

Web CLI沿用已有网页方法，先发现接口，再调用：

```powershell
python toolbox.py --runtime <运行目录> page etm describe --target history
python toolbox.py --runtime <运行目录> page etm invoke exportFlame --target history --args '[{"mode":"timeline","format":"html"},{"captureOnly":true}]'
python toolbox.py --runtime <运行目录> page etm downloads
python toolbox.py --runtime <运行目录> page etm download <下载ID> flame.html
```

使用当前已选记录与区间；`captureOnly=true`只交给CLI下载捕获，普通点击仍触发浏览器下载，并保留“再次下载 HTML”链接。

本轮使用已有H743初始化及单次echo记录，未访问板卡。样例、截图与源码/冻结程序验收见 [交互HTML验收](validation/flame-html-20261102/README.md)。

双标签与框选放大的更新验证见 [双标签HTML交付](validation/flame-tabs-20261102/README.md)。

## 紧凑时间线

研究分支新增 `--compact-timeline`，用于外部解码器已经重建执行顺序和调用栈的记录。
输出沿用 CLI 的自包含 Timeline HTML。阶段按钮跳转到原始指令序号，窄调用段可放大，
函数搜索和调用详情读取完整数据。

```powershell
python -X utf8 toolbox.py trace export --record <目录> --format flame-html --flame-mode timeline --compact-timeline --out timeline.html
```

输入目录包含 `ptm-timeline.json` 和 `timeline-frames.gz`。清单版本为
`etm-compact-timeline/1`，包含指令序号域、函数名表、每层的调用段数、阶段标记、
ELF/原始 trace 的 SHA-256，以及压缩数据的 SHA-256。gzip 数据按层排列，每段依次保存
五个小端 uint32 字段，分别是函数索引、深度、起始序号、排他结束序号和上一层中的父段索引。
根层的父索引为 `0xffffffff`。同层按执行顺序排列，相邻调用段可间隔。导出会检查父段范围。
浏览器内窗口按像素绘制密集区域，放大后按原始调用段命中。

RK7100 实测使用同一份 9,674,384 字节 PTM 记录。Host 的 73,308 段和 Device 的
1,654,960 段均通过区间、父级与指令计数核对。Chrome 离线打开两份 HTML，验证了阶段跳转、
搜索、重置及全量序号显示。

### 同源双核总览

`--paired-timeline` 从同一份原始 trace 的两份紧凑记录生成一个自包含 HTML。
总览按共享的 TPIU 字节偏移展示 Host / Device 指令密度和阶段高亮。点击阶段时，两核定位到各自对应的指令序号。
每个窗格保留独立搜索和缩放，复位返回所选阶段。

```powershell
python -X utf8 toolbox.py trace export --record <双核目录> --format flame-html --flame-mode timeline --paired-timeline --out dual-core-timeline.html
```

`paired-timeline.json` 使用 `etm-paired-timeline/1`，绑定两核紧凑记录目录及共同 trace SHA-256，
存储字节总数、两核等宽密度桶、阶段字节区间、两核对应的半开指令序号区间和总览里程碑。
导出检查所绑定的 SHA-256、计数以及阶段覆盖。RK7100 在 Chrome 离线验收了初始化、训练、
枚举、OUT 与 IN 全部五个联动区间、总览色块跳转、两核搜索和窄屏布局。

#### 任意区间联动

`etm-paired-timeline/2` 在两个紧凑调用栈记录之外，为每核增加一个 gzip 同步索引。
解压后的索引是一组小端 uint32 对，分别累计得到有效 trace 字节偏移和该位置的首个指令序号。
末项给出 trace 末尾和该核的解码指令总数。CLI 会核对索引的 SHA-256、递增性、起点和末尾。
同一 trace 偏移上的相邻解码范围共享边界。

网页将 Host 放在 Device 上方。顶部总览拖选后，两核分别显示选中字节范围内的指令。
任一窗格内滚轮缩放和拖动平移都会更新共享范围。平移保持共享范围的字节跨度。
右键拖动或 Shift＋左键拖动用于窗格内框选放大。总览也可用右键拖选。复位回到最近一次总览拖选或阶段范围，`全程` 回到整份 trace。
某核在所选字节范围内无指令时，窗格直接显示该状态。每个窗格的横轴仍为本核指令序号。

#### 双核源码窗格

同源双核 HTML 的火焰图按调用深度使用所需高度。下方可嵌入两个独立的源码窗格，
左侧为 A9 #0，右侧为 A9 #1。点击任一核的火焰图时，两栏使用同一 trace 字节偏移定位。
所点核显示该指令，另一核显示同一偏移处的首条指令。若该偏移暂无另一核指令，窗格明确提示并清除旧高亮。
同一光标也显示在总览和两张火焰图上。缺记录的核用虚线标出相邻记录的边界，并显示无指令记录。
缩放或平移后，只要区间仍覆盖该偏移，就保留光标和源码高亮。
点击上层调用框时，详情同时显示光标处指令所在的最深层函数，源码继续跟随横向光标。
搜索跳转使用调用段起点。缺少对应源码时显示配对 ELF 的反汇编。PTM 标记为未执行的区间末条指令仍可定位，窗格在其位置显示「指令未执行」。

双核记录目录可附带 `paired-source.json`，支持 `etm-paired-source/1` 和 `etm-paired-source/2`，
使用 trace SHA-256 和每核 ELF SHA-256 绑定本次记录。清单包含源码正文、DWARF
地址范围、ELF 反汇编及每核压缩块目录，块数据保存在两个 `*-source-ranges.bin` 文件中。
`/2` 在区间长度字的最高位记录 OpenCSD 的末条指令未执行标志。
导出会校验文件指纹和执行序号覆盖。网页从本地 HTML 按块解压对应执行范围。

RK7100 的同一板测记录在 Chrome 复验了两核五个阶段共 600 个横向位置。与原始 PTM 重放和配对 ELF 对照，639 处有效高亮及 561 处对端缺记录提示全部一致，56 处未执行提示与 OpenCSD 标志一致。旧版源码索引也用相同 CLI 入口重新导出并在 Chrome 核对。
