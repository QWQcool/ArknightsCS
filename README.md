<div align="center">

# ArknightsCS

**面向 Windows PC（官服 / B 服）的《明日方舟》自主维护本地私服、六期集成战略增强、泰拉明昼轻透玻璃风官方 Spine 2D 动态统一启动器、离线 Web GM / Studio 工坊与原生 C++ 双 DLL 伴侣工作区**

[![CI](https://github.com/QWQcool/ArknightsCS/actions/workflows/ci.yml/badge.svg)](https://github.com/QWQcool/ArknightsCS/actions/workflows/ci.yml)
![Platform](https://img.shields.io/badge/Platform-Windows%20PC%20(x64)-0ea5e9)
![Launcher](https://img.shields.io/badge/Launcher-ArknightsCS.exe%20%7C%20Official%20Spine%202D%20%2B%20Terra%20Glass-38bdf8)
![Python](https://img.shields.io/badge/Python-3.12-3b82f6)
![Native](https://img.shields.io/badge/C%2B%2B20-Zig%200.17%20Dual--DLL-f59e0b)
![Web%20GM](https://img.shields.io/badge/Web%20GM-React%2019%20%7C%20100%25%20Offline-10b981)
![Symbols](https://img.shields.io/badge/IL2CPP%20Symbols-168%2F168%20Verified-a78bfa)

[实机画面](#实机画面展示) · [系统架构](#系统架构一览) · [目录结构](#目录结构) · [核心特性](#核心特性) · [快速上手](#快速上手windows-pc) · [数据同步与自检](#数据同步与全量自检) · [致谢与引用](#致谢与开源引用)

</div>

> 本仓库**不包含、不分发**任何游戏客户端本体（`Arknights.exe`）；为方便免编译开箱直玩，随仓内置了预编译原生双 DLL（`ak-native/build/ak_bootstrap.dll`、`ak-native/build/ak_mod.dll`）与离线数据表快照（`ak-server/res/excel/`，仍可随时通过 `scripts/sync-gamedata.py` 追平最新官服）。游戏数据与角色等版权归鹰角网络（Hypergryph）所有，各上游授权与协议详见 [NOTICE.md](NOTICE.md)。

---

## 实机画面展示

### 官方 Spine 2D 全画幅极简启动器：根目录双击 `ArknightsCS.exe`（泰拉明昼轻透玻璃风 · 零配置本机按需解包 + 一键伴侣联动）

> 仓库根目录直接双击 **[ArknightsCS.exe](ArknightsCS.exe)** 即可运行，无需进入子目录寻找（Rust + Win10/11 系统 WebView2，约 830 KB 单文件，静态链接 WebView2Loader 零外部 DLL 依赖，100% 离线零外部 CDN，内置 Spine 3.8 WebGL 运行时），采用 **`1120 × 640` 全画幅无边框 Win11 原生圆角窗口（零顶部白边）**：
> - **开箱即见真动态立绘 + 方案 A 直控交互 + 本机零配置按需全量解锁**：随仓预置 1 套轻量默认体验包（**医疗升变阿米娅 · 寰宇独奏** `char_1037_amiya3_sale#13` Spine 2D + **拉特兰「澄空」/ 孤星「星迹」** WebP，位于 `ak-launcher-ui/assets/bundled_cache/`，仅 6.86 MB），首次打开即可零等待体验全画幅动态立绘与浅/深自适应磨砂玻璃；立绘舞台支持 **方案 A 直接操控**（鼠标直接拖拽移动位置、滚轮无级缩放、双击或按 `R` 键一键复位构图，短点戳一戳即可触发互动动作与语音台词字幕）。探测到本机官服 / B 服 `Arknights.exe` 后自动毫秒级按需提取并缓存至 `%LOCALAPPDATA%\ArknightsCS\asset_cache\`，完整解锁 **101 套官方动态 Spine 立绘**、**475 位全干员高清静态立绘**、**35 套官方泰拉主界面场景** 与 **中 / 日干员语音互动及台词字幕**。
> - **三档极简显隐 & 全功能一体化**：默认进入 **沉浸精简态**（右侧控制台默认收起，将 **92%+ 纯净画面** 完整留给干员与泰拉场景，仅在边缘保留轻透毛玻璃顶栏、紧凑干员名牌与右下角 `私服 / 官服` 快切及发光启动按钮）；点击右上角 **`☰ 控制台`** 丝滑滑出完整控制栏（纯原生 `Native` / 官服 `Standalone` 双模式、2×2 环境自检、**内置官服版本检查 / 一键同步数据表 / IL2CPP 符号哨兵**、存档槽位快切、Web GM / 伴侣 HUD / 自动贴靠侧栏与原版备份还原）；点击 **`👁`** 或按 **`H`** 键进入 **100% 纯净壁纸赏鉴模式**（隐去全部 UI 仍可自由拖拽、滚轮缩放与戳一戳互动，`H` / `Esc` 随时恢复）。未配置本地客户端时自动优雅回退至原创免版权 **晴空学园 / 樱吹雪 / 星夜晴港** 3 套高清主题，并支持拖入本地 PNG/JPG/WebP/GIF/MP4/WebM 换装与无黑窗流式彩色日志。

<table>
  <tr>
    <td width="50%" align="center">
      <img src="docs/images/showcase-launcher-sky.png" alt="ArknightsCS 1120×640 全画幅极简启动器实机画面：医疗升变阿米娅·寰宇独奏 Spine 2D + 拉特兰澄空浅云玻璃（沉浸精简态）" />
      <br />
      <strong>医疗升变阿米娅 Spine 2D 全画幅 + 拉特兰「澄空」沉浸精简态</strong>
      <br />
      <sub>实机渲染 <code>char_1037_amiya3_sale#13</code> 动态 Spine 2D（1120×640 全画幅无边框 Win11 原生圆角，零顶部白边）+ <code>bg_laterano_1</code> 自适应浅云玻璃；默认收起右侧控制台把 92%+ 画面还给干员，支持立绘直接拖拽/滚轮缩放/双击或 <code>R</code> 复位、短点戳一戳中文语音台词与 <code>H</code> 键 100% 纯净壁纸赏鉴</sub>
    </td>
    <td width="50%" align="center">
      <img src="docs/images/showcase-launcher-studio.png" alt="ArknightsCS 看板娘与泰拉场景工坊实机画面：医疗升变阿米娅 Spine 2D + 孤星·星迹深烟熏玻璃与官方干员切换" />
      <br />
      <strong>孤星「星迹」深烟熏玻璃 + 官方干员切换工坊（实时预览）</strong>
      <br />
      <sub><code>bg_lonetrail_1</code> 自动适配深烟熏玻璃；右侧「看板娘与泰拉场景工坊」内置真实本机索引：官方干员（101 套 Spine 动态 / 475 位静态高清）、35 套泰拉场景与原创自定义切换</sub>
    </td>
  </tr>
</table>

> **资源与语音说明**：为免去首次开箱等待，随仓仅预置了 1 套轻量默认视觉体验包（`ak-launcher-ui/assets/bundled_cache/`：医疗升变阿米娅 Spine 2D + 拉特兰「澄空」/ 孤星「星迹」场景，合计 6.86 MB，**不含版权音频**）；**中/日官方语音**及剩余 100+ 套官方 Spine 2D 立绘、470+ 静态高清立绘、35+ 泰拉主界面场景均由启动器调用 `scripts/extract-ak-assets.py` 在本机从用户自有 `Arknights.exe` **自动按需提取**并缓存至 `%LOCALAPPDATA%\ArknightsCS\asset_cache\`（**无需手动解包**，但需先运行 `.\scripts\setup.ps1` 安装 `UnityPy` 与 `Pillow` 依赖）。

> 以下截图来自本地真实运行的 **ArknightsCS 离线 Web GM 控制台**（`127.0.0.1:8444`，基于 **React 19 + TypeScript + Tailwind CSS v4** 重构，支持 **罗德岛 PRTS 暗黑 / 明日方舟终末地冷白工业** 一键双主题切换、`Ctrl+K` 全局快捷指令面板与 16 个顶层直达工作台，使用临时合成演示存档 `demo_doctor` 截取，100% 离线零 CDN）。

### 特色展示：S5 三栏可视化关卡制作器 & 2D 波次预览（PRTS 暗黑主题）

![S5 可视化关卡制作器实机截图](docs/images/showcase-s5-level-editor.png)

*三栏战术工作台（左侧 9 类地形画笔 Dock + 中央 2D 网格画布/多路线 SVG 叠加/时间轴出怪预览播放器 + 右侧路线/波次/实机与模拟器检查器），支持官服 `level_*.json` 导入二创、一键挂载实机载体关（由 `ak_mod.dll` 调用官方真引擎 `LevelUtils::LoadLevel` 热注入）以及清洁室 `arksim-v2` 模拟器双向互导。*

### 更多核心工作台画面（PRTS 暗黑主题）

<table>
  <tr>
    <td width="50%" align="center">
      <img src="docs/images/showcase-s2-roguelike-maker.png" alt="S2 肉鸽可视化地图编辑器" />
      <br />
      <strong>S2 肉鸽可视化地图编辑器 &amp; 节点检查器</strong>
      <br />
      <sub>拖拽网格节点、SVG 有向箭头、分层拓扑编辑、3 套可玩启动包与 20 节点四分支科技树</sub>
    </td>
    <td width="50%" align="center">
      <img src="docs/images/showcase-s3-story-workshop.png" alt="S3 原创剧情事件工坊" />
      <br />
      <strong>S3 三栏原创剧情事件工坊 &amp; 实机终端预览</strong>
      <br />
      <sub>左侧场景目录 + 中央脚本/选项编辑 + 右侧实时 PRTS 不期而遇终端预览（支持 <code>{{captain}}</code>/<code>{{gold}}</code> 变量替换与 8 类效果）</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" align="center">
      <img src="docs/images/showcase-trainer.png" alt="M4 局内 IL2CPP 战斗修改器" />
      <br />
      <strong>M4 局内 IL2CPP 战斗修改器</strong>
      <br />
      <sub>4 套一键预设 + 4 大语义分组 19 项局内实时开关 + 步进伤害/倍速滑条与 <code>F6–F10</code> 热键面板，与游戏内 <code>ak_mod.dll</code> 毫秒级双向联动</sub>
    </td>
    <td width="50%" align="center">
      <img src="docs/images/showcase-special-ops.png" alt="30 名限定特殊干员一键入队" />
      <br />
      <strong>30 名限定特殊干员档案墙（8 职业图标 / 稀有度色条）</strong>
      <br />
      <sub>覆盖 6★/5★ 肉鸽精英（Touch / Sharp / 暮落等）与高危 NPC（暴躁铁皮），一键 0 希望免费精二空降肉鸽队，缺失精二立绘自动启用阿米娅回退</sub>
    </td>
  </tr>
</table>

### 双主题切换：明日方舟终末地冷白工业主题（`endfield-light`）

![终末地冷白工业主题指挥总览实机截图](docs/images/showcase-endfield-light.png)

*右上角一键在 **罗德岛 PRTS 暗黑** 与 **终末地冷白工业** 双主题之间无刷新切换——纯白结构化卡片、黑曜石反白激活态与警戒黄饰条，实时呈现当前肉鸽态势、一键快捷 GM 指令与 `conf/config.json` 热重载配置。*

> **补充说明**：游戏客户端内的 DX11 中文 ImGui 菜单（`Insert`）与 `F6` 实时 DPS 浮窗实机画面暂未在无头环境抓取，可在本地启动 `Arknights.exe` 实机联调时截图补充至 `docs/images/ingame-*.png`。

---

## 系统架构一览

```mermaid
flowchart LR
  subgraph Client["Windows PC 客户端 (官服 / B 服)"]
    Game["Arknights.exe (Unity / IL2CPP)"]
    Boot["ak_bootstrap.dll (系统加载器 / DX11 ImGui / 热重载)"]
    Mod["ak_mod.dll (纯反射 IL2CPP Detour / 立绘兜底 / F6 DPS)"]
  end

  subgraph Server["ak-server 自主维护后端"]
    GameSrv["主游戏服 :8443 (协议 / 六期肉鸽 / 拒绝 admin)"]
    AdminSrv["隔离管理端 :8444 (Admin API / Studio S1-S5)"]
    WebGM["离线 Web GM (React 19 + TS 零 CDN 打包)"]
  end

  subgraph Storage["本地数据与外部联动"]
    Excel["res/excel/ (随仓离线数据表)"]
    Save["multi_sav/ 与 save/ (SL 快照 / 工坊产物)"]
    Sim["外部浏览器模拟器 (arksim-v2 JSON 互导)"]
  end

  Game --> Boot
  Boot -- "Shadow Copy 热重载" --> Mod
  Game -- "纯原生网络重定向 (:8443)" --> GameSrv
  Mod -- "非阻塞 WinHTTP (:8444)" --> AdminSrv
  WebGM -- "同源 REST API" --> AdminSrv
  GameSrv --> Excel
  GameSrv --> Save
  AdminSrv --> Save
  AdminSrv -. "清洁室 JSON 导出/导入" .-> Sim
```

---

## 目录结构

```text
ArknightsCS/
├── ArknightsCS.exe                    # 仓库根目录一键双击入口（1120×640 全画幅 Win11 原生圆角统一启动器，约 830 KB 单文件零外部 DLL）
├── ak-server/                         # 自主维护服务端（合并 OpenBachelorS + 六期肉鸽 + B 服兼容 + Admin/GM）
│   ├── src/openbachelors/
│   │   ├── bp/                        # 主业务蓝图、六期肉鸽 (bp_rlv2.py + r*.py)、B 服与支付路由
│   │   ├── admin/                     # 隔离端口 :8444 肉鸽/结局/预设/抽卡/生息演算/槽位/立绘/干员魔改/录像/LAN
│   │   └── admin_app.py               # 独立管理端 FastAPI 应用（严禁挂载到游戏端口 :8443）
│   ├── web-gm/                        # 100% 离线 Web GM 构建产物（由 ak-web-ui 编译输出，零外部 CDN，运行无需 Node.js）
│   ├── conf/ & data/                  # 服务配置与非版权模板
│   ├── res/excel/                     # 随仓内置离线数据表快照（可用 scripts/sync-gamedata.py 追平最新官服）
│   └── tests/                         # 六期肉鸽模拟测试 + 11 套无头 pytest 回归测试（含无版权表 CI 契约测试）
├── ak-companion/                      # 统一原生 WebView2 启动器 & 伴侣壳（Rust tao+wry，Win11 DWM 原生圆角 + /cache/ 安全路由与 <1ms 本地素材快路径，构建同步至根目录 ArknightsCS.exe 与 build/）
├── ak-launcher-ui/                    # 100% 离线泰拉明昼轻透玻璃全画幅启动器前端（1120×640 零白边、内置 vendor/spine-webgl.js、方案 A 拖拽/缩放/戳一戳舞台、三档极简显隐与 3 标签工坊，零外链）
├── ak-web-ui/                         # React 19 + TypeScript + Vite + Tailwind CSS v4 前端源码（PRTS 暗黑 / 终末地冷白双主题）
│   ├── src/components/                # 离线设计系统原语、8 职业几何 SVG 图标、可折叠战术侧边栏、Ctrl+K 全局指令面板
│   ├── src/views/                     # 16 个顶层直达工作台（指挥总览、肉鸽构筑/藏品/SL/特殊干员、M4 修改器、Studio S1~S5）
│   └── src/styles/theme.css           # 罗德岛 PRTS 暗黑 & 终末地冷白双主题 Token（100% 离线零外部字体/CDN）
├── ak-native/                         # 基于 il2cpp-mod-template 改造的方案 C 改良双 DLL（MIT / 开源 C++20）
│   ├── src/bootstrap/                 # ak_bootstrap.dll：系统加载器壳、DX11 ImGui 1.91.0、exit_guard、Shadow Copy 热重载
│   ├── src/mod/                       # ak_mod.dll：非阻塞 WinHTTP :8444 联动、原生立绘兜底/PNG 替换、6 页中文 ImGui、IL2CPP 工具箱
│   ├── il2cpp_core/                   # 纯导出 IL2CPP 反射层（零硬编码偏移）
│   ├── third_party/imgui/             # Dear ImGui 1.91.0（DX11 + 完整中文字体支持）
│   ├── build/                         # 随仓预编译 ak_bootstrap.dll & ak_mod.dll（免编译开箱直玩）
│   └── build.ps1                      # 增量构建 ak_bootstrap.dll 与 ak_mod.dll（自动调用便携 Zig 0.17.0 或 MinGW-w64）
├── assets/custom_illusts/             # 本地自定义立绘 .png 目录（内置 1024×1024 透明底 _placeholder.png 与 illust_fallback.json）
├── docs/
│   ├── images/                        # README 实机展示截图（Web GM / Studio S1-S5）
│   ├── STUDIO_PLAN.md                 # ArknightsCS Studio 总蓝图（Schema、API 契约、符号矩阵与 S1~S5 路线图）
│   ├── special_operators_audit.md     # 30 名模式限定特殊干员（6★ Touch / 暴躁铁皮 / 暮落等）全量审计
│   ├── gamedata_sync_and_analysis_methodology.md  # 数据同步、差异分析、官服追平 SOP 与存档导入指南
│   ├── lan_and_android_guide.md       # MuMu 12 / 安卓局域网联机与 :8444 安全说明
│   └── ak_native_extension_guide.md   # ak-native 双 DLL 架构、热重载与扩展指南
├── .github/workflows/ci.yml           # 轻量 CI：ak-web-ui 与 ak-launcher-ui 语法/离线零外链扫描 / 离线单测 / PS AST + Zig 双 DLL 编译与 PE 校验
├── scripts/
│   ├── setup.ps1                      # 一键安装 ak-server/.venv、复用/校验预编译双 DLL 与数据表（零子模块，缺失时自动同步/编译）
│   ├── sync-gamedata.py               # 独立拉取最新官服 res/excel 数据表、版本检查(--check-live)、变更分析(--analyze)与结构化输出(--json)
│   ├── verify-client-symbols.py       # 大版本离线符号哨兵（扫描 Qt5/libcurl 与 IL2CPP global-metadata.dat v29，已集成进启动器）
│   ├── import-save.py                 # 离线智能存档导入/预览/备份回滚 CLI（支持 B服/官服/森空岛/MAA）
│   ├── setup-toolchain.ps1            # 自动探测本地 Zig 0.17.0 / MinGW-w64，缺失时下载便携 Zig 至 tools/
│   ├── build-native.ps1               # 一键编译 ak_bootstrap.dll + ak_mod.dll（支持 -Target Mod 增量重编）
│   ├── start-server.ps1               # 启动游戏服 (:8443) + 隔离 Web GM (:8444)
│   ├── setup-pc.ps1 / restore-pc.ps1  # 注入/还原 PC 客户端（纯原生零 Frida：-Mode Native|Standalone 与 -ExePath / -DisableImgui）
│   ├── start-launcher.ps1             # 一键启动全画幅极简统一 GUI 启动器（优先调用仓库根目录 ArknightsCS.exe）
│   ├── extract-ak-assets.py           # 跨机零配置本机官方资源按需解包器（LZ4AK + Spine 3.8 + 静态高清立绘 + 35 泰拉场景拼接 + 中/日语音）
│   ├── build-companion.ps1 / launch-companion.ps1  # 编译/拉起统一启动器与伴侣壳（支持 -Mode Launcher|Console|Rail|Hud）
│   ├── launch-pc.ps1 / start-pc.ps1   # 智能一键启动器（纯原生启动、自动发现游戏路径/UAC 提权/端口回退/-CheckOnly/-CheckSymbols）
│   ├── setup-lan.ps1                  # 局域网联机配置开关（-Status / -Enable / -Disable / -ExposeAdmin）
│   ├── test-roguelike.ps1 / test-all.ps1  # 肉鸽回归与全量验收（支持 -NativeSmoke 无头热重载冒烟）
│   └── generate-placeholder-illust.py # 纯 Python 标准库生成 _placeholder.png
├── start-pc.bat / restore-pc.bat      # Windows 一键双击启动 / 还原原版客户端
└── NOTICE.md                          # 上游作者授权声明与各开源组件许可证归属
```

---

## 核心特性

### 1. 自主维护服务端（`ak-server/`，独立数据表更新）
- 收编整合主服务端与六期集成战略（傀影 / 水月 / 探索者 / 萨卡兹 / 岁界园 / 黑流树海）完整逻辑，彻底摆脱上游补丁脚本。
- 同时兼容 **官服** 与 **B 服 Windows PC 客户端**（内置 `/api/remote_config/1/prod/bilibili/...`、`/config/prod/b/...`、B 服 U8 `extension` 解析与 `POST /pay/pollUnconfirmedOrders`）。
- **30 名特殊模式干员归一化**：解禁 `char_512_aprot`（暮落），按 `potentialRanks` 自动钳制潜能避免 UI 越界，保持基建过滤防崩溃，并支持通过 `include_special_ops_in_box` 实时切换常规干员栏显隐；肉鸽内支持 `type: "FREE"` 0 人口满配精二临时招募。
- **独立数据更新与变更分析**：运行 `python scripts/sync-gamedata.py --from-github --update-version --analyze` 即可离线脱离上游自动追平最新干员表与版本号，并输出新旧差异报告（详见 [docs/gamedata_sync_and_analysis_methodology.md](docs/gamedata_sync_and_analysis_methodology.md)）。
- **智能多格式存档导入（支持 B 服 / 官服）**：支持自动识别官服/B服 `/account/syncData`、森空岛 `player/info`、MAA 干员导出 JSON、私服存档 JSON 与原始 delta，提供 `strict`（忠实还原）/ `merge`（保留全图鉴+同步练度）、解析预览与导入前自动备份回滚（Web GM 与 `scripts/import-save.py` 均可用）。

### 2. 隔离 Web GM 控制台 & 肉鸽爽玩修改器（`http://127.0.0.1:8444`）
- **端口隔离与双主题离线终端**：游戏端口 `:8443` 严格拒绝所有 `/api/admin/*` 请求，管理端独立运行在 `127.0.0.1:8444`；前端采用 **React 19 + TypeScript + Tailwind CSS v4**（源码位于 `ak-web-ui/`，预打包至 `ak-server/web-gm/`，100% 离线零外部 CDN，日常运行无需 Node.js），内置 **罗德岛 PRTS 暗黑 / 终末地冷白工业** 一键双主题切换、16 顶层工作台侧边栏与 `Ctrl+K` 全局指令面板。
- **肉鸽构筑器 & 隐藏结局就绪**：实时修改当前局源石锭、希望、生命/上限、护盾、编队上限、难度（0~18）及各主题专属资源；支持六期全主题隐藏结局一键锁定与前置藏品注入、全队满级精二专三、发任意职业招募券、免费刷新商店。
- **藏品百科 & 自定义套装预设**：按中文/ID 模糊检索全部六期藏品，内置 5 套动态主题爽玩预设（**国王套 / 攻速爆表 / 无限印钞 / 全员神装 / 召唤流**），并支持保存/管理/一键应用自定义藏品预设。
- **全卡池抽卡模拟器 & 货币/关卡 GM**：覆盖 470 个历史/限定卡池（支持自定义 UP、软保底计数、可选写入仓库），支持一键解锁全关卡三星、无限抽卡与养成货币、可视化切换危机合约/保全派驻赛季。
- **生息演算 GM & SL (`SANDBOX_V2/V3`)**：修改天数/AP/基地等级/探索模式、全材料建材 9999 + 全区域解锁，并配备独立生息演算 SL 快照保存/回滚。
- **多存档槽位 & 可视化自定义立绘工坊**：一键保存/切换命名存档槽位（内置「全图鉴满练档」「肉鸽开荒体验档」原型，切换前自动备份）；浏览器直接上传 PNG、预览缩略图、绑定替换干员并自动向 `ak_mod.dll` 下发 `reload_illusts` 热重载。
- **干员数值/技能魔改沙盒 & 战斗录像管理**：搜索全干员对比精二满级原版与魔改面板、4 套趣味预设（超大杯 3x / 0 费瞬发 / 99 阻挡 / 鬼畜高攻速）、方案 JSON 导入导出、AB `.dat` Mod 加载器开关；支持代理录像导出/导入/删除，并展示肉鸽拓扑状态与局域网 IP。
- **肉鸽工坊 & 实时 DPS 战报墙（创作工坊 Studio S1~S5，6 个顶层直达工作台）**：
  - **地图与规则（S2）**：纯离线 SVG 拖拽节点地图/路线编辑器（`.akrogue.json` CRUD、导入导出、关卡检索与一键注入当前肉鸽对局），自带 3 套可玩启动包（**全方舟 Boss Rush / 无尽深渊起手包 / 赌狗盲盒全商店局**）、无尽深渊模式 / 固定种子 / 混沌规则与 20 节点四分支自制科技树；
  - **剧情事件工坊（S3）**：`.akstory.json` 多分支原创肉鸽事件编辑（支持 `{{captain}}`/`{{gold}}`/`{{hope}}`/`{{zone}}` 等动态变量预览、条件检定与 8 类效果结算），激活后自动绑定官方载体场景并由 `ak_mod.dll` 热替换文案；
  - **自定义干员工坊（S3）**：`.akchar.json` 原型管理、跨干员最多 3 技能嫁接、自定义立绘热重载绑定、魔改面板同步、一键写入仓库或空降当前肉鸽队，并将自定义名称同步至 DPS 浮窗与战报；
  - **整合包 & 审计（S4）**：一键导出/导入含 SHA256 校验的 `.akbundle.json` 整合包（含自定义关卡），提供导入前只读冲突审计与缺失引用检查（`merge` / `overwrite` / `dry_run`）；
  - **关卡制作器 & 模拟器桥接（S5）**：9 地块网格画布、SVG 路线绘制与 2D 波次预览播放器、1,856 敌人检索与倍率覆写、官服 `level_*.json` 导入二创、一键挂载实机载体关由 `ak_mod.dll` 调用官方真引擎 `LevelUtils::LoadLevel` 运行，并提供清洁室 **`arksim-v2` 双向互导**、TCP 探测与目录导出联动外部浏览器模拟器；
  - **战斗 DPS 战报（S1）**：聚合展示 `ak_mod.dll` 上报的逐干员物/法/真/元素/治疗/承伤 DPS 战报墙。
- **30 名特殊干员一键入队**：按 `6★ 精英`（6★ Touch / Sharp / Pith / Stormeye / 郁金香 / Mechanist / Raidian / Misery）、`5★ 精英`、`高危 NPC`（暴躁铁皮 / 领主·Sharp / 盟约·辅助干员）、`预备干员` 分组，一键免费精二塞入当前肉鸽队。
- **肉鸽 SL 存档快照**：随时命名保存/一键回滚 `rlv2.current` 快照，支持开启 `auto_sl` 在 `moveTo` / `moveAndBattleStart` 前自动滚动保留最近 15 份节点存档。

### 3. 原生 C++ 方案 C 改良双 DLL（`ak-native/`）
- **`ak_bootstrap.dll` + `ak_mod.dll`**：由系统加载器随 `hgdownloadsdk.dll` 导入表启动（零手动映射限制、零外部 MinGW/GCC 动态运行库依赖），通过 Shadow Copy 副本加载支持游戏内 **`Ctrl+Alt+Shift+R` 秒级热重载 `ak_mod.dll`**。
- **游戏内 6 页中文 ImGui 菜单（`Insert` 开关）**：总览与联动（含全关卡三星、无限货币、多存档槽位切换与干员魔改徽标）/ 肉鸽构筑（含隐藏结局一键锁定）/ 藏品与套装（含自定义藏品预设）/ 特殊干员 & SL / 立绘替换 / 内置 IL2CPP 工具箱——全部通过后台非阻塞 WinHTTP 线程直连 `:8444`，绝不卡顿渲染线程。
- **原生立绘兜底与本地 PNG 替换**：当“暴躁铁皮”（`char_618_acrbot`）等特殊干员在客户端 AB 清单中缺失立绘时，自动回退至 **阿米娅**（`char_002_amiya` 精一/精二）防止换装页 `NullReferenceException` 卡死，并支持在 [assets/custom_illusts/](assets/custom_illusts/) 放入 `<illustId>.png` 或 `<charId>.png` 运行时替换贴图（内置 `1024×1024` 透明底 `_placeholder.png`，默认映射给 `illust_char_618_acrbot_2`）。
- **纯原生零 Frida 架构（`AK_ABI_VERSION=3`，零子模块依赖）**：`ak_bootstrap.dll` 内置 `Qt5Network.dll` + `libcurl.dll` 早期 inline detour，`ak_mod.dll` 内置 `UnityWebRequest.InternalSetUrl` 与证书校验旁路钩子；支持 `redirect_asset=0` 自动放行静态资源 CDN、`net_bypass_hosts` 自定义直连域名与 ACE/遥测域名默认豁免。默认 **`-Mode Native`** 启用纯原生私服重定向与 `:8444` Web GM 联动（从旧版升级时自动安全清理遗留 `florida-17.9.1.dll`）；使用 **`-Mode Standalone`**（或 `.\scripts\start-pc.ps1 -Standalone`）可在**官服/B服独立模式**下关闭网络重定向与 `:8444` 轮询，仅保留离线战斗修改器、立绘替换与 IL2CPP 工具箱。
- **M4 局内 IL2CPP 战斗训练器 & Studio S1/S3/S5 原生热注入**：与 `:8444` `TrainerState` 及游戏内 ImGui 面板双向联动，通过纯反射 IL2CPP detour 提供零费用/无限部署/全地形部署/零再部署冷却/无限技力与弹药/无敌/秒杀/伤害倍率/倍速/全图射程/对空/全图视野/自动开技能及 `kill_all_enemies`、`win_battle` 即时指令；支持从 `/api/admin/mods/active` 实时拉取并在 `OnUnitBorn` 注入干员倍率面板、从 `/api/admin/studio/runtime` 异步热替换肉鸽事件/选项文案（`story_injector`）与自定义干员名、从 `/api/admin/studio/levels/runtime` 热注入自制关卡至官方真引擎 `LevelUtils::LoadLevel`（`level_injector`），并提供可拖拽 **`F6` 实时 DPS / 治疗 / 承伤浮窗**（内存直读干员中文名、游戏逻辑时钟暂停自动冻结、全场/在场/近5秒口径与召唤物合拆切换、有效/溢出伤害与技能期统计）与战后本地离线战绩存档 / `:8444` 上报；内置局内快捷热键（**`F6`** DPS 浮窗 / **`F7`** 总开关 / **`F8`** 倍速轮换 / **`F9`** 清场秒杀 / **`F10`** 直接胜利）。
- **官方 Spine 2D 全画幅极简启动器 & 轻量 WebView2 桌面伴侣壳（根目录 `ArknightsCS.exe`，官服 Standalone / 私服通用）**：
  - 统一原生单文件入口 **[ArknightsCS.exe](ArknightsCS.exe)** 直接位于仓库根目录双击即用（约 830 KB，Win10/11 系统自带 WebView2，静态链接 WebView2Loader 零外部 DLL 依赖，同步保留 [ak-companion/build/ArknightsCS.exe](ak-companion/build/ArknightsCS.exe) 与向后兼容副本 [ak-companion.exe](ak-companion/build/ak-companion.exe)；100% 离线自定义 `aklauncher` 协议并支持 `/cache/` 安全路由与 HTTP `Range` 音频/视频流式播放）。
  - **跨机零配置本机官方资源解包（[scripts/extract-ak-assets.py](scripts/extract-ak-assets.py)）**：不随仓分发任何版权美术/音频，直接读取本机 `Arknights.exe`（支持 `StreamingAssets` + `PersistentData/Bundles` 热更覆盖与 LZ4AK 解压），点选即刻解包并缓存至 `%LOCALAPPDATA%\ArknightsCS\asset_cache\`，二次启动 `<1ms` 秒开；默认启用 **医疗升变阿米娅 · 寰宇独奏**（`char_1037_amiya3_sale#13`）动态 Spine + **拉特兰「澄空」**（`bg_laterano_1`）明昼场景，完整覆盖 **101 动态 Spine / 475 静态立绘 / 35 泰拉场景 / 中日语音与字幕**。
  - **泰拉明昼轻透玻璃全画幅启动器（[ak-launcher-ui/](ak-launcher-ui/)）**：**`1120 × 640` 全画幅无边框 Win11 原生圆角窗口（零顶部白边）** + Spine 3.8 WebGL 舞台；支持 **方案 A 立绘直控**（鼠标直接拖拽移动、滚轮无级缩放、双击 / `R` 键一键复位构图，短点戳一戳触发互动动画与自动淡出语音台词）与 **三档极简显隐**（默认收起右侧控制台把 92%+ 画面还给干员、`☰` 丝滑滑出完整控制栏、`👁` / `H` 键切换 100% 纯净壁纸赏鉴模式）；按场景亮度自动适配浅云 / 烟熏双玻璃质感，并集成 **版本更新检测 / 一键同步最新官服数据表 / IL2CPP 符号哨兵**、3 标签页 **看板娘与泰拉场景工坊**（官方干员 / 泰拉场景 / 原创 3 主题与拖入本地图片/MP4 动态壁纸、动画倍速与音量微调）、本地素材缓存管理、环境自检、在线/离线存档槽位快切与无黑窗流式日志抽屉。
  - **伴侣分析台 / 侧栏 / 透明 HUD 一体化联动**：与 `ak_mod.dll` 内嵌本地实时桥（`http://127.0.0.1:18445`，HTTP + SSE）无缝衔接，一键开关 **主分析台（[ak-ui/](ak-ui/)）**、**游戏外侧自动贴靠侧栏（SideRail）** 与 **可拖出游戏窗/副屏的透明鼠标穿透 HUD**（全局热键 `Ctrl+Shift+L` 锁定穿透 / `Ctrl+Shift+H` HUD / `Ctrl+Shift+R` 侧栏；支持 `--mode launcher|console|rail|hud`）。
- **ACE / DX11 安全降级开关**：若本机环境不希望使用游戏内 DX11 覆盖层，可在游戏目录 `ak_native.ini` 中将 `enable_imgui=0`（或安装时传 `-DisableImgui`），即可完全跳过 DX11 Hook，继续通过浏览器 `http://127.0.0.1:8444` 使用全部肉鸽构筑/SL/特殊干员功能。

---

## 快速上手（Windows PC）

### 1. 克隆并一键初始化
```powershell
git clone https://github.com/QWQcool/ArknightsCS.git
cd ArknightsCS
.\scripts\setup.ps1
```
仓库已完全去子模块、去 Frida，`setup.ps1` 仅需创建并更新 `ak-server/.venv`（含用于自动提取官方语音、Spine 2D 与泰拉场景的 `UnityPy`、`Pillow` 依赖），并直接复用随仓内置的 `ak-server/res/excel/` 与预编译 `ak_bootstrap.dll` + `ak_mod.dll`（免编译器开箱直玩）；仅在缺失或传入 `-RebuildNative` 时才会自动同步数据表或下载便携 Zig 0.17.0 重新编译。

> **老用户 / 多机同步提示**：通过 `git pull` 拉取更新后，请再次执行 `.\scripts\setup.ps1`（若仅补装 Python 依赖可运行 `.\scripts\setup.ps1 -SkipGamedata -SkipNative`）。未安装 `UnityPy` / `Pillow` 时，启动器仍可正常显示内置阿米娅 Spine，但无法自动提取干员语音与其他官方立绘/场景（语音与全量资源均在首次使用时自动按需提取到 `%LOCALAPPDATA%\ArknightsCS\asset_cache\`，**无需手动执行解包命令**）。

### 2. 为官服 / B 服 PC 客户端打补丁（可逆，自动备份 `.bak`）
```powershell
# 默认 -Mode Native：纯原生零 Frida 双 DLL（网络重定向 + ImGui/肉鸽联动/立绘兜底，弹窗选 Arknights.exe 或传 -ExePath）
.\scripts\setup-pc.ps1 -ExePath "D:\path\to\Arknights\Arknights.exe"

# 如仅需无 DX11 覆盖层的纯网页 GM 模式，可加 -DisableImgui
.\scripts\setup-pc.ps1 -ExePath "D:\path\to\Arknights\Arknights.exe" -DisableImgui

# 官服/B服独立模式（直连官服，不重定向网络 / 不连接 :8444，仅启用离线战斗修改器与工具箱）
.\scripts\setup-pc.ps1 -ExePath "D:\path\to\Arknights\Arknights.exe" -Mode Standalone
```
> 随时还原原版客户端：先关闭游戏，双击 `restore-pc.bat` 或运行 `.\scripts\restore-pc.ps1` 即可从 `hgdownloadsdk.dll.bak` 干净还原。

### 3. 一键启动游玩
- **推荐：直接双击仓库根目录 [`ArknightsCS.exe`](ArknightsCS.exe)**（免命令行、无需进子目录，1120×640 全画幅无边框 Win11 原生圆角窗口，默认收起控制台呈现 92%+ 阿米娅动态 Spine 画面，支持立绘直接拖拽/滚轮缩放/戳一戳语音、`H` 键纯净赏鉴、`☰` 滑出完整控制栏、无黑窗流式日志与一键伴侣 HUD）：
  ```powershell
  # 直接双击仓库根目录 ArknightsCS.exe，或在命令行运行：
  .\ArknightsCS.exe
  # 也可通过脚本启动（自动优先调用根目录 ArknightsCS.exe）
  .\scripts\start-launcher.ps1

  # 按需以伴侣分析台 / 侧栏 / 透明 HUD 模式启动
  .\scripts\launch-companion.ps1 -Mode Console
  ```
- **命令行一键启动**：**双击 `start-pc.bat`** 或运行智能启动器（自动检测 `Arknights.exe`、校验数据表与双 DLL、必要时 UAC 提权补丁、端口冲突自动回退并同步 `ak_native.ini`）：
  ```powershell
  .\scripts\launch-pc.ps1

  # 仅做环境/补丁/端口无侵入自检（可叠加 -CheckSymbols 校验客户端符号）
  .\scripts\launch-pc.ps1 -CheckOnly -CheckSymbols

  # 保持服务端窗口常驻 / 禁用游戏内 DX11 覆盖层
  .\scripts\launch-pc.ps1 -KeepServer -DisableImgui
  ```
- 也可分终端启动（纯原生模式下打完补丁后直接启动 `Arknights.exe` 即可）：
  ```powershell
  # 终端 1：游戏服 http://127.0.0.1:8443 + 隔离 Web GM http://127.0.0.1:8444
  .\scripts\start-server.ps1

  # 随后直接运行打过补丁的 Arknights.exe（或使用 .\scripts\launch-pc.ps1 自动联动）
  ```
- 进入游戏后：
  - 按 **`Insert`** 开关游戏内中文 ImGui 肉鸽/GM 菜单；
  - 按 **`Ctrl+Alt+Shift+R`** 在不关游戏的情况下热重载重新编译后的 `ak_mod.dll`；
  - 浏览器打开 **`http://127.0.0.1:8444`** 随时使用完整离线 Web GM 控制台。

---

## 数据同步与全量自检

```powershell
# 只读检查本地 vs 官服/B服/GitHub 镜像新鲜度
ak-server\.venv\Scripts\python.exe scripts\sync-gamedata.py --check --check-live

# 同步最新官服数据表与官方 Android/Windows 版本号并生成变更差异报告
ak-server\.venv\Scripts\python.exe scripts\sync-gamedata.py --from-github --update-version --analyze

# 离线预览/导入 B服或官服存档 JSON（支持 syncData / 森空岛 / MAA / 私服导出）
ak-server\.venv\Scripts\python.exe scripts\import-save.py --file my_bili_save.json --player bili_1000001 --mode strict --preview

# 离线扫描客户端大版本升级后的 Qt5/libcurl 与 IL2CPP global-metadata.dat 符号兼容性
ak-server\.venv\Scripts\python.exe scripts\verify-client-symbols.py

# 仅增量重编 ak_mod.dll（配合游戏内 Ctrl+Alt+Shift+R 热重载）
.\scripts\build-native.ps1 -Target Mod

# 运行全量自动化验收（加 -NativeSmoke 附加无头 ABI v3 WinHTTP + 热重载冒烟测试）
.\scripts\test-all.ps1 -NativeSmoke

# 查看/切换局域网联机配置（供 MuMu 12 / 安卓设备连接）
.\scripts\setup-lan.ps1 -Status
```

## 端口说明

| 服务 | 地址 | 说明 |
| :--- | :--- | :--- |
| `ak-server` 游戏服 | `http://127.0.0.1:8443` | 主协议服务与 Swagger (`/docs`)，严格拒绝 `/api/admin/*` |
| `ak-server` 管理端 / Web GM | `http://127.0.0.1:8444` | 隔离肉鸽构筑器、SL 快照、特殊干员入队、Web GM 与 `ak_mod.dll` 联动 |

更多架构细节、Studio 蓝图、数据同步方法论、局域网联机与扩展开发请查阅 [docs/STUDIO_PLAN.md](docs/STUDIO_PLAN.md)、[docs/gamedata_sync_and_analysis_methodology.md](docs/gamedata_sync_and_analysis_methodology.md)、[docs/lan_and_android_guide.md](docs/lan_and_android_guide.md)、[docs/ak_native_extension_guide.md](docs/ak_native_extension_guide.md) 与 [docs/special_operators_audit.md](docs/special_operators_audit.md)。

---

## 致谢与开源引用

`ArknightsCS` 的诞生与持续演进离不开以下优秀开源项目与社区作者的奠基工作，在此致以诚挚感谢：

### 核心上游基础
| 模块 | 上游项目 | 说明与协议 |
| :--- | :--- | :--- |
| **S 端（服务端框架）** | [**pfyy/OpenBachelorS**](https://github.com/pfyy/OpenBachelorS) | 构成 `ak-server/` 主服务端协议与框架基础；已联系原作者并获得明确授权进行自主维护与公开迭代 |
| **C 端（早期客户端代理 / 启动器基线）** | [**pfyy/OpenBachelorC**](https://github.com/pfyy/OpenBachelorC) | 构成项目早期 Windows PC / 模拟器 / 移动端 Frida 客户端代理与启动器基线（现已演进为纯原生双 DLL `ak-native/` 并移除子模块，仍保留诚挚致谢） |
| **肉鸽加强补丁（集成战略增强）** | [**DDD27433/openbachelors-roguelike**](https://github.com/DDD27433/openbachelors-roguelike) | 构成 `ak-server/` 六期集成战略（`rogue_1`–`rogue_5`）完整肉鸽玩法与测试增强（[GPL-3.0](ak-server/LICENSE.roguelike-GPLv3)） |
| **原生 C++ DLL 框架** | [**Mr-Courage/il2cpp-mod-template**](https://github.com/Mr-Courage/il2cpp-mod-template) | 构成 `ak-native/` 的 `il2cpp_core`、DX11 `Present` Hook、跨线程队列与内置 IL2CPP 工具箱基础（[MIT](ak-native/LICENSE.il2cpp-mod-template)） |

### 数据源、核心依赖与设计参考
- [**Kengxxiao/ArknightsGameData**](https://github.com/Kengxxiao/ArknightsGameData)：为 `scripts/sync-gamedata.py` 提供官服数据表与版本追平社区镜像支持。
- [**ocornut/imgui**](https://github.com/ocornut/imgui)（v1.91.0，[MIT](ak-native/third_party/imgui/imgui-1.91.0/LICENSE.txt)）：驱动 `ak-native/` 游戏内中文菜单与 DPS 浮窗界面。
- [**K0lb3/UnityPy**](https://github.com/K0lb3/UnityPy)（MIT）与 [**EsotericSoftware/spine-runtimes**](https://github.com/EsotericSoftware/spine-runtimes)（Spine 3.8 WebGL）：驱动本机官方资源按需解包（立绘 / 场景 / 语音）及启动器动态 Spine 2D 渲染。
- [**ChildeRolando/ArkDPS**](https://github.com/ChildeRolando/ArkDPS)：为实时 DPS 统计口径（全场 / 在场 / 近5秒、有效与溢出伤害、召唤物归属归并、暂停冻结）与独立伴侣展示形态提供了重要参考。

完整上游授权声明、许可证归属与免责声明详见 [NOTICE.md](NOTICE.md)。
