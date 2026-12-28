# ArknightsCS Studio 总蓝图（Ideas 1–6）

> **定位**：面向本地单机研究的创作与观测工作台，复用现有 `:8444` 端口隔离 Web GM 服务（`ak-server`）与可热重载双 DLL 运行时（`ak-native` / `ak_mod.dll`），零外部依赖、零修改游戏本体文件。

## 1. Ideas 1–6 全景能力规划

| 编号 | 能力名称 | 所属阶段 | 核心载体 |
| :--- | :--- | :--- | :--- |
| Idea 1 | 实时战斗统计与战报中心（DPS / 承伤 / 治疗 / 击打数） | **S1** | `ak_mod.dll` 采集 + `:8444` 战报持久化与分析页 |
| Idea 2 | 干员数值魔改实时生效（`Attributes` 运行时覆盖） | **S1** | `/api/admin/mods/active` + `BattleController::OnUnitBorn` |
| Idea 3 | 可视化肉鸽工坊 / 剧本节点包（`.akrogue.json`） | **S2** | Web GM 节点图编辑器 + `bp_rlv2.py` 注入钩子 |
| Idea 4 | 局外科技树与规则开关（无尽 / 种子 / 混沌模式） | **S2** | `tech_tree.json` + `runtime_rules.json` + `bp_rlv2.py` |
| Idea 5 | 自定义肉鸽事件与剧情分支包（`.akstory.json`） | **S3** | 剧情编辑器 + `RoguelikeChoiceSceneData` 探测与挂载 |
| Idea 6 | 自定义干员工坊（`.akchar.json` + 立绘/数值/技能模板） | **S3–S4** | 干员包编辑器 + `illust_fallback` + `CharacterData` 注入 |

---

## 2. 总体架构

```mermaid
flowchart LR
    subgraph UI["Web GM Studio (:8444)"]
        GM_REP["战报中心 / DPS 分析"]
        GM_PACK["肉鸽工坊 (.akrogue.json)"]
        GM_TECH["科技树与规则开关"]
        GM_MOD["干员魔改面板"]
    end

    subgraph SRV["ak-server (:8444 Admin / :8443 Game)"]
        ROUTER["FastAPI Admin Routers (/api/admin/*)"]
        STORE[("ak-server/save/studio/ (.gitignore)")]
        RLV2["bp_rlv2.py 运行时钩子"]
    end

    subgraph NAT["ak-native (ak_mod.dll / IL2CPP)"]
        POLL["gm_store.cpp 非阻塞轮询"]
        ATTR["Attributes 数值覆盖 + OnUnitBorn"]
        METER["Modifier 伤害/治疗/承伤采集"]
        SENTRY["verify-client-symbols.py 离线哨兵"]
    end

    GM_REP <--> ROUTER
    GM_PACK <--> ROUTER
    GM_TECH <--> ROUTER
    GM_MOD <--> ROUTER

    ROUTER <--> STORE
    STORE <--> RLV2
    POLL -- "GET /api/admin/mods/active" --> ROUTER
    METER -- "POST /api/admin/reports" --> ROUTER
    POLL --> ATTR
    ATTR --> METER
    SENTRY -. "校验 global-metadata.dat" .-> NAT
```

---

## 3. 统一运行时存储布局

所有运行时数据统一落盘于被 `.gitignore` 忽略的 `ak-server/save/studio/` 目录，避免污染仓库与官方 `data/` 表：

```text
ak-server/save/studio/
├── battle_reports/
│   ├── index.json                  # 战报索引列表（滚动上限：50 条，超出按最旧淘汰）
│   └── <report_id>.json            # 单场完整战报明细
├── roguelike_packs/
│   └── <pack_id>.akrogue.json      # 肉鸽节点与开局奖励剧本包
├── tech_tree.json                  # 20 节点局外科技树等级状态
├── runtime_rules.json              # 无尽 / 自定义种子 / 混沌开关 / 当前激活包
├── story_packs/                    # [S3 规划] 自定义事件与剧情分支包
│   └── <id>.akstory.json
└── custom_chars/                   # [S3 规划] 自定义干员配置包
    └── <id>.akchar.json
```

---

## 4. JSON 数据契约（Schemas）

### 4.1 战报 Schema（`save/studio/battle_reports/`）

客户端（`ak_mod.dll`）或调试脚本提交原始字段，服务端补齐展示信息与汇总指标后落盘，并维护 `index.json`（滚动上限 **50** 条）。

**上报请求字段（raw payload）：**

| 字段 | 类型 | 说明 |
| :--- | :--- | :--- |
| `stage_id` | `string` | 关卡 ID，如 `main_01-07`、`ro4_n_1` |
| `mode` | `string` | 战斗模式，如 `normal` / `roguelike` / `sandbox` |
| `duration_sec` | `number` | 战斗时长（秒），服务端计算 DPS 时做防除零保护 |
| `victory` | `boolean` | 是否通关胜利 |
| `source` | `string` | 上报来源，如 `ak_mod` / `manual` / `sim` |
| `note` | `string` | 可选备注 |
| `operators` | `array` | 每名出战干员统计项，见下表 |

`operators[]` 原始元素字段：

- `char_id`: `string`
- `phys_dmg`: `number`（物理伤害）
- `arts_dmg`: `number`（法术伤害）
- `true_dmg`: `number`（真实伤害）
- `elem_dmg`: `number`（元素损伤/元素伤害）
- `heal`: `number`（治疗量）
- `dmg_taken`: `number`（承伤量）
- `hits`: `integer`（命中/触发次数）

**服务端补齐字段（server-enriched）：**

- 顶层：`id`, `created_at`, `stage_code`, `stage_name`, `total_damage`, `total_heal`, `total_taken`, `total_dps`
- 每个干员项追加：`name`, `profession`, `total_dmg`, `dps`

**示例（完整落盘 `<report_id>.json`）：**

```json
{
  "id": "rpt_20261228_001",
  "created_at": "2026-12-28T05:00:00Z",
  "stage_id": "main_01-07",
  "stage_code": "1-7",
  "stage_name": "暴君",
  "mode": "normal",
  "duration_sec": 62.5,
  "victory": true,
  "source": "ak_mod",
  "note": "默认魔改测试",
  "total_damage": 185400.0,
  "total_heal": 12400.0,
  "total_taken": 8900.0,
  "total_dps": 2966.4,
  "operators": [
    {
      "char_id": "char_010_chen",
      "name": "陈",
      "profession": "WARRIOR",
      "phys_dmg": 120000.0,
      "arts_dmg": 65400.0,
      "true_dmg": 0.0,
      "elem_dmg": 0.0,
      "heal": 0.0,
      "dmg_taken": 3200.0,
      "hits": 96,
      "total_dmg": 185400.0,
      "dps": 2966.4
    }
  ]
}
```

### 4.2 肉鸽剧本节点包 Schema（`.akrogue.json`）

```json
{
  "schema": "akrogue/v1",
  "id": "pack_boss_rush",
  "name": "Boss 车轮战示例",
  "theme": "rogue_4",
  "desc": "开局满资源直面连续精英与首领节点",
  "builtin": false,
  "start_bonus": {
    "gold": 60,
    "hope": 20,
    "hp": 30,
    "shield": 10,
    "relics": ["rogue_4_relic_legacy_1"]
  },
  "zones": [
    {
      "zone_index": 1,
      "name": "第一层：序章",
      "nodes": [
        {
          "id": "0",
          "x": 0,
          "y": 0,
          "type": 1,
          "stage_id": "ro4_n_1_1",
          "zone_end": false,
          "next": ["100", "101"]
        },
        {
          "id": "100",
          "x": 1,
          "y": 0,
          "type": 4,
          "stage_id": "ro4_b_1",
          "zone_end": true,
          "next": []
        }
      ]
    }
  ]
}
```

**关键映射与 ID 公式（与 `bp_rlv2.py` 实证对齐）：**

- **层键（Zone Index）公式**：`1000 + (zone_index - 1)`（即 1-based `zone_index=1` 对应服务端 `1000`，`zone_index=2` 对应 `1001`，依此类推）。
- **节点 ID 公式**：`f"{y}" if x == 0 else f"{x}0{y}"`（第 0 列 `y=0` 为 `"0"`，第 1 列 `y=1` 为 `"101"`）。
- **`RoguelikeEventType` 整数映射表**：

| Studio 语义名 | 整数值 | `bp_rlv2.py` 常量名 | 说明 |
| :--- | ---: | :--- | :--- |
| `BATTLE` | `1` | `BATTLE_NORMAL` | 普通作战 |
| `ELITE` | `2` | `BATTLE_ELITE` | 紧急作战 |
| `BOSS` | `4` | `BATTLE_BOSS` | 险路恶敌 / 首领 |
| `SHOP` | `8` | `SHOP` | 诡意行商 / 商店 |
| `REST` | `16` | `REST` | 休整 / 营地 |
| `ENCOUNTER` | `32` | `INCIDENT` | 不期而遇 / 事端 |
| `TREASURE` | `64` | `TREASURE` | 失与得 / 宝藏 |
| `WISH` | `512` | `WISH` | 命运所指 / 许愿 |
| `SACRIFICE` | `1024` | `SACRIFICE` | 献祭 |
| `BATTLE_SHOP` | `4096` | `BATTLE_SHOP` | 战斗商店 |
| `PORTAL` | `8192` | `PORTAL` | 传送门 |

> 备注：`bp_rlv2.py` 的 `GLOBAL_EVENT_TYPE_DICT` 另保留 `ENTERTAINMENT=128`、`UNKNOWN=256`、`EXPEDITION=2048`、`MISSION=16384`、`STORY=32768`、`STORY_HIDDEN=65536`；主题扩展节点类型按 `nodeTypeData` 顺序自 `2^17` 起递增（如 `rogue_4`/`rogue_5` 中 `DUEL=262144`）。

### 4.3 局外科技树 Schema（`save/studio/tech_tree.json`）

固定 **20 个节点**，均分在 4 条分支（每分支 5 个节点）：`economy`（经济）、`recruit`（招募）、`combat`（作战）、`explore`（探索）。

```json
{
  "version": 1,
  "points_total": 100,
  "branches": ["economy", "recruit", "combat", "explore"],
  "nodes": [
    {
      "id": "eco_1",
      "branch": "economy",
      "tier": 1,
      "name": "初始资金",
      "desc": "开局额外获得源石锭",
      "level": 0,
      "max_level": 5,
      "cost": 1,
      "prereq": [],
      "effect_key": "start_gold",
      "effect_per_level": 5
    }
  ]
}
```

### 4.4 运行时规则开关 Schema（`save/studio/runtime_rules.json`）

```json
{
  "endless_mode": false,
  "custom_seed": "",
  "chaos_blind_shop": false,
  "chaos_locked_squad": false,
  "chaos_gacha_recruit": false,
  "active_pack_id": null
}
```

| 字段 | 类型 | 说明 |
| :--- | :--- | :--- |
| `endless_mode` | `boolean` | 无尽模式：击败末层 Boss 后循环生成下一层或提高难度 |
| `custom_seed` | `string` | 自定义随机种子（空字符串表示使用默认随机源） |
| `chaos_blind_shop` | `boolean` | 混沌规则：商店商品盲盒化 / 隐藏预览 |
| `chaos_locked_squad` | `boolean` | 混沌规则：锁定开局编队或禁用常规更换 |
| `chaos_gacha_recruit` | `boolean` | 混沌规则：招募改为随机抽取 |
| `active_pack_id` | `string \| null` | 当前已挂载生效的 `.akrogue.json` 包 ID |

### 4.5 剧情事件包 Schema 草案（`.akstory.json`，S3）

```json
{
  "schema": "akstory/v1",
  "id": "story_demo_01",
  "name": "雨夜旧档",
  "theme": "rogue_4",
  "scenes": [
    {
      "scene_id": "scene_start",
      "title": "密封的档案袋",
      "body": "在废墟一角，你拾得一份编号残缺的实验记录。",
      "choices": [
        {
          "choice_id": "c_open",
          "label": "拆阅记录",
          "cond": { "min_gold": 0 },
          "effects": [{ "type": "add_hope", "value": 2 }]
        },
        {
          "choice_id": "c_leave",
          "label": "转身离开",
          "cond": {},
          "effects": [{ "type": "add_gold", "value": 5 }]
        }
      ]
    }
  ]
}
```

### 4.6 自定义干员包 Schema 草案（`.akchar.json`，S3）

```json
{
  "schema": "akchar/v1",
  "id": "custom_amiya_alt",
  "name": "示例实验干员",
  "base_char_id": "char_002_amiya",
  "rarity": 6,
  "profession": "CASTER",
  "sub_profession_id": "corecaster",
  "stats": { "hp_mult": 1.2, "atk_mult": 1.5, "def_mult": 1.0, "cost_delta": -2 },
  "skills": [],
  "talents": [],
  "illust_png": "custom_amiya_alt.png"
}
```

---

## 5. REST API 契约（`:8444` 端口隔离）

### 5.1 S1 & S2 正式接口（共 15 个，前缀 `/api/admin`）

| # | Method | Path | 说明 | 阶段 |
| ---: | :--- | :--- | :--- | :--- |
| 1 | `GET` | `/api/admin/reports?limit=50` | 获取战报索引列表（按时间倒序，默认最多 50 条） | S1 |
| 2 | `POST` | `/api/admin/reports` | 提交新战报（服务端补齐关卡/干员信息与 DPS 汇总并滚动淘汰） | S1 |
| 3 | `GET` | `/api/admin/reports/{report_id}` | 读取单场完整战报明细 | S1 |
| 4 | `DELETE` | `/api/admin/reports/{report_id}` | 删除指定战报并更新索引 | S1 |
| 5 | `POST` | `/api/admin/reports/clear` | 清空全部战报与索引 | S1 |
| 6 | `GET` | `/api/admin/studio/stages?theme=&q=&kind=&limit=60` | 检索肉鸽与普通关卡元数据（供节点图选关器） | S2 |
| 7 | `GET` | `/api/admin/studio/packs` | 列出所有 `.akrogue.json` 剧本包摘要 | S2 |
| 8 | `GET` | `/api/admin/studio/packs/{pack_id}` | 读取指定 `.akrogue.json` 剧本包详情 | S2 |
| 9 | `POST` | `/api/admin/studio/packs` | 新建或更新 `.akrogue.json` 剧本包（含校验） | S2 |
| 10 | `DELETE` | `/api/admin/studio/packs/{pack_id}` | 删除指定自定义剧本包（内置包不可删除） | S2 |
| 11 | `POST` | `/api/admin/studio/packs/{pack_id}/apply` | 将指定剧本包设为激活并写入 `runtime_rules.json` | S2 |
| 12 | `GET` | `/api/admin/studio/tech-tree` | 读取 20 节点局外科技树当前状态 | S2 |
| 13 | `POST` | `/api/admin/studio/tech-tree` | 更新科技树节点等级或批量重置 | S2 |
| 14 | `GET` | `/api/admin/studio/rules` | 读取 `runtime_rules.json` 规则开关 | S2 |
| 15 | `POST` | `/api/admin/studio/rules` | 更新无尽 / 种子 / 混沌开关 / 激活包设置 | S2 |

### 5.2 S3 & S4 正式接口（共 17 个，前缀 `/api/admin`）

| Method | Path | 说明 | 阶段 |
| :--- | :--- | :--- | :--- |
| `GET/POST` | `/api/admin/studio/stories` | 列出 / 新建或更新 `.akstory.json` 事件剧情包 | S3 |
| `GET/DELETE` | `/api/admin/studio/stories/{story_id}` | 读取 / 删除指定自定义剧情包（内置不可删） | S3 |
| `POST` | `/api/admin/studio/stories/{story_id}/activate` | 激活 / 取消激活（`__none__`）剧情包并刷新原生热注入文案 | S3 |
| `POST` | `/api/admin/studio/stories/{story_id}/preview` | 按当前玩家/肉鸽上下文预览 `{{captain}}`/`{{gold}}` 等变量替换 | S3 |
| `GET` | `/api/admin/studio/skills?q=&limit=50` | 检索 `skill_table.json` 供跨干员技能嫁接 | S3 |
| `GET/POST` | `/api/admin/studio/chars` | 列出 / 新建或更新 `.akchar.json` 自定义干员原型 | S3 |
| `GET/DELETE` | `/api/admin/studio/chars/{profile_id}` | 读取 / 删除指定干员原型（内置不可删） | S3 |
| `POST` | `/api/admin/studio/chars/{profile_id}/apply` | 联动同步魔改面板、绑定立绘热重载、写入仓库/肉鸽队 | S3 |
| `GET` | `/api/admin/studio/runtime` | `ak_mod.dll` 统一热注入载荷（`scene_overrides`/`choice_overrides`/`char_names`） | S3/S4 |
| `GET` | `/api/admin/studio/summary` | 工坊总览计数摘要 | S4 |
| `POST` | `/api/admin/studio/bundle/export` | 导出含 SHA256 的 `.akbundle.json` 整合包 | S4 |
| `POST` | `/api/admin/studio/bundle/validate` | 整合包 Schema、SHA256、ID 冲突与缺失引用只读审计 | S4 |
| `POST` | `/api/admin/studio/bundle/import` | 执行整合包导入（`merge` / `overwrite`，支持 `dry_run` 与热重载） | S4 |

---

## 6. 现有 `/api/admin/mods/active` 契约（`ak_mod.dll` 消费）

由 `ak-server/src/openbachelors/admin/mod_router.py` 暴露、`mod_sandbox.py::get_active_mods()` 生成：

```json
{
  "ok": true,
  "revision": 3,
  "count": 1,
  "mods": {
    "char_010_chen": {
      "enabled": true,
      "hp_mult": 1.0,
      "atk_mult": 2.0,
      "def_mult": 1.0,
      "res_add": 0.0,
      "cost_delta": -2,
      "block_add": 0,
      "atk_speed_add": 0.0,
      "respawn_mult": 1.0,
      "sp_cost_mult": 1.0,
      "init_sp_add": 0,
      "note": ""
    }
  },
  "entries": [
    {
      "char_id": "char_010_chen",
      "name": "陈",
      "mod": { "...": "与 mods[char_id] 相同" },
      "base_stats": { "...": "来自 character_table" },
      "effective_stats": { "...": "倍率叠加后的有效面板" }
    }
  ],
  "mod_loader_enabled": false,
  "ab_packs": []
}
```

- **当前消费方式**：`ak-native/src/mod/gm_store.cpp` 异步请求 `GET /api/admin/mods/active`，解析 `active_count` / `count` / `mods` 数组或对象长度以展示激活计数。
- **S1 增强方式**：在 `revision` 变化时缓存 `mods` 字典至本地线程安全快照；当 `BattleController::OnUnitBorn` 触发且单位为我方干员（`Character::get_isPlayerCharacter()` 为真）时，按 `Character::get_characterId()` 查表，通过 `Entity::get_attributes()` 与 `Attributes::OverwriteRawData` / `AddModifierToSingleAttribute` / `MarkAttributeDirty` 完成运行时属性覆盖，并将 `Deck+Card` / `BasicSkill` 联动参数同步生效。

---

## 7. `v2.8.01`（`global-metadata.dat` v29 `ext_92`）IL2CPP 符号矩阵

所有必需符号已纳入 `scripts/verify-client-symbols.py` 离线哨兵进行静态校验（S1 归属 `studio_s1`，复用项归属 `battle_trainer`，S3 归属必需组 `studio_s3`，UI 渲染探测项归属可选组 `studio_s4_preview`）。

### 7.1 S1 核心与复用符号

| 哨兵组 | 类名 | 方法 / 类型 | 参数数 | 角色 | 必需 |
| :--- | :--- | :--- | ---: | :--- | :---: |
| `studio_s1` | `Torappu.Battle.Attributes` | `GetRawValue` | 1 | `helper` | 是 |
| `studio_s1` | `Torappu.Battle.Attributes` | `GetValue` | 1 | `helper` | 是 |
| `studio_s1` | `Torappu.Battle.Attributes` | `OverwriteRawData` | 3 | `helper` | 是 |
| `studio_s1` | `Torappu.Battle.Attributes` | `AddModifierToSingleAttribute` | 2 | `helper` | 是 |
| `studio_s1` | `Torappu.Battle.Attributes` | `MarkAttributeDirty` | 1 | `helper` | 是 |
| `studio_s1` | `Torappu.Battle.Modifier` | `get_source` | 0 | `helper` | 是 |
| `studio_s1` | `Torappu.Battle.Modifier` | `get_originalSource` | 0 | `helper` | 是 |
| `studio_s1` | `Torappu.Battle.Modifier` | `get_target` | 0 | `helper` | 是 |
| `studio_s1` | `Torappu.Battle.Modifier` | `get_finalDelta` | 0 | `helper` | 是 |
| `studio_s1` | `Torappu.Battle.Modifier` | `get_isCancelled` | 0 | `helper` | 是 |
| `studio_s1` | `Torappu.Battle.Modifier` | `get_isHeal` | 0 | `helper` | 是 |
| `studio_s1` | `Torappu.Battle.Modifier` | `get_isElementHeal` | 0 | `helper` | 是 |
| `studio_s1` | `Torappu.Battle.Modifier` | `get_damageType` | 0 | `helper` | 是 |
| `studio_s1` | `Torappu.Battle.Character` | `get_characterId` | 0 | `helper` | 是 |
| `studio_s1` | `Torappu.Battle.Character` | `get_isPlayerCharacter` | 0 | `helper` | 是 |
| `studio_s1` | `Torappu.Battle.Entity` | `get_id` | 0 | `helper` | 是 |
| `studio_s1` | `Torappu.Battle.Entity` | `get_attributes` | 0 | `helper` | 是 |
| `studio_s1` | `Torappu.Battle.BattleController` | `OnUnitBorn` | 1 | `hook` | 是 |
| `studio_s1` | `Torappu.AttributeType` | （类存在性） | — | `class` | 是 |
| `studio_s1` | `Torappu.Battle.DamageType` | （类存在性） | — | `class` | 是 |
| `battle_trainer`（复用） | `Torappu.Battle.Deck+Card` | `get_cost` 等 7 项 | 0 | `hook` | 是 |
| `battle_trainer`（复用） | `Torappu.Battle.BasicSkill` | `get_spEnough`、`get_canCastWithNoSp`、`get_spCostZero`、`ReduceSp`、`IsAutoSkillTriggerable` | 0/1 | `helper+hook` | 是 |

### 7.2 S3 核心与 S4 可选预览符号

| 哨兵组 | 类名 | 方法 / 类型 | 参数数 | 角色 | 必需 |
| :--- | :--- | :--- | ---: | :--- | :---: |
| `studio_s3` | `Torappu.UI.Roguelike.RoguelikeChoiceScene` | `get_sceneId` / `get_dialogTitle` / `get_dialogContent` / `get_choiceCount` / `GetChoice` | 0 / 0 / 0 / 0 / 1 | `hook` | 是 |
| `studio_s3` | `Torappu.UI.Roguelike.RoguelikeDefaultChoiceModel` | `get_choiceData` / `get_choiceTitle` / `get_choiceContent` / `get_choiceHint` | 0 | `hook` | 是 |
| `studio_s3` | `Torappu.RoguelikeChoiceSceneData` | （类存在性） | — | `class` | 是 |
| `studio_s3` | `Torappu.RoguelikeChoiceData` | （类存在性，反射读取 `id` 字段） | — | `class` | 是 |
| `studio_s3` | `Torappu.RoguelikeTopicDetail` | （类存在性） | — | `class` | 是 |
| `studio_s3` | `Torappu.CharacterData` | （类存在性） | — | `class` | 是 |
| `studio_s4_preview` | `Torappu.UI.Roguelike.RoguelikeChoiceView` | `Render` | 2 | `helper` | 否 |
| `studio_s4_preview` | `Torappu.UI.Roguelike.RoguelikeChoiceItemView` | `Setup` | 4 | `helper` | 否 |

---

## 8. 里程碑路线图与验收清单

### S1：战报中心 + 干员实时数值注入（已完成离线/编译/单测验收，待实机局内验证）

- [x] `studio_s1` 20 项必需符号与 `studio_s3_preview` 3 项可选符号加入 `scripts/verify-client-symbols.py`，真实客户端 `v2.8.01` `113/113` 命中（`required_missed=0`）
- [x] `POST/GET/DELETE/clear` 5 个战报接口落地 `save/studio/battle_reports/`，滚动上限 50 条与服务端补齐字段已由 `test_studio_s1_s2.py` 覆盖
- [x] `ak_mod.dll`（`1,341.5 KB`，Zig 0.17.0 0 警告 0 错误）消费 `/api/admin/mods/active` 完整 `mods` 快照，并在 `BattleController::OnUnitBorn(1)` 对我方干员实时注入 `Attributes`
- [x] `ak_mod.dll` 挂载 `Modifier` 伤害/治疗/承伤采集，提供可拖拽 `F6` 实时 DPS 浮窗与战斗结算异步上报战报至 `:8444`
- [x] Web GM Tab 10 新增战报列表、详情面板与堆叠横向 DPS 条形图展示（100% 离线，零外链）

### S2：肉鸽剧本节点包 + 科技树 + 混沌规则（已完成离线/单测验收，待实机游玩验证）

- [x] 10 个 `/api/admin/studio/*` 接口落地（关卡检索、`.akrogue.json` CRUD/apply、20 节点科技树、规则开关），挂载于隔离 `:8444`
- [x] `bp_rlv2.py` 读取 `runtime_rules.json`、`tech_tree.json` 与激活剧本包，按 `1000 + (zone_index - 1)` 与 `f"{y}" if x == 0 else f"{x}0{y}"` 生成自定义层图（未启用时严格 no-op，回归 `rogue_1` 67/67、`rogue_5` 39/39 通过）
- [x] Web GM Tab 10 肉鸽工坊支持纯离线 SVG 拖拽节点地图/路线编辑、连线模式、开局奖励配置与一键注入当前对局
- [x] 局外科技树（4 分支 × 5 节点 = 20 节点）与无尽/种子/混沌开关端到端单测通过（全量 pytest `47/47 passed`）

### S3：自定义事件剧情与干员原型（已完成离线/编译/单测验收，待实机游玩验证）

- [x] `.akstory.json` 与 `.akchar.json` Schema 定稿、校验器与 2+2 套内置启动包落地（`studio_stories.py`、`studio_chars.py`）
- [x] `studio_s3`（13 项必需）与 `studio_s4_preview`（2 项可选）纳入 `scripts/verify-client-symbols.py`，真实客户端 `v2.8.01` `125/125` 命中（`required_missed=0`）
- [x] `ak_mod.dll` 新增 `story_injector.{h,cpp}`（5 个 `RoguelikeChoiceScene` / `RoguelikeDefaultChoiceModel` 纯反射 detour），异步拉取 `/api/admin/studio/runtime` 并将自定义干员名映射至 `F6` DPS 浮窗
- [x] `bp_rlv2.py` 接入 `rlv2_moveTo` / `rlv2_selectChoice` 边界挂钩（未激活时严格 no-op），支持变量模板、分支条件与 8 类效果结算
- [x] Web GM Tab 10 新增「剧情事件工坊」与「自定义干员工坊」，支持实时变量预览与跨干员技能嫁接

### S4：整合包导入导出、冲突审计与离线 CI 护城河（已完成离线/单测验收）

- [x] `.akbundle.json`（`akbundle/v1` + 规范化 SHA256 校验）导出、只读冲突审计与 `merge`/`overwrite`/`dry_run` 导入落地（`studio_bundle.py`）
- [x] Web GM Tab 10 新增顶部摘要条与「整合包 & 审计」子视图（5 子视图切换，100% 离线零 `https?://` / 零 `xmlns`）
- [x] 新增无版权表离线契约单测 `test_studio_offline_contracts.py` 并接入 `.github/workflows/ci.yml`（同步校验零 `xmlns`）
