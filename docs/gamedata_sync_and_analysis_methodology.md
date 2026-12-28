# 《明日方舟》数据表同步、差异分析与官服追平方法论

本文档沉淀 **ArknightsCS** 长期自主维护的数据同步与分析体系，帮助你在官服每周热更或大版本更新时快速、可验证、可回溯地追平数据表与客户端兼容层。

---

## 1. 版本与数据分层模型

《明日方舟》每次更新都会涉及以下四个独立层次，切勿混为一谈：

| 层次 | 关键标识 | 本地对应位置 | 变化频率 | 影响范围 |
| :--- | :--- | :--- | :--- | :--- |
| **客户端本体 (`clientVersion`)** | 如 `2.8.01` | `Arknights.exe`、`GameAssembly.dll`、`global-metadata.dat`、`Qt5Network.dll`、`libcurl.dll` | 约 1~3 个月 | 原生 DLL Hook 签名、IL2CPP 方法名、PC 补丁 |
| **资源热更 (`resVersion`)** | 如 `26-12-23-16-38-06-15908684` | `ak-server/res/excel/*.json`、`ak-server/conf/version*.json` | 每周 / 活动期 | 新干员、新皮肤、肉鸽藏品/事件、关卡、模组 |
| **路由版本 (`funcVer`)** | 如 `V070` | `ak-server/conf/version.json` (`funcVer`) | 随大版本 / 维护偶发 | 客户端访问的网络配置表键值 |
| **渠道差异 (`official` vs `b`)** | 官服 `1` / B 服 `2` | `/config/prod/official/*` 与 `/config/prod/b/*` | 通常同步发布 | Windows `resVersion` 有时与 Android 略有时间戳差异 |

> **关键原则**：95% 的日常更新只是 **资源热更 (`resVersion`)**，无需重新编译 `ak-native` 双 DLL，只需刷新 `res/excel/` 与 `conf/version*.json` 并跑差异审计即可。

---

## 2. 四级数据源获取矩阵与降级链路

按**稳定性 × 时效性 × 合规性**，ArknightsCS 采用四级数据源链路：

### L1：鹰角官方只读版本探针（秒级，权威真相）
用于判断当前本地是否落后以及最新 `clientVersion` / `resVersion` / `funcVer`：
- Android 官服：`https://ak-conf.hypergryph.com/config/prod/official/Android/version`
- Windows 官服：`https://ak-conf.hypergryph.com/config/prod/official/Windows/version`
- Windows B 服：`https://ak-conf.hypergryph.com/config/prod/b/Windows/version`
- 网络配置路由：`https://ak-conf.hypergryph.com/config/prod/official/network_config`

> 只做只读 `GET`，不携带任何账号凭据。

### L2：社区公开数据表镜像（首选自动同步，必须为字符串枚举）
`scripts/sync-gamedata.py --from-github` 通过 `git sparse-checkout` 按顺序尝试：
1. **主源**：`pfyy/OpenBachelorS`（`res/excel/`，与 `ak-server` schema 100% 一致）
2. **备源**：`Kengxxiao/ArknightsGameData`（`zh_CN/gamedata/excel/`，带 `[CN UPDATE]` 版本 tag）

> ⚠️ **避坑提醒（实测踩坑）**：`yuanyan3060/ArknightsGameResource` 将 C# 枚举序列化为**整数**（如 `"rarity": 5`、`"type": 1`、`"modeId": 0`），直接导入会导致 `ak-server` `/rlv2/createGame` 返回 `404` 及特殊干员分组全空。`sync-gamedata.py --check` 已内置字符串枚举校验守卫，严禁直接覆盖使用整型枚举表。

离线数据表快照随仓存放在 `ak-server/res/excel/`（开箱即用）；后续追平官服热更时仍通过 `scripts/sync-gamedata.py` 原地更新并用 `--analyze` 生成差异报告。

### L3：上游私服参考（协议/赛季变更对照）
当 L1 显示 `clientVersion` 或 `funcVer` 变更、或肉鸽/危机合约新赛季结构变化时，比对：
- `pfyy/OpenBachelorS` 的最新提交（`conf/version*.json` 与协议 `bp/*.py` 差异）
- 仅挑选协议或赛季配置参考，不直接覆盖自维护 `ak-server/` 的 GM/B 服/肉鸽增强代码。

### L4：本机客户端离线提取（终极兜底）
当社区镜像尚未跟进或需要确认客户端实际方法签名时：
1. **IL2CPP 元数据**：直接读取本机游戏目录的 `Arknights_Data/il2cpp_data/Metadata/global-metadata.dat`（v29），校验 `UnityWebRequest`、`CertificateHandler`、`BattleController`、`Deck.Card`、`Entity`、`BasicSkill` 等类名和方法参数个数是否变更。
2. **游戏内 DB 导出**：借助 `client/src/launcher/openbachelorc/dump.py` 中的 `remote_local_filename_mapping` 映射表，将运行期导出的 `CharacterDB.json`、`roguelike_topic_db` 等转换回标准 `*_table.json` 文件名，再用 `python scripts/sync-gamedata.py --from-dir <目录>` 导入。

---

## 3. 变更差异分析与 6 大高风险审计面

每次同步数据后，`python scripts/sync-gamedata.py --analyze` 会将新旧快照对比报告写入 `ak-server/tmp/gamedata_diff_report.md`（不污染 Git）。重点人工核查以下 **6 个高风险面**：

1. **新增 `isNotObtainable: true` 特殊干员**
   - 检查是否引入新的模式限定精英/NPC 干员，确认 `potentialRanks` 长度、`phases` 上限及是否需要补齐 `assets/custom_illusts/illust_fallback.json` 缺立绘回退条目。
   - 如清单变化，同步更新 `docs/special_operators_audit.md`。
2. **集成战略（肉鸽）新主题 / 新藏品 / 新事件**
   - 检查 `roguelike_topic_table.json` 新增 `rogue_*` 主题及藏品数量变化，确认 Web GM 藏品百科与预设套装（国王套/攻速/印钞等）是否正常解析，必要时检查 `ak-server/src/openbachelors/bp/bp_rlv2.py`。
3. **阿米娅升变 / 异格多形态 (`char_patch_table.json`)**
   - 检查是否新增形态 `tmplIds`（如 `char_1037_amiya3` 之后的新升变），确认 `player_data.py` 与 `save_importer.py` 的 `tmpl` 构造逻辑无需新增特例。
4. **赛季切换 (`crisis_v2_season` / `tower_season`)**
   - 检查 `crisis_v2_table.json` 与 `climb_tower_table.json` 是否上线新赛季，在 `ak-server/conf/version.json` 或 Web GM 总览页按需切换。
5. **新增缺立绘 / 异常皮肤**
   - 对新干员抽查 `skin_table.json` 的 `buildinEvolveMap` 是否包含 `"2"` 精二立绘；缺失时添加到 `assets/custom_illusts/illust_fallback.json` 的 `overrides`，避免换装界面卡死。
6. **客户端大版本符号回归（仅 `clientVersion` 变化时）**
   - 检查 `Qt5Network.dll` / `Qt5Core.dll` 导出符号（`createRequest`、`setUrl`、`toString`、`fromUtf8`、`setPeerVerifyMode`）与 `libcurl.dll`（`curl_easy_setopt`）是否变化；
   - 检查 `global-metadata.dat` 中 `ak_mod.dll` 使用的 IL2CPP 类和方法名（`net_redirect.cpp` / `illust_fallback.cpp` / `battle_trainer.cpp`）。

---

## 4. 官服更新快速追平 SOP

### A. 日常热更追平流程（约 3 分钟）

```powershell
# 1. 只读检查当前本地 vs 官服/B服/GitHub 镜像是否落后
ak-server\.venv\Scripts\python.exe scripts\sync-gamedata.py --check --check-live

# 2. 一键拉取最新数据表 + 刷新官方版本号 + 自动生成差异分析报告
ak-server\.venv\Scripts\python.exe scripts\sync-gamedata.py --from-github --update-version --analyze

# 3. 查看生成的变更报告（重点看 6 大高风险面）
Get-Content ak-server\tmp\gamedata_diff_report.md

# 4. 跑全量自动化验收（数据表完整性 + 双 DLL PE + Admin/SL/导入器/diff 单测 + 肉鸽回归）
.\scripts\test-all.ps1
```

### B. 客户端大版本更新流程（约 10 分钟）

1. 先关闭游戏并执行 `restore-pc.bat` 还原原版 `hgdownloadsdk.dll`；
2. 使用官方/B 服启动器将游戏客户端更新至最新 `clientVersion`；
3. 按上面 **A 流程**同步数据表并生成差异报告；
4. 用 Python 解析新客户端 `Arknights_Data/il2cpp_data/Metadata/global-metadata.dat` 与 `Qt5Network.dll` 导出符号，核对 `net_redirect.cpp`、`illust_fallback.cpp`、`battle_trainer.cpp`、`qt_net_hook.cpp` 用到的类名与签名；
5. 如有符号调整则修改源码并运行 `.\scripts\build-native.ps1 -Clean` 与 `.\scripts\test-all.ps1`；
6. 重新执行 `.\scripts\setup-pc.ps1`（可选 `-Mode Both` 或纯原生零 Frida 的 `-Mode Native`）注入最新补丁并进游戏实测。

---

## 5. 玩家存档获取与导入指南（支持 B 服 / 官服）

ArknightsCS 的智能存档导入器（`ak-server/src/openbachelors/admin/save_importer.py`）支持自动识别 **5 种格式**，并在导入前**自动创建可回滚备份**（`save/import_backups/<player_id>/`）：

| 格式 | 识别标识 | 适用场景 | 推荐模式 |
| :--- | :--- | :--- | :--- |
| **`official_syncdata`** | `/account/syncData` 完整响应或含 `troop.chars` 的 `user` 对象 | 已导出官服/B服完整账号快照 | `strict`（忠实还原） |
| **`skland_player_info`** | 森空岛 `player/info` JSON（支持 `channelMasterId=2` B服 / `1` 官服） | **最推荐的 B 服真实进度导入方式**（只读获取自己账号） | `strict` 或 `merge` |
| **`maa_box_export`** | MAA 干员识别 / box 导出 JSON（支持 `charId` 或中文干员名） | 只想同步已拥有干员与精英/专精练度 | `merge`（保留私服全图鉴并同步练度） |
| **`openbachelors_player_export_v1`** | Web GM 导出的私服存档 JSON | 私服跨设备迁移 / 存档备份恢复 | `strict` |
| **`raw_delta`** | 原始 `{modified, deleted}` JSON | 底层 `delta.json` 手动恢复 | `strict` |

### 导入方式

1. **Web GM 图形界面（推荐）**：打开 `http://127.0.0.1:8444` → 切换到 **战斗修改器 & 存档** Tab → 在 **智能存档导入 / 导出** 卡片中选择 JSON 文件或粘贴文本 → 选择目标玩家（如 `bili_7029781`）与模式（`strict` / `merge`）→ 先点 **解析预览** 核对渠道/干员数/告警 → 再点 **确认导入**；随时可在备份下拉框一键回滚。
2. **命令行工具（无需启动服务端）**：

```powershell
# 预览解析结果（不写入存档）
ak-server\.venv\Scripts\python.exe scripts\import-save.py --file my_bili_save.json --player bili_7029781 --mode strict --preview

# 正式导入（自动先备份原存档）
ak-server\.venv\Scripts\python.exe scripts\import-save.py --file my_bili_save.json --player bili_7029781 --mode strict

# 查看或回滚自动备份
ak-server\.venv\Scripts\python.exe scripts\import-save.py --player bili_7029781 --list-backups
ak-server\.venv\Scripts\python.exe scripts\import-save.py --player bili_7029781 --restore-backup bak_xxxxxxxxx
```

> **安全提示**：森空岛与官服接口数据可能包含你的昵称/UID 等个人信息，请勿将真实存档 JSON 提交到公共仓库。导入功能仅用于本地单机私服模拟体验，干员等级/潜能/精英化/技能专精/模组等级会在导入时自动按本地 `res/excel/` 合法范围钳制防崩溃。
