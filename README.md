# ArknightsCS

面向 **Windows PC** 的《明日方舟》本地私服与集成战略（肉鸽）增强整合工作区，采用 **Git Submodules** 统一管理服务端、客户端启动器与肉鸽增强补丁：

```text
ArknightsCS/
├── server/               # submodule -> pfyy/OpenBachelorS（主服务端，含 res/excel 数据表）
├── client/               # submodule -> pfyy/OpenBachelorC（PC/安卓客户端启动器与 Frida 代理）
├── plugins/roguelike/    # submodule -> DDD27433/openbachelors-roguelike（六主题肉鸽增强补丁）
├── patches/
│   ├── apply_patches.py  # 幂等补丁脚本：肉鸽模块、bp_rlv2 去重、player_data 兼容、B 服路由与支付接口
│   ├── client_launcher.py # PC 启动器包装：挂载运行时立绘兜底脚本（不修改 client/ 子模块）
│   ├── illust_fallback.js # Frida Hook：缺失立绘回退阿米娅 + 支持本地 .png 动态替换
│   └── illust_fallback.json # 立绘兜底与自定义覆盖映射配置
├── assets/
│   └── custom_illusts/   # 本地自定义立绘 .png 目录（内置 _placeholder.png 占位图）
└── scripts/
    ├── setup.ps1         # 初始化 submodules、打补丁、创建 server/.venv 与 client/.venv
    ├── update.ps1        # 重置补丁 -> 拉取上游更新 -> 重新应用补丁
    ├── start-server.ps1  # 启动本地服务端（默认 127.0.0.1:8443）
    ├── setup-pc.ps1      # 首次为官服/B 服 PC 客户端打本地补丁（支持 -ExePath，自动备份 .bak）
    ├── start-client-pc.ps1 # 以 Windows PC 附加模式启动 OpenBachelorC（支持 -NoCli / -SelfTestIllust）
    ├── restore-pc.ps1    # 还原官服/B 服 PC 客户端 DLL
    ├── generate-placeholder-illust.py # 纯标准库生成 1024×1024 透明底占位立绘 PNG
    └── test-roguelike.ps1  # 临时起服并运行肉鸽模拟测试
```

> 本仓库本身**不包含、不分发**任何上游源码与游戏版权数据，仅通过 Submodules 引用各上游仓库，并提供幂等集成脚本与兼容修复。

## 环境要求

- Windows 10 / 11
- Python **3.12**（已加入 `PATH`）
- Git
- 《明日方舟》官方 Windows PC 客户端（`Arknights.exe`）

## 快速上手（Windows PC）

### 1. 克隆仓库（含子模块）

```powershell
git clone --recursive https://github.com/QWQcool/ArknightsCS.git
cd ArknightsCS
```

### 2. 一键安装环境与补丁

```powershell
.\scripts\setup.ps1
```

该脚本会自动：
1. 检查并初始化 `server`、`client`、`plugins/roguelike` 三个子模块
2. 执行 `patches/apply_patches.py` 集成肉鸽增强补丁与上游兼容修复
3. 分别创建隔离虚拟环境 `server/.venv` 与 `client/.venv` 并安装依赖（无需全局安装 `pipx` / `poetry`）

### 3. 首次为 Windows PC 客户端打补丁（支持官服 / B 服）

```powershell
# 弹窗选择 Arknights.exe
.\scripts\setup-pc.ps1

# 或直接指定路径（免弹窗）
.\scripts\setup-pc.ps1 -ExePath "D:\path\to\Arknights\Arknights.exe"
```

在弹窗或 `-ExePath` 中指定你的 `Arknights.exe`（已同时兼容官服与 **B 服 PC 客户端**）。脚本会注入 `frida-gadget` 并把原始 DLL 备份为 `*.bak`。

> 提示：PC 支持在 `OpenBachelorC` 上游标记为 **Experimental**。需要切回原版客户端时，先关闭游戏再运行 `.\scripts\restore-pc.ps1` 即可从 `.bak` 还原。

### 4. 启动服务端与客户端

打开**终端 1** 启动本地服务端：

```powershell
.\scripts\start-server.ps1
# Swagger 接口文档: http://127.0.0.1:8443/docs
```

打开**终端 2** 启动 PC 客户端启动器：

```powershell
.\scripts\start-client-pc.ps1
# 可选参数：-NoCli（非交互日志模式）、-NoIllustFallback（禁用立绘兜底）、-SelfTestIllust（自检立绘 Hook）
```

### 运行时立绘兜底与本地 PNG 替换

部分特殊模式 NPC 干员（如“暴躁铁皮” `char_618_acrbot`）在官方客户端资源清单中缺少精一/精二立绘，直接打开换装界面会抛出 `NullReferenceException` 导致 UI 卡死。

`start-client-pc.ps1` 通过 [client_launcher.py](patches/client_launcher.py) 自动挂载 [illust_fallback.js](patches/illust_fallback.js)（配置见 [illust_fallback.json](patches/illust_fallback.json)）：
- 任意干员立绘在客户端资源清单中缺失时，自动回退到 **阿米娅**（`char_002_amiya`，精一 `_1` / 精二 `_2`），防止卡死。
- 支持直接将 `<illustId>.png` 或 `<charId>.png` 放入 [assets/custom_illusts/](assets/custom_illusts/) 运行时覆盖贴图（无需重打包 AB）。
- 已内置 `1024×1024` 透明底占位图 `assets/custom_illusts/_placeholder.png`，默认已映射给 `illust_char_618_acrbot_2`。

## 肉鸽增强与本地自检

```powershell
# 运行默认冒烟测试（rogue_1 全流程 + rogue_5 界园铜钱/树洞/代理人）
.\scripts\test-roguelike.ps1

# 运行全部 10 个测试脚本（六主题 + 四个网格/机制专项）
.\scripts\test-roguelike.ps1 -All
```

> 说明：本仓库不自动下载 `openbachelors-roguelike` Release 中的可选拓扑数据包 `official-topology-data.zip`。未配置该数据时，`rogue_3` / `rogue_6` 会走内置深层模板/构筑库回退生成，运行 `-All` 时少量针对官方节点数量/类型的断言会提示失败，属预期现象。

## 补丁管理与同步上游

```powershell
# 检查当前补丁状态
python patches/apply_patches.py --check

# 手动重置补丁 / 重新应用补丁
python patches/apply_patches.py --reset
python patches/apply_patches.py

# 一键拉取上游子模块更新并自动重打补丁
.\scripts\update.ps1
```

`patches/apply_patches.py` 包含五项幂等处理：
1. 动态检测并移除 `plugins/roguelike/src/openbachelors/bp/bp_rlv2.py` 前半段意外重复拼接的死代码（如上游已修复则自动跳过），并同步 `r*.py`、`rlv2_data.json` 与 `tests/dev_sim*.py` 至 `server/`。
2. 为 `server/src/openbachelors/util/player_data.py` 中的 `recursive_delete()` 增加缺失键防御判断，修复肉鸽 `/rlv2/recruitChar` 对新增嵌套键调用 `.copy()` 时触发的 `KeyError`。
3. `bp_api.py` / `bp_config.py`：新增 B 服通道配置与版本路由（`/api/remote_config/1/prod/bilibili/...`、`/config/prod/b/...`）。
4. `bp_u8.py`：兼容 B 服登录 `extension` 中的 `uid` / `access_key` 字段解析。
5. `bp_pay.py`：新增 `POST /pay/pollUnconfirmedOrders` 路由避免客户端 404。

## 后续扩展预留

- **MuMu 12 模拟器 / 免 Root 安卓机**：后续可按需添加子模块 `https://github.com/pfyy/OpenBachelorG.git`（用于打包内置 Frida Gadget 的共存版 APK）。
- **多人联机 / 破冰会话服务器**：后续可按需添加子模块 `https://github.com/pfyy/OpenBachelorSS.git`（Go，约 26 KB，对应 `server/conf/config.json` 中的 `multiplayer_addr` / `icebreaker_addr`）。

## 致谢与声明

- [pfyy/OpenBachelorS](https://github.com/pfyy/OpenBachelorS) — 主服务端框架
- [pfyy/OpenBachelorC](https://github.com/pfyy/OpenBachelorC) — 客户端启动器与注入工具
- [DDD27433/openbachelors-roguelike](https://github.com/DDD27433/openbachelors-roguelike) — 集成战略（肉鸽）深度增强补丁（GPL-3.0）

本项目仅用于个人学习与机制研究，禁止商用。各子模块权利归各自原作者所有，游戏内容与数据版权归鹰角网络所有。
