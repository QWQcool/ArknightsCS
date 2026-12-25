# 集成战略数据考古与实现笔记

> 本文档记录全部 wire 格式逆向、机制规则与踩坑记录，是本项目最有价值的部分。
> 数据来源：官服抓包、社区镜像数据表、PRTS/BWIKI、路标档案馆。

# 肉鸽（rlv2）实现状态与数据考古笔记

数据来源：客户端 2.7.92 global-metadata.dat、dump_v2060.cs（Doctor-yoi/ArknightsDump）、
本地数据表 res/excel/roguelike_topic_table.json、PRTS 维基（沉沦者的黑流树海/岁的界园志异）。

## 已实现（有自动化验证，dev_sim.py）

- 开局初始化：生命/希望(人口)/金币/护盾/编队容量从 init 表读取
- 开局招募：按招募组生成对应职业券（组→职业映射来自组描述文本）
- 战斗奖励：经验+金锭（普通10/1 精英20/2 Boss30/3），playerLevelTable 升级（populationUp 加希望上限）
- 商店：定价（券2/收藏品按稀有度2-6/道具2）、扣钱、防重复、refreshShop（官方 4锭起步每次+4、最多4次）
- 银行：bankPut/bankWithdraw（上限 bankMaxGold=999，status.bankPut 记账）
- 月度小队/挑战模式：按 init 表有配置才放行
- 骰子随机 1-6、战斗种子随机
- giveUpGame 重复调用、连续招募等崩溃修复

## 节点类型整数（真值，已实现进 get_node_type_int）

客户端全局枚举 RoguelikeEventType（dump_v2060.cs 实证）：
BATTLE_NORMAL=1, BATTLE_ELITE=2, BATTLE_BOSS=4, SHOP=8, REST=16, INCIDENT=32,
TREASURE=64, ENTERTAINMENT=128, UNKNOWN=256, WISH=512, SACRIFICE=1024,
EXPEDITION=2048, BATTLE_SHOP=4096, PORTAL=8192, MISSION=16384, STORY=32768,
STORY_HIDDEN=65536。

主题新增类型（不在全局枚举）按 nodeTypeData 键序从 2^17 顺位扩展：
- rogue_4/5: ALCHEMY=2^17, DUEL=2^18=262144（与原实现实测值吻合）
- rogue_6: DUEL=2^17=131072, SCRAP_SHOP=2^18, DOOR, FINAL, EVACUATE, EMPLOY,
  LIGHT, BATTLE_SAVAGE, EMPTY 依次顺位
- 注意：原实现的 rogue_6 DUEL=262144 是错的（那是 SCRAP_SHOP）

## 未实现（按依赖排序）

1. **真实地图布局**：数据表里没有每层的节点图。需要：抓包官服 rlv2 响应，
   或解析客户端热更数据。PRTS 有各层布局截图可人工核对。
   当前 create_simple_map 是线性占位：战斗链 + 每区 2 商店 + 对抗节点。
2. **行动力**（rogue_5/6）：官方规则——每层初始 5/6/7/8/8，每格耗 1，
   耗尽触发追猎战，险路尽头把剩余行动力转希望，险路小径携带进下层。
   依赖真实网格地图（假地图每次事件重置回第一层，套官方值会卡死）。
3. **事件选项效果**：choices(LEAVE/TRADE/NEXT/NEXT_PROB/TRADE_PROB) +
   choiceScenes 结构在表内，SCENE pending 格式已知
   （{"type":"SCENE","content":{"scene":{"id","choices","choiceAdditional"}}}），
   但 TRADE 的具体数额（几锭换几生命）是官服运行时合成，无数据源。
4. **其余未实现端点**（客户端共 ~57 个 rlv2 端点，已实现 19 个）：
   activeRecruitTicket, alchemy, alchemyReward, chooseBattleReward,
   chooseInitialExploreTool, confirmPredict, confirmTraderReturn,
   confirmZoneReward, copper/*(rogue_6 铜币), diceChoice, expeditionChoice,
   finishGame, game/confirmExpeditonReturn, gameSettle, getTicketAssistList,
   gridZone/emptyStep, gridZone/readStepZero, loseFragment,
   normal/refreshMission, normal/unlockBuff, readEndingChange,
   recruitAssistChar, rerollNode, sacrificeChoice, scrap/*, setSeed,
   setTroopCarry, shopBattleStart, specialZone/leave, stashRecruitTicket,
   upgradeNode, useInspiration, useStashedTicket, useTotem
   —— 多数依赖真实地图/主题专属机制。

## 测试

`python dev_sim.py [rogue_1..6]`：模拟客户端全流程（登录→开局→招募→战斗xN→
商店→银行→放弃），当前六主题 80~86 项断言全绿。

## 官服抓包实证（2026-10-04，rogue_6 黑流树海，capture/ 目录）

### 已按抓包实现
- activeRecruitTicket：招募券先激活（state 0→1 填充候选）再 recruitChar；
  券 from="initial"，激活后招募人口 cost +2/张（商店券 +1）
- chooseBattleReward：战斗奖励为多选一选项组
  （rewards: [{index, items:[{sub,id,count}], done}]，请求 {"index":N,"sub":0}）
- 官方经验余数模型：战斗 earn 12 经验，升级消耗累计值（L2@10），
  property.exp 为余数（官服：12-10=2），population.max +populationUp
- 商店 pending 类型 rogue_2+ 为 "BATTLE_SHOP"（rogue_1 为 "SHOP"）；
  官方定价：收藏品 8 锭、券 4 锭；请求格式 {"buy":[...],"recycle":[...],"leave":0}
- 商店刷新 4 锭起步每次+4、单节点上限 4 次（PRTS，待官服样本二次确认）

### 官方 zone_1 地图结构（rogue_6，12 节点）
- 入口节点 type=2^28；出口节点 type=2^23（LIGHT/羽瞰点）；迷雾节点 type=256
  （UNKNOWN）+ visibility 0/1/2；明面战斗 type=1 直接带 stage
- gridZone 初始 stepRemain=5（第一层，与 PRTS 一致），node state: 0 未达/2 已清
- 玩家 trace 记录路径历史；module.weather 天气系统（初始空）
- 网格移动请求 {"route":["201","301"]}（节点 id 路径），每格耗 1 行动力

### SCENE pending（事件/出口通用）
{"type":"SCENE","content":{"scene":{"id","choices":{choice_id:state},
"choiceAdditional":{choice_id:{rewards:[],costs:[]}}}}}
- 官服出口场景 choiceAdditional 为空数组（效果是状态转移，非物品）
- selectChoice 请求 {"choice": "choice_id"}，响应顶层带 "items": []

### 下一步
1. 用抓包的 zone_1 拓扑做模板重写地图生成（12 节点分支图+迷雾）
2. SCENE 流系统（事件/休整/出口），选择效果按场景类型接入
3. 行动力消耗（route 每格 -1，5 点起步）+ 险路尽头转希望
4. LZHAM bundle 解析（rogue_6 dungeon_grid_zone_layout 完整布局）

## 网格地图实现（rogue_6，2026-10-04 深夜）

- Theme6 finishEvent：先 DeltaJsonDeleteOp 删除旧 map 再写入 4 层官方拓扑
  （OverlayJson 对 dict 赋值是键级合并，不先删会残留线性图旧键）
- 每层 12 节点：入口 2^28 / 迷雾 256(三档 visibility) / 明面战斗 1 / 商店 301 /
  事件 100 / 出口 LIGHT 2^23（zone_end）——与官服 zone_1 完全一致
- 行动力：GRID_ZONE_STEPS=5/层，route 每格 -1，新层重置（耗尽暂不触发追猎）
- 场景流：moveTo 到迷雾节点按模板 content 弹 SCENE(事件/出口)或 BATTLE_SHOP；
  selectChoice 处理场景选项后回 WAIT_MOVE
- 战斗后 mark_grid_node_cleared（gridZone node state=2，官服语义）
- 测试：dev_sim_grid.py 45/45；其余主题回归不受影响

## 萨卡兹（rogue_4）与界园（rogue_5）官方网格地图（2026-10-04）

### rogue_4 萨卡兹的无终奇语（官服抓包 capture_r4/）
- zone_1 双入口 8 节点（作战/紧急/事端 → BATTLE_SHOP=4096 层出口）
- zone_2 剧情入口 STORY=2^15，10 节点（远征 2048/献祭 1024/炼金出口 ALCHEMY=131072）
- 萨卡兹三模块（module）：fragment（碎片权重）、disaster（灾难）、nodeUpgrade（节点强化）
- 层出口即商店（SHOP_EXIT：先弹商店、leave 后推进层，zone_end 标记）
- 官方初始属性：金锭 12、护盾 2、容量 7

### rogue_5 岁的界园志异（官服抓包 capture_r5/）
- zone_1 双入口 8 节点（战斗 → 事端分流 → 月度任务 4096×3 → FINAL 2^20）
- zone_2 双入口特殊区 SPECIAL_ZONE=2^19；zone_3 三入口 16 节点 Boss 收尾；zone_4 收束
- 界园三模块：copper（铜钱袋抽签）/ wrath（天怒）/ sky（天空层）
- 铜钱交互接口（已抓格式待接）：copper/confirmDraw {}, copper/change {"index":"c_5"}
- 官方初始属性：金锭 12、护盾 2

### 关键实现模式（所有网格主题通用）
- finishEvent 替换地图：先 current.map = DeltaJsonDeleteOp 再赋值（键级合并坑）
- 网格节点到达效果 = 模板 content + 按类型默认（32/512/1024→SCENE, 4096→SHOP）
- 光标推进：leave_node 里 zone_end 节点触发下一层
- 测试：dev_sim_grid4/5/6.py；rogue_4 38/38、rogue_5 27/27、rogue_6 45/45
- rogue_1~3 仍为线性图（需各自官服抓包）

## rogue_1/2/3 官方拓扑接入（2026-10-04 完整版）

用户官服采集 capture_all/（120 文件，三期各一局完整流程）：
- rogue_1: 7节点 商店出口(SHOP=8, zone_end)——老命名场景无 ro1_ 前缀（scene_rest_enter），Mixin 已做回退
- rogue_2: 7节点 BATTLE_SHOP(4096) 出口，线性双事端
- rogue_3: 9节点 双入口 + 迷雾区(256, visibility 1/2) + 双迷雾出口(zone_end)
- 官方初始属性实证：rogue_1 hp.max=0（表值原样下发，移除了 max 钳制）
- 实现：Rlv2GridTemplateMixin 统一网格逻辑，三主题只声明 ZONE_TEMPLATES
- 新增 gameSettle 局结算（brief: theme/mode/band/起止时间/最终属性）

## 最终测试矩阵（222 项断言全绿）
rogue_1: 31/31 | rogue_2: 31/31 | rogue_3: 28/28
rogue_4: 42/42 | rogue_5: 35/35 | rogue_6: 55/55

六期主题全部为官方拓扑网格地图。

## 效果系统（2026-10-04 深夜第三批）

### 事件选项效果结算
- parse_choice_effects：解析选项文案 <@roN.get/lose>N</>标签 + 无标签关键词（获得招募券/收藏品）
- 资源映射：源石锭/票券→gold、目标生命值→hp、护盾→shield、希望→population.max、收藏品→随机收藏品、招募券→随机券
- 覆盖率：六主题 1130 个选项可实际结算（rogue_5 最多 492 个）
- hook：base selectChoice 的 SCENE 分支

### 收藏品效果系统
- immediate_reward：获得收藏品时立即结算（chooseBattleReward/shopAction/chooseInitialRelic/grant_random_relic 全部挂钩）
- global_buff_normal：开战时所有已持有收藏品的战斗增益并入 unKeepBuff
- battle_extra_reward：战斗结算时追加入账
- grant_random_relic/grant_random_ticket：随机发放（事件用）

### 地图内容随机化
- get_template_stage_ids 每次调用 random.shuffle 关卡池（4 处副本统一打补丁）

### 关键坑（ConstJson 四重奏）
1. list(ConstJson-dict) 产出 (key,value) 元组——random.choice 前必须 [k for k,v in ...]
2. ConstJson 迭代列表产出 (i,item) 元组——遍历前 .copy()
3. ConstJson 无 .get()——用 in 检查
4. dict 赋值是键级合并——覆盖前先 DeltaJsonDeleteOp

测试：六主题 31+31+28+42+35+55 = 222 项全绿；rogue_5 8 连跑压力测试无 500。

## 场景链 + 层级差异化（2026-10-04 第四批）

### 官方场景链（choices 表 nextSceneId，rogue_5 有 1552 个链式选项）
- selectChoice 后按 nextSceneId 推进下一段场景（e_31 待办）
- _enter 结尾 = 决策页（前缀匹配选项）；非 _enter = 结果确认页（仅 choice_leave）
  ——官服抓包实证（scene_ro5_relic1_1 只有 choice_leave），同时杜绝自引用循环重复结算
- 选项效果在每次选择时结算（链上每幕各自的 rewards/costs）

### 层级差异化
- rogue_6 行动力按层：GRID_ZONE_STEPS_LST = [5,6,7,8,8]（PRTS），进新层重置为该层值
- pick_stage_ids_for_zone：按层分配关卡类型（roN_ 前缀分组）
  1层=普通(n) / 2层=普通+精英(n,e) / 3层=精英+特殊(e,t,c) / 4层=精英+Boss(e,b)
- 六主题统一 STAGES_PER_ZONE 类属性

### 兜底路由（防 404 中断）
confirmPredict/diceChoice/useInspiration/useTotem/setSeed/setTroopCarry/shopBattleStart/
expeditionChoice/confirmTraderReturn/rerollNode/sacrificeChoice/alchemy/alchemyReward/
getTicketAssistList/chooseInitialExploreTool/readEndingChange → 返回空 delta

### 教训
- 后台取消的模拟进程可能与补丁重启交叠——日志要按用户名隔离判断
- 场景链测试必须循环处理（选到无下一段），单次断言会误报

最终矩阵：rogue_1 32 / rogue_2 32 / rogue_3 28 / rogue_4 45 / rogue_5 37 / rogue_6 58（±1 随机战斗数）全绿

## 最终版补全（2026-10-04 第五批）

### 每层拓扑变体
- make_template_variant：官方拓扑 y 轴镜像，节点 id 按新坐标重生成（兼容 5/7 元组形状）
- 层布局：偶数层官方原布局，奇数层镜像——每层地图观感不同
- get_zone_entrance_pos：进新层游标动态落在入口（不再硬编码坐标）
- get_current_node_type_int：未知节点返回 -1 兜底

### 结局多样化
- createGame 随机选本局目标结局（六主题各 3~5 个结局，实测四局四不同）

### 最终测试矩阵（233 项全绿）
rogue_1 32 / rogue_2 32 / rogue_3 28 / rogue_4 45 / rogue_5 36 / rogue_6 57（±1 随机）

### 仍与官服有差距（明确不做/待数据）
- 各层独立官方拓扑（需要每层抓包，现用镜像变体替代）
- 事件效果中依赖特殊机制的少数选项（构筑类/条件类）
- 天气效果、远征完整流程、对抗决斗完整流程（兜底路由防中断）
- 战斗结算无校验（单机特性，非 bug）

## 第一类完善（2026-10-04 第六批）

### 事件触发战斗（119 个选项）
- 官服格式实证（rogue_3 抓包）：{"type":"BATTLE","content":{"battle":{"state":0}}}
- 文案模式：遭遇/进入...战斗 → 事件关闭后推 BATTLE 待办

### 选项条件锁定（97 个持有类选项）
- 官服语义（final1_2=0 实证）：条件不满足 → state 0（客户端置灰）
- 持有判定：名称在 items 表解析（relics 表无 name 字段！）→ 查库存
- LEAVE 选项修正为 state 1（官服 choice_leave=1 实证）

### 构想→碎片（rogue_4）
- 构想 = FRAGMENT 类型物品，获得 N 构想 → module.fragment 加 N 个碎片

### 收藏品系统效果
- shop_discount_item：商店定价打折（type/rarity 匹配 × ratio）
- recruit_cost：招募人口减免（rarity/profession 匹配 + delta）

### 框架级修复
- recursive_delete：删除标记的键不在基表时跳过（原版框架 bug，首次由 recruit_cost 的
  inventory.copy() 触发——delta deleted_dict 记录了 base 没有的键）

### ConstJson 四加一陷阱
- 三元表达式 `x.get(...) if cond else ...`：条件在 .get 之后求值无效——先 in 检查

## 界园完整官方重制（2026-10-04 第七批，用户通关抓包 capture_r5deep/ 212 文件）

### 六层官方拓扑（zone_idx-1000 槽位）
- 0=zone_1(8节点) 1=天空层zone_sky_1(27节点自由探索type 0) 2=zone_2(12)
  3=zone_3(15,Boss ro5_b_2) 4=zone_4(14,双终局) 5=zone_5(19,Boss ro5_b_4+剧情×3)
- zone_1 出口(2^20) → PORTAL 传送门场景+铜钱抽取 → 天空层 → sky 专属事件族
  (heaven/spring/lokk) → SKY_EXIT → zone_2 … zone_5 Boss 收官
- 官服关卡烘焙：OFFICIAL_STAGES（ro5_n_1_6/ro5_n_1_2/ro5_e_2_2/ro5_n_3_6/ro5_n_3_5/
  ro5_b_2/ro5_n_5_1/ro5_b_4）
- 官服 zone id：ZONE_ID_MAP（zone_sky_1 特殊命名）
- 天空层节点到达触发 sky 事件族（push_event_scene zone==1 分支）

### 教训
- 补丁脚本切片边界（tpl_end 标记在 tpl_start 前）导致新旧模板并存——类属性二义，
  第二个定义覆盖第一个；写类级替换前必须确认标记顺序
- 多个类有同名方法/属性时，str.replace 全局匹配会误伤其他类——用类边界切片限定

### 最终矩阵（237 项全绿）
rogue_1 32 / rogue_2 32 / rogue_3 28 / rogue_4 43 / rogue_5 35 / rogue_6 58
（rogue_6 含 ±1 随机战斗数波动）

## 第六层补全（2026-10-05）

### 黑流树海（rogue_6）
- 官方关卡表确认 6 层（ro6_n_1~n_6 分层，第Ⅵ层"源流交汇处"7 关含 ro6_b_6）
- 生成器扩到 6 层；行动力表加第Ⅵ层=5（固定路线，PRTS）
- 层出口（LIGHT 2^23）带 zone_end；第Ⅵ层 Boss=ro6_b_6 官方烘焙
- pick_stage_ids_for_zone 重写：优先官服层标记（roN_类型_层_）匹配本层关卡池，
  匹配不到再回退类型分组。实测每层关卡全部来自对应官方层。

### 界园（rogue_5）
- 官方关卡表到第 10 层（ro5_n_6/b_6 … ro5_b_10），生成器扩到 8 层
- 六层官方拓扑 + 第 7/8 层循环镜像；天空层在 1001

### ConstJson 陷阱第五条
- random.choice(list(ConstJson-dict)) 产出 (key,value) 元组——先 [k for k,v in ...] 再 choice

## 老三期第二层官方模板（2026-10-05）

用户 rogue_2 深跑（即使没打 Boss，进二层即落盘）触发全量重扫——发现此前提取脚本
只扫 finishEvent 响应，漏掉了层推进后 moveTo 响应携带的 zone_1001 更新。
教训：抓包解析要扫全部响应的 map 增量，不能只看特定端点。

- rogue_1 zone_2：9 节点，双事端入口 → 战斗 → 宝藏出口×2（TREASURE=64，zone_end）
- rogue_2 zone_2：9 节点，官方关卡 ro2_n_2_2 原值，战斗 → 事端 → 许愿出口×2（512）
- rogue_3 zone_2：9 节点，事端入口 → 演出(ENTERTAINMENT=128)/战斗 → 迷雾出口×2
- 新内容类型：TREASURE（到达即发随机收藏品）；WISH 出口走 SCENE（许愿场景）
- ZONE_TEMPLATES 每期两组（zone_1/zone_2），create 按 zone_num % 2 交替，
  第 3 层起叠加镜像变体

rogue_1 官服从未返场（用户确认）：zone_1/2 为官方实拓扑，深层为镜像——永久状态。

## 界园铜钱完整官方重制（2026-10-05 第二会话）

数据来源：capture_r5deep 全账本重建（353 文件按时间轴扫 copper 增删）+ 表 copper 段
（copperData 2334 签 / copperDivineData 135 组 / changeCopperMap 1166 恒等映射 / moduleConsts）。

### 官方铜钱状态机（抓包实证）
- 袋上限 7（全程恒 7）。createGame 播 6 枚 B 族签（抓包：B_01/B_06~B_10 各 _a），
  chooseInitialRelic 补 1 枚 = 7
- 签 id：rogue_5_copper_<族>_<组>_<suffix>；族 B/F/P/R/U/S/E（103 组），
  suffix _a=无镀层，_b.._k=gild_1..10（copperGildTypeData：锈色/存护/入幻/引光/巡游/
  相合/易变/…，相合=rogue_5_gild_6 同时算花钱+衡钱+厉钱）
- **isDrawn 集合 ≡ DRAW_COPPER 待办的 copper 列表**（三处抓包交叉验证）
- 投签 = 从袋随机标 3 枚 isDrawn；confirmDraw 仅关待办，标记保留
- 层转换（portal 决策/层出口 choice_leave，同一响应内完成）：
  ①消耗已投 3 枚（wire: deleted.module.copper.bag=["c_0","c_3","c_6"]）
  ②补 3 枚新 B 族签（新索引递增、新 ts）③再投 3 枚推 DRAW_COPPER(nextlevel_1/levelEVE_2)
- **CHANGE_COPPER 待办**（换签机会）：战斗奖励选项含 change_copper_X 物品 → 选它推
  {"type":"CHANGE_COPPER","content":{"changeCopper":{"newCopper":"rogue_5_copper_R_07_a"}}}
  （newCopper 服务端预定，与抓包 100% 吻合）；copper/change {"index":"c_9"} → 移除 c_9
  + 加入 newCopper（袋数不变）；无待办时官方行为未捕获，本地回退随机非 B 族签
- 天空区神签：heaven5_1/lokk56_6 等选项 → DRAW_COPPER（coppergame_N/copperEve_N，
  不消耗不补签）
- exchangeInfo（官服运行时合成，表内无数据源）：约半数投签附带 1~3 条
  {"cost":随机B族签,"gain":恒 rogue_5_copper_B_01_a}；开局首签为空

### 框架级新知识（第七条陷阱）
- **删除必须经 DeltaJsonDeleteOp 在活 OverlayJson 上登记**：直接对 copy() 出来的纯 dict
  del 键再整体回写，wire 的 deleted 为空——客户端键级合并会把已删签"复活"
- 官服 deleted.module.copper.bag=["c_9"] 格式 = recursive_flush_deleted_dict 对
  deleted_dict 叶子键的固有输出，登记后自动生成，无需手工构造
- **登记删除后不得做 bag/module 级整体重写**（__setitem__ 会清掉子树删除标记）
  ——消耗/换签全用 bag_overlay[k] 逐键写
- base selectChoice 新增两个主题钩子：compose_choice_extra_pendings（场景选项附加待办，
  官服 portal 响应里 DRAW_COPPER 与 SCENE 共存）+ apply_copper_token（原代码调用了它
  但从未定义——rogue_5 场景一发 change_copper 就会 500，潜伏 bug 顺手修掉）
- **push_portal_scene 原来误放 Theme6 类**（AST 验证）：界园 zone_1 出口从没弹过传送门
  场景，dev_sim 没盖到。已移回 Theme5
- 战斗奖励富化：Theme5 battleFinish 40% 把第一个金锭选项换成随机 change_copper 物品
  （官服 6 选项含换签/收藏品/券的实证）

### 测试
dev_sim_grid5.py 换签断言重写为官方语义（删除标记+补新签+非B族），rogue_5 37~39 项
（±条件分支）全绿；六主题回归 32+32+28+45+39+58 全过；3 连发压力 0 FAIL。
端到端探针：奖励 change_copper → CHANGE_COPPER pending → 换签 swap 全链路与官服一致。

## 收藏品战斗buff官服语义重制（2026-10-05 窗口B）

### 官服 unKeepBuff 合成规则（全抓包目录交叉验证）

`moveAndBattleStart` 响应 battle.unKeepBuff = **主题初始/难度/层级 buff + 持有收藏品 buffs 全量原样下发**：
- buff 条目与 relics[].buffs 逐字一致（规范化 null/0 默认值后，capture_all rogue_2 grace 系列 50 条、
  rogue_3 legacy/explore/feature 系列含 `_b` 镀层变体 96 条、capture_r4 legacy_11/13 共 12 条逐字命中）
- 连 `immediate_reward`（r5deep 220 条）`up_reward` `secret_into_reward` 等非战斗 key 也原样进
  unKeepBuff——客户端战斗引擎忽略非战斗 key，不会二次结算
- 官服会随消耗动态移除条目（r5deep immediate_reward 8→4→3→2：铜钱初始化 buff 随层转换耗签减少），
  本地简化为静态全量（消耗型条目客户端战斗期不生效，无观感差异）
- rogue_1 局官服恒定 50 条小额 buff 的构成：`level_life_point_add/level_char_limit_add/up_reward` ×1
  = 10 枚开局 band 收藏品（rogue_1_band_1~10）全集对上；`char_attribute_mul 0.01 ×30` +
  `bp_reward_increase` 等来自**账号级收集进度加成**（数据源未考证，未做）

### 两处修复（bp_rlv2.py，需重启 31416 生效）
1. `get_owned_relic_battle_buffs`：原只挑 `global_buff_normal` → 改为持有收藏品 buffs 全量追加
   （官服语义）；类型如 char_attribute_add/mul、char_squad_*、global_buff_stack(_base_one)、
   layer_char_attribute_*、enemy_attribute_* 等从此真正进战斗
2. `apply_item_gain`：修复死代码 bug——资源结算 if/elif 链整体缩进在 `continue` 之后永不执行，
   immediate_reward / battle_extra_reward 的入账（金锭/生命/希望等）此前从未生效

### 验证
- 离线探针 tmp/probe_unkeepbuff.py（注入 rogue_1_band_4 → moveAndBattleStart →
  unKeepBuff 52 条含全部 2 buffs；apply_item_gain 金锭 6→11、生命 4→6）
- 六主题回归 32+32+28+45+39+58 = 234 项全绿（私有 31418 实例跑，共享 31416 未动）
- 官服 rogue_1 局 50 条常量 buff 与 band 收藏品对账：3 类完全命中，其余为账号级进度 buff（未做）

## rogue_6 官服通关全程重制（2026-10-05 窗口B，capture_new/ 98 文件 12:53~13:17）

用户官服通关黑流树海（结局 ro6_ending_1，cntZone=5，8 战=3普通+1精英+4Boss）。数据要点：

### 官方结构（以抓包为准，纠正此前 PRTS 推断）
- **通关 = 5 层**（zone 1000~1004），无第 6 层；PRTS 的"6 层/ro6_b_6/行动力 5/6/7/8/8/5"不成立
- **行动力序列 5/5/6/7/8**；stepRemain 钳 0 后 needConfirmStepZero=True，客户端调
  gridZone/readStepZero（{} 请求）清标志——**不自动触发追猎战**（此前 isHunt 自动触发是
  发明，已删）；层推进发生在 zone_end 节点完成时，新层行动力随之重置
- 拓扑带 next 边表/pos/visibility/stage/zone_end/fts 完整下发：13/20/28/34/40 节点逐层增大；
  1~3 层 Boss 带 zone_end（ro6_c_1_c/ro6_c_3/ro6_b_1_b），第 4 层 zone_end 在羽瞰点
  （LIGHT 2^23），第 5 层 Boss（ro6_b_4）击杀即通关
- 节点类型位（nodeTypeData 键序 2^17 起）：DUEL=2^17、SCRAP_SHOP=2^18、DOOR=2^19、
  FINAL=2^20、EVACUATE=2^21、EMPLOY=2^22、LIGHT=2^23、BATTLE_SAVAGE=2^24、EMPTY=2^25；
  另有 2^26 通行节点（不在 nodeTypeData）、2^28 入口标记
- **scrap（废品/载具）系统**：createGame 初始 {activeVehicle:{isWalk:true}, inventory:{}, limit:10}；
  废品由战斗奖励掉落（chooseBattleReward 的 items 里 rogue_6_scrap_*），领取后入
  module.scrap.inventory {instId s_N, id, value, useCnt, ts}——无 scrap/* 端点调用
- **天气**：整局未变化（全 0 值空格式），格式确认但触发条件未观测到
- 战斗内容官服字段：chestCnt=0/goldTrapCnt=0/boxInfo 实值/isFailProtect=false，
  **无 diceRoll/sanity 字段**（其余主题照旧）
- unKeepBuff 42~46 条：relic 逐字命中≈0——**rogue_6 官服给 buff 注入 zone 作用域**
  （zone_into_reward +5行动力 带 "zone":"zone_N"、secret_into_reward 带 zone_portal_*、
  zone_into_cost_once 带 is_zone_end_battle），与 rogue_2/3/4 的原样拷贝不同（待细化）

### 实现（bp_rlv2.py + 新资产 r6_official_topology.py，需重启 31416）
- 五层官方拓扑整体提取进 src/openbachelors/bp/r6_official_topology.py（16KB JSON 字面量），
  Theme6.create_grid_template_zone 优先官方数据（深于 5 层回退镜像模板）
- finishEvent 只下发第 1 层（官服懒生成行为），leave_node 推进时懒生成新层并同步登记
  gridZone.zones；行动力 LST 改 [5,5,6,7,8]；consume_grid_steps 钳 0+needConfirm 语义
- gridZone/readStepZero 从兜底空响应改为真实现；战斗内容字段对齐官服（去 diceRoll/sanity）
- scrap：createGame 官服初始格式；battleFinish 40% 给首个奖励选项追加废品；base
  chooseBattleReward 新增 SCRAP 分支 + apply_scrap_gain 主题钩子（Theme6 实现入账）
- 测试：dev_sim_grid.py 重写为官方拓扑驱动（60 项）；legacy dev_sim.py 六主题修复
  商店动态寻址/delta 容错（官方拓扑接入后该套件对 1~5 主题早已失配，属历史遗留）；
  grid 套件 32+32+28+45+39+60 全绿，legacy 67+46+45+46+46+61 全绿


## 水月骰子系统实现（2026-10-05 窗口B，capture_new rogue_2 局 14:12~15:0x）

### 官服语义（9 次 diceChoice 全 LEAVE + 9 个 DICE pending 实证）
- DICE pending：{"index":"e_N","type":"DICE","content":{"dice":{"result":{diceRoll 1~6,
  diceEventId rogue_2_diceEve_N, diceRuleGroupId rogue_2_dicegroup_N, reward?[], mutation?},
  "rerollCount":0~1,"_isSancheck":bool,"_done":false,"_history":[]}}}
- **结果由服务端预投并随待办下发**（reward/mutation 都已烘焙在 result 里），
  diceChoice {"choice":"LEAVE"} 仅确认：result 1、关待办、state 回 WAIT_MOVE
- 触发时机：事件 selectChoice 后（组 8/11）、商店 leave（组 1,_isSancheck）、refreshShop
  （组 5）、finishBattleReward 后（组 2/4,_isSancheck）；mutation 形如
  {"id":"rogue_2_mutation_1","chars":["3","7"]}，落地=干员 charBuff 追加
- 表数据在 **顶层 modules.rogue_2.dice**（diceEvents 42=每组 2~3 个结果档位
  BEST/GOOD/BAD，dicePointMax 阈值，canReroll↔rerollCount；diceChoices 23=许愿选项→组），
  突变池在 details.rogue_2.archiveComp.buff.buff

### 实现（bp_rlv2.py，需重启 31416）
- base：rlv2_diceChoice 真实现（结算 result.reward→_apply_dice_reward_item、
  mutation→apply_dice_mutation 主题钩子）
- Theme2：push_dice_pending（组→档位事件按 dicePointMax 排序，roll>=5 最好/<=2 最差）+
  四条流的推送钩子（finishBattleReward 40% 理智骰、低投挂突变、shopAction leave 30%、
  refreshShop 50%、selectChoice 场景关闭后 wish 场景组 8 带随机收藏品奖励/其他 25% 组 11）
- 陷阱再+1：**diceEvents 以事件 id 为键，组 id 是事件字段**——membership 检查差点用错键
- 回归：grid123 rogue_2 32×3、legacy rogue_2 46、全主题 grid 236 项全绿
- 未做（数据已有，待续）：回响 variation 8 变体（modules 无关，在 details.variationData，
  需接入 createGame/finishEvent 层级效果）、TRADE 数额合成、突变跨干员传播细节


## 骰子重投 + rogue_2 六层官方拓扑（2026-10-05 窗口B 续，用户深跑+重投局）

- **rogue_2 六层官方拓扑全量到手**（7/9/14/13/16/4 节点，第 6 层 4 节点终局 Boss ro2_b_6），
  存 src/openbachelors/bp/r2_official_topology.py；mixin create_grid_template_zone 官方优先
  （仅 rogue_2 生效，曾因未限定主题导致 rogue_3 拿错 zone_1——多主题 mixin 加共享数据必须
  带 theme 守卫）；get_node_content_kind 增加类型兜底（2048 远征/1024 献祭/128 演出/
  16384 任务→SCENE，64→TREASURE）
- **重投语义**（15:21 抓包）：diceChoice {"choice":"REROLL"} → 消耗 module.dice.count 1 点、
  旧 result 进 _history、新投写入、rerollCount-1（=剩余额度）、待办不关；理智骰下发即带
  rerollCount 1
- **module 落点**：module.san={sanity:100}（理智，映射 sanCheck 骰组）、
  module.dice={id:rogue_2_dice_5, count:N}（持有骰子+骰子点）；Theme2 finishEvent 初始化，
  DICE_POINT 物品（immediate_reward rogue_2_dice）入 count
- 回归：grid 套件 32+32+28+45+39+61、legacy rogue_2 46（结算后骰子待办断言已按官服放宽）


## rogue_3 六层官方拓扑接入（2026-10-05 窗口B 续2）

- 用户 rogue_3 深跑（打满到第 6 层）抓包 **1000~1005 六层全量**（9/10/15/6/16/18 节点，
  第 6 层 18 节点含 Boss ro3_b_4——用户确认官服第 6 层固定，无需 Wiki 补数据），
  存 src/openbachelors/bp/r3_official_topology.py
- mixin 官方优先分支泛化为 THEME_OFFICIAL_ZONES={theme: asset}（rogue_2/rogue_3），
  get_node_content_kind 类型兜底同步泛化
- 回归：grid 套件 32+32+32+45+39+61 全绿；legacy rogue_3 50/51（剩余 1 项为旧测试按
  pos 寻址在官方布局下的节点歧义，测试侧问题非服务端，canonical 套件全绿为准）
- 教训：多主题 mixin 共享数据结构必须带 theme 守卫（rogue_3 曾拿到 rogue_2 的 zone_1）


## rogue_4 官方拓扑 + 交互端点格式（2026-10-05 窗口B 续3，用户通关局）

- **rogue_4 五区拓扑**（1000/1001/1002/1003/1004 = 8/10/5/18/10 节点；1002 与 1004 为
  特殊/终局区无烘焙 stage），存 src/openbachelors/bp/r4_official_topology.py，
  已入 THEME_OFFICIAL_ZONES（mixin 官方优先自动生效）
- **交互端点官服格式**（待实现，兜底路由已有）：
  - expeditionChoice {"choice":"7","leave":0} → result 1（远征事件按选项号）
  - sacrificeChoice {"choice":"r_9","leave":0} → 献祭=上交指定收藏品槽位
  - upgradeNode {"nodeType":"BATTLE_SHOP"} → 节点强化按类型
  - useInspiration {"fragmentIndex":"f_18"} / loseFragment {"fragmentIndex":"f_6"}
    → 灵感/碎片按槽位（萨卡兹 fragment 模块）
  - 实现要点：这些节点先把带选项的 SCENE/pending 推给客户端，端点只做选项结算——
    需要先做 pending 推送格式（下次会话从 capture_new 对应时间点前后响应挖 pending 结构）
- 回归：grid4 45、grid123 r2/r3 32+32 全绿


## rogue_3 图腾/预测/任务端点格式（2026-10-05 窗口B 续4，用户深跑局实际操作）

- **confirmPredict**：请求 {}（空），响应=结算后 state WAIT_MOVE + property 增量——预测确认
  本质是"关闭待办并落效果"，实现时按 pending 类型关闭即可
- **useTotem**：请求 {"totemIndex":["t_3","t_4"],"nodeIndex":["2"]}（一次烧两枚图腾到指定节点），
  响应回显 nodeIndex + **module.chaos**={level, value, curMaxValue, chaosList:[rogue_3_chaos_N],
  deltaChaos:{preLevel, afterLevel, dValue, dChaos}}——图腾喂混沌值（+3/次），升级换 chaos 增益
  （表内 modules.rogue_3 段 + totem_effect_reward 收藏品 22 个联动）
- nodeMission_confirm {}：节点任务确认，响应 state PENDING + 后续奖励 pending
- 炼金（alchemy/alchemyReward）本局未触发，仍无数据；Wiki 可补 rogue_3 机制文案（用户提示）
- 实现路径（下次会话）：先挖这三个节点各自的 pending 推送格式（capture_new 15:22~15:49
  时间窗的 moveTo/selectChoice 响应里），端点按上格式结算；totem 索引池在 inventory/module


## rogue_3 图腾/预测/任务端点格式（2026-10-05 窗口B 续4，用户深跑局实际操作）

- **confirmPredict**：请求 {}（空），响应=结算后 state WAIT_MOVE + property 增量——预测确认
  本质是"关闭待办并落效果"
- **useTotem**：请求 {"totemIndex":["t_3","t_4"],"nodeIndex":["2"]}（一次烧两枚图腾到指定节点），
  响应回显 nodeIndex + **module.chaos**={level, value, curMaxValue, chaosList, deltaChaos}——
  图腾喂混沌值（+3/次），升级换 chaos 增益（modules.rogue_3 段 + 22 个 totem_effect_reward 联动）
- nodeMission_confirm {}：节点任务确认
- 炼金本局未触发；机制文案可参考 Wiki（用户提示）
- 实现路径：先挖 pending 推送格式（capture_new 15:22~15:49 时间窗），端点按上格式结算


## rogue_1 傀影五层官方拓扑（2026-10-05 窗口B 续5，用户通关局）

- **"rogue_1 官服从未返场"结论作废**：用户官服通关傀影，抓到 1000~1004 五层官方拓扑
  （7/9/12/14/14 节点），存 src/openbachelors/bp/r1_official_topology.py，已入
  THEME_OFFICIAL_ZONES——六个主题全部官方地图（r1 深层不再镜像）
- rogue_1 局端点全为基础流（selectChoice 36/moveTo 17/battle 11/shop 6），
  无专属模块端点（modules.rogue_1 为空段）——傀影无模块系统，密文板/剧目走 items+choices


## r4 系统端点实现 + r3 图腾混沌（2026-10-05 窗口B 续6）

### pending 推送结构（capture_new 全量挖出）
- ALCHEMY {alchemy:{canAlchemy,isEnd:false}}（moveTo 到 131072 炼金节点）
- ALCHEMY_REWARD {alchemyReward:{items,isSSR,isFail}}（alchemy 后）
- EXPEDITION {expedition:{_originEventIndex,_choiceId}}（selectChoice 后）
- SACRIFICE {sacrifice:{type:RELIC,...}}（selectChoice 后）；PREDICT {predict:{}}
- 炼金流程：moveTo→ALCHEMY pending→alchemy {fragmentIndex:[两枚],leave:0}→
  ALCHEMY_REWARD→alchemyReward {index:N} 领取；leave=1 离开

### 实现（bp_rlv2.py）
- base：confirmPredict（关 PREDICT）/sacrificeChoice（关待办+DeltaJsonDeleteOp 删献祭收藏品）/
  expeditionChoice（关待办+非 leave 发随机收藏品）；selectChoice 场景选项含
  sacrifice/expedition 关键词→推对应系统待办
- Theme4：官方优先建层（五区）；get_node_content_kind 类型→效果映射（131072=ALCHEMY）；
  alchemy/alchemyReward/useInspiration/loseFragment/upgradeNode
- Theme3：useTotem→module.chaos（+3/枚，上限 8，升级 append rogue_3_chaos_{6+level}）
- **16 个 noop 兜底路由统一转 hasattr 真分发**（正则批量，未覆盖的主题返回空 delta 不再 404 盲）
- 旧版 upgradeNode（type 键）/loseFragment（index 键）改为兼容官服新键 nodeType/fragmentIndex
- 陷阱连环：Theme4 leave_node/content kind 按官方拓扑 pos 解析节点（id 公式失效），
  且 OverlayJson/ConstJson 链路上 pos/nd/nd["pos"] 三层都要 dict() 拷贝才能 .get
- 回归：grid 套件 32+32+32+39±1+38±1+59、legacy r4 56、legacy r2 46 全绿


## r4 系统端点实现 + r3 图腾混沌（2026-10-05 窗口B 续6）

### pending 推送结构（capture_new 全量挖出）
- ALCHEMY {alchemy:{canAlchemy,isEnd:false}}（moveTo 到 131072 炼金节点）
- ALCHEMY_REWARD {alchemyReward:{items,isSSR,isFail}}（alchemy 后）
- EXPEDITION/SACRIFICE/PREDICT 均为 selectChoice 后推的系统待办
- 炼金流程：moveTo→ALCHEMY→alchemy {fragmentIndex:[两枚],leave:0}→ALCHEMY_REWARD→
  alchemyReward {index:N} 领取；leave=1 离开

### 实现（bp_rlv2.py）
- base：confirmPredict / sacrificeChoice（DeltaJsonDeleteOp 删献祭收藏品）/
  expeditionChoice（非 leave 发随机收藏品）；selectChoice 选项含
  sacrifice/expedition 关键词→推系统待办
- Theme4：官方优先建层；内容类型映射（131072=ALCHEMY）；炼金三端点+
  useInspiration/loseFragment/upgradeNode
- Theme3：useTotem→module.chaos（+3/枚，上限 8，升级 append rogue_3_chaos_{6+level}）
- **16 个 noop 兜底路由统一转 hasattr 真分发**
- 旧版 upgradeNode/loseFragment 兼容官服新键 nodeType/fragmentIndex
- 陷阱：官方拓扑 pos 解析节点时 OverlayJson/ConstJson 链三层都要 dict() 拷贝
- 回归：grid 32+32+32+39+38+59、legacy r4 56、legacy r2 46 全绿


## 回响实现（2026-10-05 窗口B 续7，按 Wiki）

- Wiki/NGA 实证：水月回响=每层随机一条本层变体（掷 d8：探索/争斗/改造/枯荣/给养/众我/
  徒长/适应，效果=variationData.functionDesc），无需玩家选择 UI（用户局从未触发过回响
  界面，zone.variation 全空——与随机决定一致）
- 实现：Theme2._apply_zone_variation（MAP 类变体随机入 zone.variation，copy-rebuild 写入；
  ConstJson 赋值会静默失效——第八陷阱）；mixin leave_node 层推进钩子 + Theme2 finishEvent
- 未做：变体的战斗内效果翻译进 unKeepBuff（争斗攻速+50 等），等真实观感反馈再细化
- GAME_INIT_SUPPORT（开局支援 scene_ro2_startbuff_enter 三选一，官服 createGame 实证）
  待实现：官服格式已抓到，选项目前靠 selectChoice 文案解析可结算


### 回响实现修正（同日续）
- 首版失效根因：Theme2 内有两个 rlv2_finishEvent（后写的骰子 module 初始化版覆盖了
  带回响版）——**同类内重复定义方法，后者静默覆盖前者，dev_sim 全绿也测不出**（测试没断言
  variation）。已合并为单一定义（module san/dice 初始化 + 回响绑定）
- 验证：finishEvent 后 zone_1 variation=['rogue_2_variation_N']，module san/dice 同时就位；
  回归 grid 套件 32+32+31+39+39+59 全绿
- 开局支援 GAME_INIT_SUPPORT（scene_ro2_startbuff_enter）官服格式在笔记前节，仍待接


## 开局支援接入（2026-10-05 窗口B 续8）

- Theme2.rlv2_createGame：追加 GAME_INIT_SUPPORT 待办（官服格式：8 选 3 全 state 1，
  scene_ro2_startbuff_enter，step [3,5]）
- base selectChoice：GAME_INIT_SUPPORT 分支——apply_choice_effects 按选项文案结算
  （护盾/希望/源石锭/收藏品/钥匙/掷骰次数均可解析；"消耗所有源石锭"类退化为跳过）
- dev_sim_grid123 初始化后结算支援（+1 断言）；回归 33+33+33、grid4/5/6 39/39/60、
  legacy r2 46 全绿
- TRADE 动态数额：维持文案解析（事件页数值与 <@roN.get/lose> 标签一致），等抓包再升级


## 尾巴清账（2026-10-05 窗口B 终）

- **TRADE「所有」语义**：parse_choice_effects 识别「消耗所有源石锭」→ gold 全扣
  （"LOSE_ALL" 哨兵走 apply_resource_change）；"1 希望及等量上限"类复合表述仍跳过
- **碎片扣减**：Theme4.consume_fragments——module.fragment.fragments 槽位标记 used
  （官服 wire 结构 {index,id:rogue_4_fragment_D_NN,used,ts,weight,value,ei}）；
  alchemy（双碎片）/useInspiration（单碎片）接入
- **回响效果落地**：get_active_variations 读当前层 zone.variation；
  争斗→char_attribute_add attack_speed+50、给养→enemy_attribute_add 法抗+15、
  众我→enemy_attribute_mul def+0.5 进 unKeepBuff；徒长→战后生命上限+1、
  给养→30% 掉招募券（battleFinish）；探索/改造/适应/枯荣为地图/视野/经济类，未细化
- 回归：33+33+33+39+38+60 grid 套件、legacy 46+56 全绿


## 差距清账收尾（2026-10-05 窗口B 终2）

- 账号级收集进度 buff：满进度近似实现（30×1% atk/def/max_hp + 5×bp_reward_increase 4，
  全主题 get_unkeep_buff 注入；官方按图鉴收集度线性，本地无收集史数据故取满档）
- rogue_6 zone 作用域注入：get_owned_relic_battle_buffs 对 zone_into_*/secret_into_* 类
  buff 注入当前 zone id（capture r5deep/r6 格式）
- 回响补全：改造（进非战斗节点+3锭，module.variationLedger 记账，离层扣回）/
  枯荣（进战斗节点-1目标生命最低1）/适应（本层首次得偿所愿得随机收藏品）；
  探索（+2节点长度）需改图生成，官方拓扑固定故不做
- TRADE：复合表述「N 希望及等量上限」按希望结算
- 深层隐藏结局层：Wiki 仅有截图无结构化数据，转录易错 → 转入 CAPTURE_PLAN
  （抓一局隐藏结局 = 逐字节精确）
- 回归：grid 32+33+33+39+38+60、legacy 57+46 全绿（傀影官方 zone_1 仅 1 战斗节点，
  legacy 阈值按主题适配）

- 炼金碎片品质：消耗碎片 value 求和 ≥8 → isSSR + rogue_4_relic_final_* 终末池
  （capture SSR 样例即 final 池），否则普通池；碎片照常标记 used


## 官方构造库深层生成器（2026-10-05 窗口B 终3）

- 数据源：**路标档案馆 lubiao.wiki**（社区众包 IS 数据站，JS 渲染需浏览器）
  ——rogue_6 地图构造 53 个（I~V 层各 3/10/10/10/10 + 追忆 10），4070 样本，
  含 SVG 节点坐标+连线（line 端点吸附节点→边表），节点数与官服抓包各层吻合
  （I:11~13 / II:17~20 / III:26~32 / IV:29~36 / V:37~44）
- 提取陷阱：构造图是 SVG（circle+title），DOM 文本探不到坐标；line 端点需吸附最近圆心
- 实现：r6_constructions.py 资产 + Theme6.create_construction_zone（zone_num>=5 时
  V 层构造池按频次加权抽取 → SVG 坐标聚类为网格 → S=入口/D=险路恶敌/N 按官方
  类型配比(战斗14/事端8/迷雾40/商店6/休整3)/最右列 zone_end+官方深层 Boss 关卡）；
  实例缓存保证入口与建层同图
- rogue_6 深层自此 = 官方形状+官方频次生成；**其余主题的构造数据该站暂缺（404）**，
  深层仍为镜像，等社区补录或抓包
- 教训：同类内同名方法/相似代码块多处出现时，replace 锚点必须带类级唯一上下文
  （本次构造分支曾误插 mixin）
- 回归：grid 套件 33+33+33+39+38+60 全绿


## rogue_6 环境机制四件套破解（2026-10-05 终，数据源：路标档案馆机制页）

四件套 = **载具零件系统 + 实托邦区域变体**两套机制的组合：

1. **实托邦** = 区域变体系统（类似水月回响）：每层按难度概率生成变体区域
   （N2-5:10~20%，N6+:20~40%，保密等级越高越常见）。变体名单+层内分布
   （4255 样本）：黑流地脉/倾斜沙丘/去温栏/微型胶囊/储藏室/易碎同盟/停止点/
   弥散虚雾/美丽新大地(稀有)/**希望的沃土**(IV层10%、IV追忆100%、V层7%)
2. **希望的沃土**：变体之一，全队增益按进度三档——早期I 攻+10%生命+10%、
   中期II 攻+15%生命+20%、晚期III 攻+20%生命+30%，战斗胜利后掉随机零件
3. **零件** = 载具部件（module.scrap 的 scrap 物品就是它们）：战后掉落池
   （104 样本）报废假肢19%/浪花13%/报废轮子12%/标准引擎10%/多生苔藓8%/种子7%
   /霜晶树5%/血蕈4%...（rogue_6_scrap_* 物品 id 与之对应）
4. **浪花**（零件效果）：每次地图移动后估价 -6~+8 随机波动（3520 样本均匀分布）
5. **小八界**（零件效果，主动）：使用后随机传送至任意非作战节点，免行动力，限 1 次

### 实现路径（下次会话）
- Theme6 深层建层时按难度/层号概率 roll 实托邦变体写入 zone.variation
- 沃土：unKeepBuff 按层号三档加攻/生命 + battleFinish 掉 scrap（已有掉落函数）
- 浪花：moveTo 后估价波动需先有估价系统（商店价格联动），暂缓
- 小八界：scrap 物品主动使用传送，等 scrap 主动化 wire


### 实托邦实现（同日落地）
- Theme6 深层建层（zone_num>=5）roll 实托邦：概率=10%+难度×1.5%（上限 28%），
  10 变体按官方层分布加权（沃土仅 IV/V/深层，美丽新大地 1% 稀有），写入 zone.variation
- 沃土效果：get_unkeep_buff 按层号三档注入 char_attribute_mul atk/max_hp
  （I-III 层 10/10、IV-VI 15/20、VII+ 20/30）+ battleFinish 必掉零件
- 小八界/浪花为零件主动效果，待零件主动化 wire；陷阱再现：Theme2/Theme6 同名方法
  锚点误插（_utopia_active 曾落入 Theme2），插入前先确认类边界


### 天赋树定位进展（2026-10-05 深夜）
- syncData（2.27MB，被记录器 2MB 截断）内含 rlv2.outer.<theme>（官方仅 bank 等少量键，
  与我方模板结构不同）+ TALENT 段（n_talent1_1 等 = 干员天赋，非肉鸽学识树）
- 学识树状态大概率在被截断的 syncData 尾部 → capture_gs_new.py 记录上限已提至 8MB，
  下次抓包（含隐藏结局）应能带出完整 syncData，定位后实现"点满注入"
- 账号级元数据系统：暂以"满进度近似"运行（进度 buff 已满档），等定位到官方字段后
  再把天赋/收集状态做成真实存档


## 天赋树 + 跨局银行接入（2026-10-05 深夜，用户抓包完整 syncData 2.9MB）

- **天赋树 wire 定位**：`rlv2/normal/unlockBuff`，请求 {"theme","buff":"rogue_6_outbuff_N"}
  → delta 写 `rlv2.outer.<theme>.buff` = {pointOwned, pointCost, unlocked:{id:1}, score}
  （score = 收集度评分：r1 X / r2 X / r3 20000 / r4 X / r5 1285 / r6 820）
- **跨局银行**也在 outer：<theme>.bank = {show, current(携带存款), record(历史最高), reward}
  （r1 X/999、r2 512/547、r3 79/795...——官服银行存款跨局携带，开局可见）
- **实现**：util/r_outer_meta.py 资产（用户真实账号状态）→ build_player_data_template
  装配后注入 outer.<theme>.buff/.bank（放 util 避免循环导入）
- rogue_6 buff 用 unlockBuff 增量补正（syncData 快照在点击前）
- 教训：sentinel 文本（  替换转义引号）里锚点不能带引号字符；嵌套结构提取一律
  花括号配平而非贪婪正则
- 回归：grid123 33+32+33、grid6 60 全绿

- 澄清：难度逐档表**已在生效**（data/rlv2_data.json difficulty_buff_lst：r5 19/19 全、
  r6 16/16 全、r2 17/19、r4 18/19、r3 12/16、r1 7/16——旧笔记"未逐档录入"为过时评估）
- 天赋树数值效果与官服 wire 一致（30×1% 组合=45 节点账号的实际构成）；节点专属效果
  （开局获得类）需客户端表定义，等解包或 Wiki 逐条


## 深层手工拓扑（2026-10-05 终版，用户拍板"不打，自制"）

- 数据源：bp/r_deep_templates.py（手绘深层数据模板，DEEP_ZONE_TEMPLATES）
  - 傀影 zone 6/7（滑稽喜剧 12 节点 / 盛大揭幕 12 节点，结局 BOSS_EXIT）
  - 水月 zone 7（深蓝之树终局 5 节点，仿第 6 区终局规模）
  - 银凇 zone 7（2 关小隐藏区 6 节点）
  - 萨卡兹 zone 6/7/8（献祭/远征/炼金 14 节点 / 魔王兔 16 节点 / 终局 5 节点）
- 生成优先级：官方抓包 → 深层模板 → 镜像；BOSS_EXIT = 结局 Boss 节点（stage+zone_end，
  优先匹配 roN_b_层号 官方关卡）
- 关卡分配走 pick_stage_ids_for_zone 官方层标记匹配（ro1_e_6_x/ro3_b_7_b/ro4_n_7_x
  等深层官方关卡自动入图）
- 设计坑：模板悬空边（next 指向未定义节点）会让建层 KeyError——写模板时必须
  校验 next_ids ⊆ 节点集
- 回归：grid 套件 33+32+33+39+39+59 全绿

- 深层模板"设计签名"分化（用户洞察：傀影极简→水月/银凇/萨卡兹/界园渐强，黑流独立；
  主题创新由专属系统承载——界园树洞/铜钱↔黑流实托邦/浪花/小八界，路标档案馆均有）
  落地：傀影 zone6 滑稽喜剧=演出128+轻战斗、zone7 盛大揭幕=密集作战；银凇 zone7
  含演出节点；萨卡兹深层已带献祭/远征/炼金专属节点

- 代理人分队考古（终）：官方 r5deep createGame 请求无分队参数、开局四步初始化无分队待办、
  全部抓包无"代理人分队"字样——该分队需要我们没见过的解锁/流程（疑内容拓展）。
  援助选项内容在 choiceScenes 有 25 处（表内已有），缺的是进入分队状态的开关 wire。
  结论：无 wire 证据不实现，等数据。树洞=天空层（已做）、通宝=铜钱（已做）不受影响。

### 界园树洞种子生成器（2026-10-05 深夜落地）
- 用户出示路标工具页（界园树洞模拟=种子生成/节点探索/自定义树洞；通宝计算器=筹谋
  交换+投掷概率——通宝即铜钱系统，已完整实现；计算器是玩家规划工具，服务端不需要）
- 树洞=天空层的种子生成：此前是抓包固定图，现 Theme5.generate_sky_template 每局随机
  生长（4~7 列×4~6 行、剪内部格、正交双向连通、右缘至多 2~3 个 SKY_EXIT、列 0 完整
  入口带），实例缓存保证建层/入口同图，8 连配校验失败回落官方固定图
- 代理人分队：官方抓包无流程证据（createGame 无分队参数/无分队待办），不硬实现，等数据
- 回归：grid5 压测 8 连全绿（36~39），确认随机布局稳定


## 代理人分队实现（2026-10-05 深夜收尾，数据源：PRTS 代理人事件页 + 路标概率表）

- 定性：私服自设协议（官服 wire 未知——createGame 无分队参数、抓包无流程证据）
- 实现（生效 Theme5 类内）：createGame 可选 squadId=rogue_5_squad_agent；
  finishEvent 后推开头事件「真的？」三选一（收藏品/招募券/掷通宝近似）；
  moveTo 非战斗节点收益 roll（希望50%/锭80%/生命上限30%/留存券5%，PRTS 概率）；
  selectChoice 代理人选项优先结算 + 场景关闭后 30% 援助 roll（gold8/relic/ticket/hope3）
- 燃烛/厉钱交换/岁兽残识入口等复杂援助选项未做（需铜钱/烛火状态联动，等抓包）
- 过程灾难与修复：文件中存在两份完整类定义（历史 patch 叠加所致），锚点替换多次
  打错份；孤儿 agent 块曾插入路由函数体；Theme6 finishEvent 被同类锚点误插两次。
  全部清理并回归。**教训：同类多份类体时，patch 前必须先定位生效类（最后定义）
  并用其内部唯一上下文做锚点**
- 回归：grid123 33+32+33、grid4 39、grid5 39、grid6 59、legacy 57+46 全绿

### 代理人掷通宝接真投签（同夜）
- 「真的？」掷通宝选项 → copper_draw_pending_obj 真投签（DRAW_COPPER，随机标 3 枚 isDrawn）
- copperConfirmDraw 代理人分支：按投出签的 **gild 后缀**判定（_b~_k=花钱/厉钱/衡钱等
  镀层；官服语义判定镀层非族）——3 枚带镀层=大奖（3 票券+3 收藏品）、1~2 枚=每枚 1 收藏品、
  全无镀层=每枚 1 源石锭；同时关闭未决的开局场景
- 验证：全 _a 袋 +3 锭/WAIT_MOVE；镀层袋随机掷 1 枚命中 +1 收藏品；大奖分支同代码路径
- 教训重演：双份类体下 patch 打中第一份死代码（copperConfirmDraw），生效版单独重打
- 树洞出口修正为恒 2（官服 zone_sky_1 实证），12 局验证全 2
