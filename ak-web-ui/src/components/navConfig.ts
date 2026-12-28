import {
  Activity,
  Award,
  BookOpen,
  Box,
  Compass,
  Cpu,
  Database,
  Flame,
  Gamepad2,
  History,
  Image as ImageIcon,
  LayoutDashboard,
  Map as MapIcon,
  Package,
  Sliders,
  Sparkles,
  UserCog,
  Users,
  type LucideIcon,
} from "lucide-react";
import type { NavGroupId, ViewId } from "../types/api";

export interface NavItemConfig {
  id: ViewId;
  code: string;
  label: string;
  shortLabel: string;
  enLabel: string;
  group: NavGroupId;
  icon: LucideIcon;
  description: string;
  keywords: string[];
  workbench?: boolean;
}

export interface NavGroupConfig {
  id: NavGroupId;
  code: string;
  label: string;
  enLabel: string;
}

export const NAV_GROUPS: NavGroupConfig[] = [
  { id: "overview", code: "00", label: "概览", enLabel: "OVERVIEW" },
  { id: "roguelike", code: "01", label: "集成战略", enLabel: "INTEGRATED STRATEGIES" },
  { id: "gameplay", code: "02", label: "局内与养成", enLabel: "COMBAT & ROSTER" },
  { id: "studio", code: "03", label: "创作工坊 STUDIO", enLabel: "STUDIO WORKBENCH" },
];

export const NAV_ITEMS: NavItemConfig[] = [
  {
    id: "overview",
    code: "01",
    label: "指挥总览",
    shortLabel: "总览",
    enLabel: "COMMAND OVERVIEW",
    group: "overview",
    icon: LayoutDashboard,
    description: "对局实时状态、一键快捷 GM 操作与全局服务端热配置",
    keywords: ["overview", "总览", "快捷", "config", "配置", "赛季", "auto_sl"],
  },
  {
    id: "rlv2-build",
    code: "02",
    label: "肉鸽构筑",
    shortLabel: "肉鸽构筑",
    enLabel: "RLV2 BUILDER",
    group: "roguelike",
    icon: Flame,
    description: "源石锭、希望、生命护盾、难度 0-18、主题专属模块与隐藏结局锁定",
    keywords: ["rlv2", "肉鸽", "构筑", "希望", "源石锭", "结局", "招募券"],
  },
  {
    id: "relics",
    code: "03",
    label: "藏品百科 & 套装",
    shortLabel: "藏品套装",
    enLabel: "RELICS & PRESETS",
    group: "roguelike",
    icon: Sparkles,
    description: "5 套内置构筑、自定义套装管理、全主题藏品检索与层数调整",
    keywords: ["relics", "藏品", "套装", "国王套", "攻速", "预设"],
  },
  {
    id: "snapshots",
    code: "04",
    label: "SL 存档快照",
    shortLabel: "SL 快照",
    enLabel: "SL SNAPSHOTS",
    group: "roguelike",
    icon: History,
    description: "分支 SL 时间线树、手动与自动集成战略节点快照，一键回档与分支回溯",
    keywords: ["sl", "snapshot", "快照", "回档", "存档", "分支SL时间线", "分支", "时间线", "回溯"],
  },
  {
    id: "special-ops",
    code: "05",
    label: "30 名特殊干员",
    shortLabel: "特殊干员",
    enLabel: "SPECIAL OPERATORS",
    group: "roguelike",
    icon: Award,
    description: "Touch、Sharp、暴躁铁皮等 30 名肉鸽/NPC 限定干员档案与一键空降",
    keywords: ["special", "特殊干员", "touch", "sharp", "铁皮", "精英干员"],
  },
  {
    id: "trainer",
    code: "06",
    label: "战斗修改器",
    shortLabel: "战斗修改器",
    enLabel: "BATTLE TRAINER",
    group: "gameplay",
    icon: Sliders,
    description: "ak_mod.dll 实时内存修改：4 组预设、19 项战术开关、伤害与倍速倍率",
    keywords: ["trainer", "修改器", "无敌", "秒杀", "倍速", "ak_mod", "无双"],
  },
  {
    id: "mod-sandbox",
    code: "07",
    label: "干员魔改 & 录像",
    shortLabel: "魔改录像",
    enLabel: "MOD SANDBOX",
    group: "gameplay",
    icon: Cpu,
    description: "干员属性数值魔改、AB 资源加载器、代理录像管理与局域网拓扑",
    keywords: ["mod", "魔改", "录像", "replay", "lan", "拓扑"],
  },
  {
    id: "box-save",
    code: "08",
    label: "干员仓库 & 存档导入",
    shortLabel: "仓库存档",
    enLabel: "ROSTER & SAVE I/O",
    group: "gameplay",
    icon: Users,
    description: "主仓库干员精二满级专三模组编辑、多格式存档导入导出与自动备份恢复",
    keywords: ["box", "仓库", "干员", "存档", "导入", "导出", "backup"],
  },
  {
    id: "gacha-sandbox",
    code: "09",
    label: "抽卡 & 生息演算",
    shortLabel: "抽卡生息",
    enLabel: "GACHA & SANDBOX",
    group: "gameplay",
    icon: Gamepad2,
    description: "全 470 卡池离线抽卡模拟与生息演算 V2/V3 资源修改和快照",
    keywords: ["gacha", "抽卡", "卡池", "生息演算", "sandbox"],
  },
  {
    id: "slots-illusts",
    code: "10",
    label: "存档槽位 & 立绘工坊",
    shortLabel: "槽位立绘",
    enLabel: "SLOTS & ILLUSTS",
    group: "gameplay",
    icon: ImageIcon,
    description: "多存档槽位切换、自定义立绘 PNG 上传、实时立绘校准（缩放/偏移）、绑定及热重载",
    keywords: ["slot", "槽位", "立绘", "立绘校准", "校准", "illust", "皮肤", "png", "偏移", "缩放"],
  },
  {
    id: "studio-level",
    code: "11",
    label: "关卡制作器 S5",
    shortLabel: "关卡 S5",
    enLabel: "S5 LEVEL WORKBENCH",
    group: "studio",
    icon: Compass,
    description: "可视化地形网格、红蓝门路径编辑、2D 波次推演、实机载体绑定与模拟器桥接",
    keywords: ["level", "关卡", "s5", "地形", "波次", "模拟器", "patriot"],
    workbench: true,
  },
  {
    id: "studio-map",
    code: "12",
    label: "肉鸽导演 & 地图 S2",
    shortLabel: "肉鸽导演 S2",
    enLabel: "S2 DIRECTOR & MAP",
    group: "studio",
    icon: MapIcon,
    description: "局内实时导演、热插线、终局 Boss 捷径、5 套官方单层预设、种子档案战报卡与 20 节点科技树",
    keywords: [
      "map",
      "地图",
      "s2",
      "科技树",
      "无尽",
      "种子",
      "混沌",
      "roguelike",
      "局内导演",
      "热插线",
      "终局Boss捷径",
      "boss捷径",
      "种子档案",
      "战报卡",
      "官方预设",
    ],
    workbench: true,
  },
  {
    id: "studio-story",
    code: "13",
    label: "剧情事件工坊 S3",
    shortLabel: "剧情 S3",
    enLabel: "S3 STORY WORKSHOP",
    group: "studio",
    icon: BookOpen,
    description: "原创剧本与分歧剧情节点、动态模板变量与实时终端交互预览 (.akstory.json)",
    keywords: ["story", "剧情", "s3", "事件", "adv", "分支", "原创剧本", "剧本"],
    workbench: true,
  },
  {
    id: "studio-char",
    code: "14",
    label: "自定义干员工坊 S3",
    shortLabel: "干员 S3",
    enLabel: "S3 CUSTOM OPERATOR",
    group: "studio",
    icon: UserCog,
    description: "原创干员原型设计、三技能跨干员嫁接、数值调节、立绘绑定与一键空降",
    keywords: ["char", "干员", "s3", "嫁接", "技能", "原型"],
  },
  {
    id: "studio-bundle",
    code: "15",
    label: "整合包 & 审计 S4",
    shortLabel: "整合包 S4",
    enLabel: "S4 BUNDLE & AUDIT",
    group: "studio",
    icon: Package,
    description: "原创剧本一键打包导出与 SHA256 校验、冲突审计、乾运行/合并/覆盖导入",
    keywords: ["bundle", "整合包", "s4", "审计", "sha256", "导入", "原创剧本", "剧本", "模组包"],
  },
  {
    id: "studio-reports",
    code: "16",
    label: "DPS 战报墙 S1",
    shortLabel: "战报 S1",
    enLabel: "S1 COMBAT REPORTS",
    group: "studio",
    icon: Activity,
    description: "局内物理/法术/真伤/元素伤害、治疗与承伤统计战报分析墙及战报卡汇总",
    keywords: ["report", "战报", "战报卡", "通关战报卡", "dps", "s1", "伤害", "统计"],
  },
];

export const NAV_ITEM_MAP: Record<ViewId, NavItemConfig> = NAV_ITEMS.reduce(
  (acc, item) => {
    acc[item.id] = item;
    return acc;
  },
  {} as Record<ViewId, NavItemConfig>,
);

export const NAV_GROUP_MAP: Record<NavGroupId, NavGroupConfig> = NAV_GROUPS.reduce(
  (acc, g) => {
    acc[g.id] = g;
    return acc;
  },
  {} as Record<NavGroupId, NavGroupConfig>,
);

// Keep unused icon imports cleanly referenced if needed
export const EXTRA_ICONS = { Box, Database };
