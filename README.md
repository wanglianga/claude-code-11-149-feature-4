# 有理平面分区编辑台 · Rational Subdivision Workbench

一个**纯本地**的平面分区编辑台：React 负责区域清单与交互，TypeScript 核心用
**bigint 精确有理几何**完成全部几何核算，SVG 绘制可选的边/面/顶点，
IndexedDB 保存工程。使用虚构的 12×6 矩形地块，**不连接任何在线地图**。

题目核心约束的落地方式：

- 工作域是有理坐标闭矩形；初始只有一个区域；顶点、边、区域都有稳定身份
  （`V-*` / `E<seq>` / `R-*`，合并/切分的身份删除全部进 `regionGraveyard` 并保留来源）。
- 区域以**有向 CCW 环（稳定顶点 id 序列）**为唯一源数据；共边表每次由环重建，
  边身份经 `edgeRegistry / edgeKeyIndex` 稳定化。外边恰邻 1 区、内边恰邻 2 区且方向相反，
  由 `validateDoc` 强制。
- 切分折线首尾必须精确落在现有边**内部**，切边位置生成共享顶点并**传播插入所有引用该边的环**
  （邻区一起改，T 接处天然切开，不存在“长边跨过 T 点”）。
- 合并要求至少一条正长边且并集拼成**单环无孔**；拖点仅限非域角顶点。
- 任何候选都要通过整包校验（域覆盖恰一次、环简单、面积正、边不交叉/不重叠、
  无零长边、外边无缝铺满域四边、面积守恒、有理探针逐点覆盖）才采用；
  失败一律返回错误并保留原稿。**不使用浮点 epsilon 吸附近点**（指针坐标先精确转回有理数，
  端点用精确正交投影落到被点边上）。
- 点在边上时返回该边及**全部相邻区**，不猜最近区；内部点用精确射线规则；
  面积用有向鞋带和；总面积相等之外另有拓扑多重性 + 外边链接 + 288 个有理探针的实际无缝核验。
- **分区面积栅格化（新增）**：用户指定有理输出矩形与正整数宽高后，每个像素对应世界中的
  半开小矩形，核心用 **bigint 精确多边形裁剪**计算它与每个区域的真实交面积（凹区多片合计、
  共线边精确处理），除以像素面积得到稀疏覆盖分数；域外部分独立记为 `OUTSIDE`，不补给最近区。
  每像素「各区 + OUTSIDE」分数之和**精确等于 1**；颜色由各区 RGB 乘分数加权后精确半入取整；
  赢家取最大覆盖、完全并列按稳定区域号（`doc.regions` 序）、OUTSIDE 最后。
  导出颜色 PNG、赢家类别 JSON 与稀疏覆盖 JSON，另有独立 Python 复算程序用 `Fraction`
  重新裁剪并解码 PNG 逐像素核对（见下文「五、分区面积栅格化」）。

---

## 一、本地启动

要求 Node.js ≥ 20（交付环境为 Node 22.14.0 / npm 10.9.2）。

```bash
# 1) 安装依赖（国内网络可使用项目 .npmrc 中配置的 npmmirror 源）
npm install

# 2) 启动开发服务器（默认 http://localhost:5173 ，绑定 0.0.0.0）
npm run dev
```

打开浏览器访问 <http://localhost:5173>。首次进入即载入 **12×6 域、单区域「全域地块」**；
也可以直接点顶栏 **「▶ 基准演练（题目流程）」**，自动按题目规定的六步执行并可逐步撤销。

生产构建与本地预览：

```bash
npm run build     # tsc --noEmit 严格类型检查 + vite 产物到 dist/
npm run preview   # 静态托管 dist，http://localhost:4173
```

## 二、Docker 一键启动（交付物含 Dockerfile / Compose / nginx）

```bash
docker compose up --build      # 构建并启动，访问 http://localhost:8080
# 或
docker build -t rational-subdivision-workbench .
docker run --rm -p 8080:80 rational-subdivision-workbench
```

镜像为多阶段构建：`node:22-alpine` 内 `npm run build`，产物由 `nginx:1.27-alpine`
托管（含 SPA 回退与 gzip）。`docker-compose.yml` 把容器 80 端口映射到宿主 **8080**。

> 说明：本交付所在的隔离沙箱内没有 docker CLI / daemon，因此 Docker 镜像未在该沙箱内实际构建；
> 等价的 `npm run build`（含完整 `tsc` 严格检查）已在沙箱实际执行通过。Dockerfile 与
> `docker-compose.yml` 按标准多阶段流程编写，在装有 Docker 的环境中可直接一键启动。

## 三、测试账号

**本应用无登录、无后端、无测试账号**：所有工程数据只写入浏览器本地 IndexedDB
（库名 `rational-subdivision-workbench`）与用户主动导出的 JSON 文件。
自动化验证也不需要任何账号或网络（依赖已随 `npm install` 安装；`fake-indexeddb`
在测试中提供 IndexedDB 实现）。

- 想快速看到题目规定的完整样例：打开页面后点 **「▶ 基准演练」**。
- 想手动操作：初始工程就是 12×6 单区域，按下文操作手册自行切分/拖点/合并。

## 四、验证方式与本次实际执行结果

所有验证均在本工作区实际执行（基线 2026-12-04；栅格功能与全量复跑 2026-12-05，Node v22.14.0 / npm 10.9.2 / Python 3.12.10）。

| 命令 | 作用 | 实际结果 |
| --- | --- | --- |
| `npm run verify` | 原 35 项断言（场景/失败用例/往返/IndexedDB）+ 栅格化 **15 项**断言（`scripts/verify-scenario.ts`，tsx 直接运行） | `合计 50 项：通过 50，失败 0` / `VERIFY_RESULT: ALL_PASS` |
| `npm test` | Vitest 5 个文件：核心 31 项核验逐条 + 有理算术/作业守卫/审计/改名、IndexedDB、jsdom App 交互，外加 `test/raster.test.ts` 13 项（含 512² 窄条）与栅格弹窗 DOM 接线 1 项 | `Test Files 5 passed (5)` / `Tests 56 passed (56)` |
| `npm run smoke` | `react-dom/server` 渲染整个 App（含常驻挂载的栅格弹窗），捕获渲染期错误并校验关键文本 | `SSR_SMOKE: OK（全部关键界面文本存在）` |
| `npm run build` | `tsc --noEmit`（strict + noUnusedLocals，含 scripts/test）+ `vite build` | 成功；产物 `dist/assets/index-*.js` ≈ 267 kB（gzip ≈ 94 kB）、CSS ≈ 19 kB |
| `npm run raster:export` | 运行 15 项栅格断言，并把 12 个作业（10 个完整运行 + 取消边界 + 超大预算拒绝）的独立文件写入 `raster-output/` | `栅格断言 15/15 通过；导出作业 12/12 成功` / `RASTER_EXPORT_RESULT: ALL_PASS` |
| `npm run raster:recompute` | **外部独立复算** `scripts/recompute-raster.py`：Python `Fraction` 自行裁剪，核对全部 512²=262,144 像素的分数/总和/赢家/混色，解码两张 PNG 逐像素核对，并校验 confirmation 的 sha256 | `外部复算 12 个作业；失败计数 0` / `RECOMPUTE_RESULT: ALL_PASS`（报告 `raster-output/recompute-report.json`） |

复现：

```bash
npm install
npm run verify          # 退出码 0 表示全部通过；失败时退出码 1 并打印 FAIL 明细（50 项）
npm test                # 5 个测试文件、56 个测试
npm run smoke
npm run build
npm run raster:export   # 生成 raster-output/<run>/ 四类独立文件 + PNG
npm run raster:recompute  # Python 标准库独立复算（python3 已在 PATH）
```

`npm run verify` 的 50 项 = 原 31 项核心检查（下方第 1–10 条）+ 4 项 IndexedDB 往返
+ 15 项栅格检查（D1 对角 1×1/2×2、D2 窄条 64/512、D3 凹 U 两片、D4 负坐标/部分域外、
D5 共线边面积守恒、预算守卫、非法规格、取消行边界、并列赢家、半入混色、产物自洽）。

`npm run verify` 覆盖的检查点（与题目逐条对应）：

1. **基准流程六步成功**：12×6 → x=4、x=8 三竖带（各 24）→ 中带 y=3 横分（南/北各 12，
   T 接顶点 `V-MW=(4,3)`、`V-ME=(8,3)` 传播进西带/东带环）→ 拖 `V-MW` 到精确点 `(9/2, 5/2)`
   → 查询所有邻区与中部点的 3 条接边 → 合并两中块。
2. **终态精确面积**：西带 `51/2`、中带（合并）`45/2`、东带 `24`，合计 `72`（== 域面积，
   且 `validateDoc` 的拓扑无缝与 288 个有理探针全部通过）。
3. **各区环边序**与稳定顶点序列逐点一致（断言中给出实际环序列）。
4. **共边表**：4 条当前内边均恰邻两区、方向相反；8 条域外分段各只邻一区并无缝铺满四边。
5. **共边来源链**：`V-B4|V-MW` 为 `split-subdivided`，`fromEdgeId` 指回 x=4 首条竖切边
   `V-B4|V-T4`（`cut-chain`，已退役留档）；合并删除的 `V-ME|V-MW` 保留 `merge-removed` 来源。
6. **邻区查询**：拖点后西带邻南/北、南块邻西/东/北、北块邻西/东/南；`V-MW` 真实接 3 条共边。
7. **身份墓碑**：`R-DOMAIN / R-REST / R-M`（切分替换）与 `R-M-S / R-M-N`（合并删除）
   均有精确面积、后继 id 与来源说明。
8. **失败保原稿**：穿区折线 `(2,0)→(5,3)→(2,6)` 被拒（`interior-outside`/边界交叉），
   文档序列化前后逐字节一致；拖 `V-MW` 到 `(-2,3)`（越界/自交）被整检拒绝；
   拖到与 `V-B4` 重合产生零长边被拒；拖域角 `V-D00` 返回 `corner-fixed`；
   合并不相邻的西/东带返回 `no-shared-edge`。
9. **边界几何**：宽 `1/1000` 的极小有理窄区合法、探针覆盖、面积与点命中正确；
   把 `V-MW` 拖到 `(4,2)` 形成共线连续边后，`(4,5/2)` 精确命中 `V-MW|V-T4`
   并返回西带+北块两侧、`(4,1)` 命中 `V-B4|V-MW` 返回西带+南块，无“最近区”猜测。
10. **源文件往返**：终态与含 `(9/2,5/2)` 的中间版本经 JSON（Rat 序列化为
    `{"__rat_rational__":true,"n":"...","d":"..."}`）保存→读入→`rebuildAndVerify`
    （方向归一、边身份同步、探针覆盖）全部通过；IndexedDB 保存/列表/读回/自动保存/删除往返通过。

应用内 **「✔ 交付核验」** 弹窗会运行同一套核心 31 项检查（带版本守卫：核验期间文档若变更，
旧结果作废并提示，绝不回填）；底部状态栏有当前文档的实时拓扑校验与 revision。

---

## 五、分区面积栅格化（本次新增功能）

### 5.1 题面问题与精确口径

细边界可能只从像素角穿过，中心点采样整格看不见（`x=1/1000` 窄条在 64×64 时首列像素
中心 x=1/128 已在窄条外）。本功能对**每一个像素**给出真实覆盖：

- 输入：当前源工程（基础无缝有理地图，区域为 CCW 有向环）+ 用户指定的**有理输出矩形**
  （四个坐标均可填 `3`、`1/2`、`-1/4` 等分数）+ **正整数宽 W / 高 H** + 像素预算。
- 像素约定：输出第 0 行在顶部；像素 `(col,row)` 对应世界半开矩形
  `[x0,x1) × [yBottom,yTop)`，其中 `x0=minX+col·cellW`、`x1=minX+(col+1)·cellW`、
  `yTop=maxY-row·cellH`、`yBottom=maxY-(row+1)·cellH`，`cellW=(maxX-minX)/W`、
  `cellH=(maxY-minY)/H` 均为 `Rat`。边界是零测集，闭矩形裁剪面积与半开约定一致。
- 覆盖分数：`f(r,cell) = 精确交面积(P_r ∩ cell) / 像素面积`。裁剪用
  **Sutherland–Hodgman 四条半平面**、全程 bigint `Rat`（无 epsilon、无浮点判定）；
  区域包围盒只用于候选预筛，**绝不拿包围盒当交集**。
- 凹区裁剪可能产生多片：裁剪弱环被重建为若干 CCW 片段多边形，**各片面积合计**为该区面积；
  同一原区域的多片在 JSON/UI 中仍挂同一 `regionId`，身份不重复计数。
- `OUTSIDE`：`域外面积 = 像素面积 − 域矩形∩像素面积`（轴对齐有理求交），独立成类，
  **不补给最近区**。每像素恒有 `Σ_区 f + f_OUTSIDE = 1`（精确 `Rat` 相等，运行时逐格计数异常）。
- 混色：`RGB_c = round_half_up(Σ_cat rgb_cat,c · f_cat)`，半入取整用
  `floor(x+1/2)` 的 bigint 实现（如 127.5 → 128）；`OUTSIDE` 有固定预览色
  `#f3f5f9` 并写入规格与 JSON，外部复算用同一色表还原。
- 赢家：分数最大类别；**完全并列按 `categories[].order` 升序**（= 源工程 `doc.regions`
  稳定数组序），`OUTSIDE` 的 order 最大、永远最后。并列判定是精确分数比较。

### 5.2 规定样例的实际结果（`raster-output/` 已随工作区生成）

| 作业目录 | 规格 | 关键结果 |
| --- | --- | --- |
| `diagonal-1x1` | 单位方域，x+y=1 两区（红 `#ff0000` / 蓝 `#0000ff`），1×1 | 两区各 `1/2`；并列赢家 `R-SW`（order 0）；混色 `[128,0,128]` |
| `diagonal-2x2` | 同上，2×2 | 右上格全 `R-NE`=`[0,0,255]`、左下格全 `R-SW`=`[255,0,0]`；左上/右下两格各 `1/2`、混色 `[128,0,128]`（并列赢家按稳定号归 `R-SW`） |
| `sliver-64` | x=1/1000 窄条 + 余区，64×64 | 64 个首列像素（每一行）窄条分数 `8/125`；窄条交面积合计精确 `1/1000` |
| `sliver-512` | 同上，512×512 | 512 个首列像素窄条分数 `64/125`（≈0.512）；合计仍精确 `1/1000`；262,144 像素全部和为 1 |
| `concave-u-1x2` | 凹 U 区 + 矩形缺口，1×2 | 顶部行像素中 U 被裁成**两片各 `3/20`**，合计 `3/10`（分数 `3/5`），缺口 `2/5` |
| `negative-1x1` / `shift-2x2` | 输出矩形 `[-1/2,1/2]²`、`[-1/4,5/4]²` 等负坐标/部分域外 | 单格 `R-SW=1/4`、`OUTSIDE=3/4` 且 OUTSIDE 胜出，混色 `[246,184,187]`；2×2 含真实 OUTSIDE 且总和全 1 |
| `collinear-13x7` / `collinear-25x13` | 基准地图拖 `V-MW→(4,2)` 形成共线连续边，域对齐规格 | 各区栅格交面积合计与源环鞋带面积**逐区精确相等**（西 24 / 南 10 / 北 14 / 东 24） |
| `cancel-boundary` | 2048×2048 预算内大网格，第 2 行后取消 | `status=cancelled`、`completedRows=2`、4096 像素；写 `raster-partial.json`（边界 `nextRow=2`、`claimable:false`）与 `raster-coverage.partial.json`，**无 confirmation/PNG** |
| `oversized-budget` | 100000×100000（1e10 像素，预算 1e6） | 规格守卫返回 `budget-exceeded`，不进入计算；记录 `rejection.json` |

### 5.3 产物文件（源几何 / 规格 / 覆盖运行 / 确认，独立保存）

每个完整运行目录 `raster-output/<runId>/`：

- `source.geometry.json` — 本次运行绑定的源工程完整精确 JSON（与 `serializeDoc` 同格式，Rat 分数）；
  confirmation 记录其 sha256 与 `docId/revision`，保证「固定地图/矩形/分辨率，不拼接不同版像素」。
- `raster-spec.json` — 有理矩形四分数字、W/H、预算、单像素尺寸、像素半开约定、
  并列规则、半入取整规则、OUTSIDE 色表。
- `raster-coverage.json` — 稀疏覆盖：`categories`（含下标/id/名/色/RGB/order）与
  每像素 `{i,w,c,f:[{c,a,q}]}`（`w`=赢家类别下标、`c`=混色 RGB、`f` 仅列非零类别，
  `a`=精确面积 `{n,d}`、`q`=精确分数），以及 `stats` 与 `integrity` 计数。
- `raster-categories.json` — 类别导出：行主序 `winnerIndex: number[]`（每像素赢家下标）。
- `color.png` — 分数混色 RGB 的 8-bit PNG（`scripts/png-encode.ts` 无依赖编码；浏览器侧用 canvas）。
- `category.png` — 赢家类别纯色 PNG。
- `raster-confirmation.json` — 确认文件：文件清单、源 revision/sha256、全部产物 sha256、
  核查结论与统计。取消目录只有 `raster-partial.json` + `raster-coverage.partial.json` +
  规格 + 源几何，明确已算行边界且 `claimable=false`，任何程序不得把 partial 当完整导出领取。
- 根目录 `export-report.json`（导出作业与 15 项断言结果）、`recompute-report.json`（外部复算结论）。

### 5.4 外部复算

`scripts/recompute-raster.py`（仅 Python 标准库）**不引用任何 TS 实现**：解析源 JSON 的
Rat 标记为 `Fraction`，按同一规格独立写一遍 Sutherland–Hodgman 裁剪，逐像素比对稀疏条目、
总和、赢家与半入颜色；自带 PNG 解码（含 0–4 种滤波反算）核对两张 PNG 字节像素；
校验 confirmation 内 sha256；并专门核查 cancel 的 partial 边界/不可领取与 oversized 拒绝记录。
本次实际运行 12 个作业全部 `PASS`、失败计数 0（含 512² 全量）。

### 5.5 应用内操作

顶栏 **「▦ 面积栅格导出」** 打开栅格工作台：

1. 左侧填有理矩形与 W/H/预算（或点四个规定样例一键载入对应源工程与规格，或「矩形=当前域」）；
   规格非法（非正整数宽高、反向矩形、超预算）即时红字提示且不运行。
2. 点 **「▶ 运行面积栅格化」**：分块异步执行（每 4 行让出事件循环），进度条显示行进度，
   可 **「■ 取消」** 在整行边界停止；统计区显示**首次构造**（源环边数/构建 ms）、
   **实际边-半平面测试次数与交点数**、**面积片段总数**、**驻留量**（稀疏覆盖记录条数/每像素最多条目）
   与总和异常计数。
3. 中列是由精确分数生成的像素预览（canvas `ImageData`，`image-rendering: pixelated`）；
   **点击任意像素**，右列显示该像素世界框分数、每区交片 SVG 示意与各片段/精确面积/分数、
   OUTSIDE 份额、总和、赢家与混色 RGB。
4. 源文档一旦因拖边提交/撤销/重做/导入/刷新恢复而 revision 前进，控制器立即把当前运行
   标记为 **stale（旧覆盖先失效）**，横幅提示且导出按钮禁用；需重新运行。
5. 导出：`全套文件`（浏览器逐一下载 7 个文件）、单独 PNG/JSON 按钮，或支持 File System Access
   的浏览器点 **「📁 写入目录」** 直接落盘独立文件。命令行等价物为 `npm run raster:export`。

> 预览的平滑/放大颜色是分数像素的最近邻放大，**不是覆盖证据**；覆盖证据是
> `raster-coverage.json` 的精确分数与 `recompute-report.json` 的独立复算结论。

---

## 六、操作手册

### 工具（顶栏切换，快捷键见下）

- **选择**（默认）
  - 点击区域面：选中区域，右侧检查器显示精确面积、环顶点序、血缘与邻区；
    同时真实记录一次邻接查询与相关共边访问（见「审计 / 关系」页）。
  - 点击边（边周围有 20px 宽透明命中条，容易点中）：右侧显示 edgeId、规范键、
    端点精确坐标、长度²、**两侧区域名称/id 与有向方向**、共边来源链；选中边会按两侧区域色
    画出两个反向箭头。点击检查器里的邻区卡片可沿接边跳转。
  - 点击顶点：显示精确坐标、类型与经过的共边；**拖动蓝色非域角顶点**即可局部改边界，
    所有引用该顶点的环与共边同版更新。拖拽中显示候选：绿色提示合法、红色提示首个校验错误；
    合法松手才提交（进入撤销栈），非法松手原稿不动。域四角为黑色方块，固定不可拖。
- **折线分区**
  1. 点击一条边的内部作为起点（系统把指针位置精确投影到该边，得到边上的有理点；点到顶点会提示）。
  2. 点击目标区域**内部**添加折点（可多个；每次用精确射线规则判定必须恰在一个区域内部，
     且整条折线锁定同一目标区）。
  3. 再点击另一条边的内部完成；也可以不添加中间点，直接点另一条边做直线切分
     （系统自动寻找同时包含首尾两边的唯一区域）。
  - `Backspace` 撤销上一点，`Esc` 取消整条草稿。失败时错误弹 toast，**草稿保留**可修改。
- **合并**
  - 依次点击两个共享正长边的区域（清单行也可点选），左侧合并条显示两个选区与是否可合并；
    点 **「合并所选两区」**。若不共边或并集有孔/多环，核心事务拒绝并提示，原稿不变。
    合并后新区域带 `mergedFrom` 来源，旧身份进墓碑与审计注册表，可撤销恢复。

### 工程与数据

- **自动保存**：每次提交（切分/合并/拖点/改名/设色/撤销重做）后 500ms 防抖写入
  IndexedDB 的 `autosave-current`；重开页面自动恢复。
- **💾 保存 IDB**：把当前工程按 `doc.id` upsert 到 `projects` 仓库；
  **📂 已存工程**弹窗可打开/删除命名工程。
- **⬇ 导出 JSON**：下载源工程文件（精确分数 + 域 + 顶点 + 区域环 + 边注册表 + 墓碑 + 操作日志），
  这是可独立读入重建的**源数据**；**⬆ 导入 JSON** 读入后执行 `rebuildAndVerify`
  （环方向归一、边身份同步、全量校验 + 探针），校验不过拒绝载入。
- 区域颜色按**稳定区域 id** 持久化（清单行左侧色点）；区域名可点击改名（不改变 id）。
- **撤销/重做**：顶栏按钮或 `Ctrl/⌘+Z`、`Ctrl/⌘+Shift+Z`、`Ctrl/⌘+Y`（最多 100 步快照）。
- 画布右上有缩放（0.5×–24×、适应），左上显示指针世界坐标的精确分数；底部提示条随工具变化。
- 左侧 **「审计 / 关系」** 页：共边真实访问计数、操作/修补/拒绝/旧作业日志、
  常驻边身份注册表（含退役边与 `fromEdgeId` 来源链）、区域身份墓碑。

### 推荐的手工验收路径（约 1 分钟）

1. 点 **「▶ 基准演练」**，观察六步自动执行（每步都是独立可撤销的历史）。
2. 终态点中部斜接边 `V-ME|V-MW`：检查器显示「内边 · 2 区」、两侧为
   `中带（合并）` 与……（该边已在合并时退役）——请点当前的 `V-B4|V-MW` 或
   `V-MW|V-T4`：可见西带与中带（合并）反向共边及来源链。
3. 切到「审计 / 关系」，查看边访问计数与 `E18 merge-removed`、墓碑记录。
4. 按 `Ctrl+Z` 多次：合并撤销 → 中带·南/北重现；拖点撤销 → `V-MW` 回到 `(4,3)`；
   横切撤销 → 中带恢复为矩形。
5. 点 **「✔ 交付核验」** 看 31 项核心检查全绿；或命令行 `npm run verify` 看 50 项（含 15 项栅格）。
6. 点顶栏 **「▦ 面积栅格导出」**，选「样例 x+y=1」→ 运行 2×2：预览应见两角整色、两格混紫；
   点混紫像素可看两区各 `1/2` 与交片；再选「样例 1/1000 窄条」跑 64×64，首列每个像素都有窄条分数。

---

## 七、代码结构

```
src/
  core/                 # 与 React/DOM 无关的纯 TypeScript 几何与拓扑（可被脚本/测试直接运行）
    rat.ts              # Rat：bigint 分子/分母、归一化、精确比较、double→精确分数
    geom.ts             # 方向/共线/在线段上、线段相交分类、精确射线法、鞋带面积、投影参数
    model.ts            # ProjectDoc / Vertex / Region / EdgeRecord / 墓碑 / 操作日志类型与稳定键
    serialize.ts        # 精确分数 JSON 序列化/反序列化、cloneDoc
    topology.ts         # buildEdgeTable 共边表、syncEdgeRegistry、validateDoc、probeCoverage、
                        # classifyPoint、neighborsOf、edgesAtVertex、rebuildAndVerify
    ops.ts              # splitRegionByPolyline / mergeRegions / propose+commitVertexMove / 元数据
    project.ts          # createInitialProject（默认 12×6 单区域）与调色板
    scenario.ts         # 题目规定的确定性六步基准流程（UI 演练与验证共用）
    verification.ts     # 31 项核心检查（场景断言 + 失败用例 + 往返）
    audit.ts            # AuditLog（真实边访问计数）与 GeometryJobRunner（版本守卫）
    layout.ts           # SVG 显示变换（number 仅用于渲染；指针反算回 Rat）
    raster.ts           # 【新增】精确面积栅格化：规格/预算、像素半开框、S-H 裁剪、
                        # 凹区交片重建、OUTSIDE、精确混色/并列赢家、分块运行+取消+统计
    raster-scenarios.ts # 【新增】题面样例：x+y=1 对角、x=1/1000 窄条、凹 U、负坐标域外、共线边
    raster-artifacts.ts # 【新增】spec/coverage/categories/confirmation/partial JSON 构建与产物自洽复核
    raster-verification.ts # 【新增】15 项栅格断言（npm run verify 与测试共用）
    index.ts            # 桶导出
  store/
    workbench.ts        # 可观察 store：文档/撤销重做栈/审计/自动保存/演练/核验版本守卫
    raster.ts           # 【新增】RasterController：运行/取消/进度/revision 失效（useSyncExternalStore）
    idb.ts              # IndexedDB projects + meta(autosave) 封装
  components/
    App.tsx             # 布局与交互编排、快捷键、导入导出、栅格弹窗入口
    MapCanvas.tsx       # SVG 画布：面/边/命中条/顶点拖拽/草稿/箭头/网格/缩放
    RegionPanel.tsx     # 区域清单、改名、设色、合并选区
    Inspector.tsx       # 区域/边/顶点检查器、邻区跳转、来源
    AuditPanel.tsx      # 访问计数、日志、边注册表、墓碑
    RasterModal.tsx     # 【新增】栅格工作台：规格表单、分数预览 canvas、像素交片检查器、导出
    Modals.tsx          # 已存工程弹窗、核验结果弹窗
    types.ts
  styles.css
  main.tsx
scripts/
  verify-scenario.ts    # npm run verify：50 项断言（31 核心 + 4 IDB + 15 栅格），退出码即结论
  raster-export.ts      # 【新增】npm run raster:export：生成 raster-output/ 全部独立产物
  recompute-raster.py   # 【新增】npm run raster:recompute：Python Fraction 独立复算 + PNG 解码核对
  png-encode.ts         # 【新增】无依赖 PNG 编码器（Node/zlib，供导出脚本）
  ssr-smoke.tsx         # npm run smoke：App SSR 渲染冒烟
test/
  workbench.test.ts     # 核心 38 项（含 31 项核验与作业守卫）
  raster.test.ts        # 【新增】栅格 13 项（规定样例/边界/预算/取消/控制器失效/产物）
  raster.modal.dom.test.tsx # 【新增】jsdom 栅格弹窗接线 + revision 失效
  idb.test.ts           # IndexedDB 往返（fake-indexeddb）
  app.dom.test.tsx      # jsdom + 真实 App 的演练/核验/拒绝链路（3 项）
raster-output/          # 【新增】实际导出的 12 个作业产物 + export/recompute 报告（可删除后重新生成）
Dockerfile / docker-compose.yml / nginx.conf / .dockerignore
```

## 八、设计说明（题目允许的路线选择）

采用题目给出的**第一种路线**：保存有向区域环、每次重建共边表。跨操作的连接维护少
（切分/合并/拖点都只改环与顶点坐标，共边关系由环序列导出），代价是反复建表——
文档规模为几十个环边，精确 bigint 运算下建表与全量校验均为毫秒级，且拖拽预览走纯函数
`proposeVertexMove`，不污染历史。稳定边身份通过 `edgeKeyIndex: 规范顶点对 → edgeId`
注册表在重建时保持：拖点不改顶点对所以 edgeId 不变；切边产生新分段 edgeId 并写
`split-subdivided / fromEdgeId`；合并删除的共边标 `retired + merge-removed`，记录不删。

**为什么面积相等不够**：校验器同时强制（a）每条共边 1/2 重与方向相反、
（b）单边集合按四条域边做一维区间链接（起点接域角、相邻区间端点精确相等、无缺口无重叠）、
（c）全局边对交叉/共线重叠/非共享 id 接触（未切 T 接）检查、（d）24×12 半格偏移的
288 个有理探针逐点分类（边探针必须被其全部使用区 boundary 命中）。像素上看不见的缝
在精确层会表现为区间缺口或未共享顶点接触，直接判失败。

**旧几何任务不回填**：所有提交使 `doc.revision + 1`；`GeometryJobRunner` 给作业编号，
核验结果返回时若作业已被更新作业取代或文档 revision 已前进，结果判 `stale` 并写审计，
不写入 UI 状态（有专门单测与 DOM 测试覆盖）。

**栅格化采用题目允许的第一种路线（逐像素精确裁剪候选区）**：不维护长期边事件条带，
每个像素先用区域精确包围盒做候选预筛，再对候选环做 4 半平面 S-H 精确裁剪；单像素检查器
复用同一函数即时重算交片。优点是无条带状态、局部窗口直接、拖边后只需把整版结果判 stale
并重建（输出分辨率变化本来就要重建整栅格）；代价是大图重复边判——512×512 全量在 Node
tsx 下约 5 s、浏览器分块让出事件循环可取消，统计中如实报告 `edgePlaneTests/crossings/
fragments/coverageEntries`（首次构造、实际边测试、面积片段、驻留量）。第二种边事件条带
路线可减少大图重复边判，但要承担编辑重建与条带状态维护，与本工程“环即源数据、每次重建”
的取舍不一致，故不采用。正确性由三层保证：核心逐格 `Σ分数=1` 与区域面积守恒计数、
`verifyCoverageArtifact` 对 JSON 的总和/赢家/混色复核、`recompute-raster.py` 的独立
`Fraction` 重裁剪 + PNG 解码复算。

## 九、运行时与环境备注

- 仅使用预装运行时 Node 22（`/opt/node-22/bin/node`，PATH 已含）；npm 源为
  `https://registry.npmmirror.com`（项目 `.npmrc` 已固化）。栅格外部复算脚本使用预装
  Python 3.12（`/opt/python-3.12/bin/python3`，标准库 only，无需 pip 安装）。
  PostgreSQL/Redis 本任务不需要（持久化按题意用浏览器 IndexedDB；栅格产物为本地文件）。
- 几何代码不依赖任何第三方库；React/Vite/TypeScript/Vitest 为应用工程依赖，
  栅格 PNG 编码与复算分别只用 Node 内置 `zlib` 和 Python 标准库。
- 浏览器要求支持 IndexedDB 与 Pointer Events 的现代浏览器（Chrome/Edge/Firefox/Safari 近期版本）；
  栅格预览用 Canvas 2D `ImageData`，目录直写为可选的 File System Access API（不支持时自动回退逐文件下载）。
