# 架构与扩展指南

## 文件结构

```
src/openbachelors/bp/
├── bp_rlv2.py              # 肉鸽全部服务端逻辑（单文件设计，跟随上游风格）
│   ├── Rlv2BasicManager    # 基础流程：开局/招募/战斗/商店/银行/结算
│   ├── Rlv2GridTemplateMixin # 网格拓扑通用实现（官方优先→深层模板→镜像）
│   └── Rlv2Theme1~6BasicManager # 各主题专属系统
├── r1~r6_official_topology.py  # 官方拓扑数据（Release 附件提供数据）
├── r6_constructions.py     # 黑流官方构造库（lubiao.wiki 社区统计，4070 样本）
├── r_deep_templates.py     # 深层手工拓扑（隐藏结局区）
└── r_outer_meta.py         # 跨局元数据模板（天赋树/银行）
```

## 生成优先级（区域拓扑）

官方抓包数据 → 深层手工模板 → y 轴镜像变体

## 新增主题系统的方法

1. 在对应 Theme 类加方法；跨主题通用逻辑放 base 或 Mixin
2. 选项文案解析（<@roN.get/lose>标签）已通用，专属选项在 selectChoice 前置分支
3. 系统待办（DICE/SACRIFICE/EXPEDITION/ALCHEMY_REWARD/PREDICT...）按官服 wire 结构推送
4. 详见 ROGUELIKE_NOTES.md 的 wire 格式记录
