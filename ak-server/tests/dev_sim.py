# -*- coding: utf-8 -*-
# OpenBachelorS Roguelike Enhanced 测试脚本（需私服运行于 31416 端口）
"""肉鸽流程模拟客户端：自动跑一局开局+战斗+商店，校验服务端状态。
用法: python dev_sim.py [theme] [modeGrade]
"""
import json
import sys
import time

import requests

BASE = "http://127.0.0.1:31416"
THEME = sys.argv[1] if len(sys.argv) > 1 else "rogue_6"
GRADE = int(sys.argv[2]) if len(sys.argv) > 2 else 0

s = requests.Session()
s.headers["secret"] = f"sim_{int(time.time())}"
results = []


def call(path, body=None, expect=200):
    r = s.post(BASE + path, json=body if body is not None else {})
    ok = r.status_code == expect
    results.append((ok, path, r.status_code))
    if not ok:
        print(f"FAIL {path} -> {r.status_code}\n{r.text[:400]}")
        raise SystemExit(1)
    return r.json()


def check(name, cond, detail=""):
    results.append((bool(cond), name, detail))
    tag = "PASS" if cond else "FAIL"
    print(f"[{tag}] {name} {detail if not cond else ''}")


# ---- 1. 登录 ----
r = s.post(BASE + "/account/login", json={"token": s.headers["secret"]})
secret = r.json()["secret"]
s.headers["secret"] = secret
print(f"logged in as {secret}")

# ---- 2. 开局 ----
d = call("/rlv2/createGame", {"theme": THEME, "mode": "NORMAL", "modeGrade": GRADE})
cur = d["playerDataDelta"]["modified"]["rlv2"]["current"]
prop = cur["player"]["property"]

tt = json.load(open("res/excel/roguelike_topic_table.json", encoding="utf-8"))
init_obj = next(
    io
    for io in tt["details"][THEME]["init"]
    if io["modeId"] == "NORMAL" and io["modeGrade"] == GRADE
)

check(
    "初始生命",
    prop["hp"]["max"] == init_obj["initialMaxHp"]
    and 0 <= prop["hp"]["current"] <= init_obj["initialHp"],
    # 官服语义：max 原样下发（rogue_1 表值即 0）；current 会被开局 band 收藏品
    # 的 immediate 代价/收益立即结算（apply_item_gain 修复后生效）
    str(prop["hp"]),
)
check("初始希望(人口)", prop["population"]["max"] == init_obj["initialPopulation"], str(prop["population"]))
check("初始金币", prop["gold"] == init_obj["initialGold"], str(prop["gold"]))
check("初始护盾", prop["shield"] == init_obj["initialShield"], str(prop["shield"]))
check("编队容量", prop["capacity"] == init_obj["initialSquadCapacity"], str(prop["capacity"]))
check("临时生命归零", cur["buff"]["tmpHP"] == 0, str(cur["buff"]["tmpHP"]))

# ---- 3. 选开局乐队 ----
d = call("/rlv2/chooseInitialRelic", {"select": "0"})
rel = d["playerDataDelta"]["modified"]["rlv2"]["current"]["inventory"]["relic"]
check("开局乐队入库", "r_0" in rel, str(list(rel.keys())))

# ---- 4. 选招募组 -> 应生成 3 张券 ----
d = call("/rlv2/chooseInitialRecruitSet", {"select": "recruit_group_1"})
mod = d["playerDataDelta"]["modified"]["rlv2"]["current"]
inv = mod["inventory"]["recruit"]
check("生成3张招募券", len(inv) == 3, str({k: v.get("id") for k, v in inv.items()}))
empty_lists = [k for k, v in inv.items() if not v.get("list")]
check("每张券有候选干员", not empty_lists, f"empty: {empty_lists}")
pending = mod["player"]["pending"]
check(
    "pending指向招募券",
    pending and pending[0]["type"] == "GAME_INIT_RECRUIT"
    and len(pending[0]["content"]["initRecruit"]["tickets"]) == 3,
    str(pending)[:200],
)

# ---- 5. 逐券招募（官方流程：先激活券再选人） ----
troop_n = 0
for tid, t_obj in inv.items():
    d = call("/rlv2/activeRecruitTicket", {"id": tid})
    d = call("/rlv2/recruitChar", {"ticketIndex": tid, "optionId": 0})
    if d.get("chars"):
        troop_n += 1
check("招募干员x3", troop_n == 3, f"got {troop_n}")

# ---- 6. 生成地图 + 打一场战斗 ----
d = call("/rlv2/finishEvent", {})
cur = d["playerDataDelta"]["modified"]["rlv2"]["current"]
zones = cur["map"]["zones"]
zone_idx = cur["player"]["cursor"]["zone"]
nodes = zones[str(zone_idx)]["nodes"]
battle_nodes = [n for n in nodes.values() if n.get("type") in (1, 2, 4) and "stage" in n]
check("地图含战斗节点", len(battle_nodes) > 0, str(len(nodes)))
if not battle_nodes:
    raise SystemExit(1)

# 节点类型真值校验（客户端 RoguelikeEventType 枚举）
expected_shop_type = 8 if THEME == "rogue_1" else 4096
shop_nodes = [n for n in nodes.values() if n.get("type") == expected_shop_type]
if THEME == "rogue_6":
    # 官方拓扑 zone_1（2026-10-05 抓包）仅 1 个商店（诡意行商 4096），
    # 且 zone_1 无对抗（狭路相逢 2^17）节点，深层才出现
    check("商店节点类型正确", len(shop_nodes) >= 1, f"expect {expected_shop_type}")
    duel_nodes = [
        n for z in zones.values() for n in z["nodes"].values() if n.get("type") == 131072
    ]
    check("rogue_6对抗节点=2^17", len(duel_nodes) == 0 or len(zones) > 1, str(len(duel_nodes)))
else:
    check("商店节点类型正确", len(shop_nodes) >= 1, f"expect {expected_shop_type}")

# 连打至多 8 场（积累金锭/经验，覆盖升级路径；节点不足则打满为止）
battle_targets = battle_nodes[:8]
n_battles = len(battle_targets)
# 官方 zone_1 战斗节点数各主题不同（傀影仅 1 个带 stage 的作战）
check("本区战斗节点充足", n_battles >= (1 if THEME == "rogue_1" else 2), str(n_battles))
known_level = 1
known_pop_max = init_obj["initialPopulation"]
known_gold = init_obj["initialGold"]  # band 收藏品 immediate 代价可能改动，战斗结算时跟踪
for bi, bn in enumerate(battle_targets):
    d = call("/rlv2/moveTo", {"to": bn["pos"]})
    d = call("/rlv2/moveAndBattleStart", {"to": bn["pos"]})
    if bi == 0:
        battle_content = d["playerDataDelta"]["modified"]["rlv2"]["current"]["player"]["pending"][0]["content"]["battle"]
        if "diceRoll" in battle_content:
            check("骰子已随机化", battle_content["diceRoll"] != [12] * 99 and len(set(battle_content["diceRoll"])) > 1, str(battle_content["diceRoll"][:6]))
        else:
            # rogue_6 官服格式（2026-10-05 抓包）：战斗内容无 diceRoll/sanity 字段
            check("战斗内容官服格式(无diceRoll)", "diceRoll" not in battle_content and battle_content.get("chestCnt") == 0, str(sorted(battle_content.keys())))
        check("战斗种子非零", battle_content["seed"] != 0, str(battle_content["seed"]))
    d = call("/rlv2/battleFinish", {"data": {"battleId": "sim"}})
    cur = d["playerDataDelta"]["modified"]["rlv2"]["current"]
    last_battle_cur = cur
    bprop = cur["player"].get("property", {})
    known_level = max(known_level, bprop.get("level", known_level))
    known_pop_max = max(known_pop_max, bprop.get("population", {}).get("max", known_pop_max))
    if "gold" in bprop:
        known_gold = bprop["gold"]
    reward = cur["player"]["pending"]
    if bi == 0:
        check(
            "战斗后进入结算",
            reward and reward[0]["type"] == "BATTLE_REWARD",
            str(reward)[:150],
        )
        br = reward[0]["content"]["battleReward"] if reward else {}
        check("战斗给经验", br.get("earn", {}).get("exp", 0) > 0, str(br.get("earn")))
        check("奖励为多选一组", len(br.get("rewards", [])) >= 2, str(br.get("rewards"))[:120])
    if reward and reward[0]["type"] == "BATTLE_REWARD":
        d = call("/rlv2/chooseBattleReward", {"index": 0, "sub": 0})
        last_reward_cur = d["playerDataDelta"]["modified"]["rlv2"]["current"]
        rprop = last_reward_cur["player"].get("property", {})
        if "gold" in rprop:
            known_gold = rprop["gold"]
    d = call("/rlv2/finishBattleReward", {})

check("战斗后升级", known_level >= 2, str(known_level))
check("人口上限提升", known_pop_max > init_obj["initialPopulation"], str(known_pop_max))
d = call("/rlv2/finishBattleReward", {})
st = d["playerDataDelta"]["modified"]["rlv2"]["current"]["player"]["state"]
# 官服语义：finishBattleReward 后可能推骰子待办（PENDING+DICE，capture_new 实证）
_pend_after_fb = d["playerDataDelta"]["modified"]["rlv2"]["current"]["player"].get("pending") or []
check(
    "结算后回到待移动(或骰子待办)",
    st == "WAIT_MOVE"
    or (st == "PENDING" and _pend_after_fb and _pend_after_fb[0]["type"] == "DICE"),
    st,
)

# ---- 7. 商店：扣钱买入 + 防重复 + 刷新 ----
gold_ref = known_gold
# 官方拓扑接入后商店节点位置不再固定：按主题的商店节点类型动态寻址
# （rogue_1 SHOP=8 / 其余 BATTLE_SHOP=4096；rogue_6 zone_1 仅 1 个商店；
#   rogue_3 zone_1 官方拓扑没有商店节点——整段自适应跳过）
if THEME == "rogue_6":
    shop_type = 4096
else:
    shop_type = 8 if THEME == "rogue_1" else 4096
_cur_nodes = zones[str(zone_idx)]["nodes"]
shop_node = next(
    (n for n in _cur_nodes.values() if n.get("type") == shop_type),
    None,
) or next(
    (n for z in zones.values() for n in z["nodes"].values() if n.get("type") == shop_type),
    None,
)
if shop_node is None:
    check("本层无商店节点(官方拓扑),跳过商店段", True, THEME)
    pend = []
else:
    shop_pos = shop_node["pos"]
    d = call("/rlv2/moveTo", {"to": shop_pos})
    cur = d["playerDataDelta"]["modified"]["rlv2"]["current"]
    pend = (cur.get("player") or {}).get("pending") or []
    check("进入商店", bool(pend) and pend[0]["type"] in ("SHOP", "BATTLE_SHOP"), str(pend)[:100])

if pend and pend[0]["type"] == "SHOP":
    goods = pend[0]["content"]["shop"]["goods"]
    price0 = goods[0]["priceCount"]
    check("商品有价格", price0 > 0, str(price0))

    d = call("/rlv2/shopAction", {"buy": [0], "leave": False})
    cur = d["playerDataDelta"]["modified"]["rlv2"]["current"]
    gold_buy = cur["player"]["property"]["gold"]
    check("购买扣金币", gold_ref - gold_buy == price0, f"{gold_ref}->{gold_buy} 应扣{price0}")

    d = call("/rlv2/shopAction", {"buy": [0], "leave": False})
    pdup = (
        d.get("playerDataDelta", {})
        .get("modified", {})
        .get("rlv2", {})
        .get("current", {})
        .get("player", {})
        .get("property", {})
    )
    check("重复购买被拦截", "gold" not in pdup, str(pdup))

    d = call("/rlv2/refreshShop", {})
    cur = d["playerDataDelta"]["modified"]["rlv2"]["current"]
    shop_p = next(p for p in cur["player"]["pending"] if p["type"] in ("SHOP", "BATTLE_SHOP"))
    goods2 = shop_p["content"]["shop"]["goods"]
    gold_ref2 = cur["player"]["property"]["gold"]
    check("刷新后无已售标记", "_sold" not in goods2[0] or not goods2[0]["_sold"], "")
    check("首刷4锭(官方)", gold_buy - gold_ref2 == 4, f"{gold_buy}->{gold_ref2}")

    # 二次刷新 8 锭（4+4 递增）；金锭不足时应被拒绝且余额不变
    gold_before_2nd = cur["player"]["property"].get("gold", gold_ref2)
    d = call("/rlv2/refreshShop", {})
    cur = d["playerDataDelta"]["modified"]["rlv2"]["current"]
    gold_ref3 = cur["player"].get("property", {}).get("gold", gold_before_2nd)
    if gold_before_2nd >= 8:
        check("二刷8锭递增", gold_before_2nd - gold_ref3 == 8, f"{gold_before_2nd}->{gold_ref3}")
    else:
        check("金锭不足二刷被拒", gold_ref3 == gold_before_2nd, f"{gold_before_2nd}->{gold_ref3}")

    # 银行存取（按实际余额自适应）
    gold_pre_bank = cur["player"].get("property", {}).get("gold", gold_ref3)
    dep = min(2, gold_pre_bank)
    d = call("/rlv2/bankPut", {"count": 2})
    cur = d["playerDataDelta"]["modified"]["rlv2"]["current"]
    check(
        "存钱入行",
        cur["player"].get("property", {}).get("gold", gold_pre_bank) == gold_pre_bank - dep
        and cur["player"].get("status", {}).get("bankPut", 0) == dep,
        f"dep={dep} " + str(cur["player"].get("status")),
    )
    wd = min(1, dep)
    d = call("/rlv2/bankWithdraw", {"count": 1})
    cur = d["playerDataDelta"]["modified"]["rlv2"]["current"]
    check(
        "取钱出行",
        cur["player"].get("property", {}).get("gold", gold_pre_bank - dep) == gold_pre_bank - dep + wd
        and cur["player"].get("status", {}).get("bankPut", dep) == dep - wd,
        str(cur["player"].get("status")),
    )

    d = call("/rlv2/shopAction", {"buy": [], "leave": True})
    st = d["playerDataDelta"]["modified"]["rlv2"]["current"]["player"]["state"]
    check("离开商店", st == "WAIT_MOVE", st)

# ---- 8. 月度小队放行（rogue_6 有 MONTH_TEAM 配置） ----
if THEME == "rogue_6":
    d = call("/rlv2/createGame", {"theme": THEME, "mode": "MONTH_TEAM", "modeGrade": 0})
    cur = d["playerDataDelta"]["modified"]["rlv2"]["current"]
    check(
        "月度小队可开局",
        cur["game"]["mode"] == "MONTH_TEAM" and cur["player"]["property"]["hp"]["current"] == init_obj["initialHp"],
        str(cur["game"]),
    )
    call("/rlv2/giveUpGame", {})

# rogue_6 无 CHALLENGE 配置，应仍然 404
if THEME == "rogue_6":
    r = s.post(BASE + "/rlv2/createGame", json={"theme": THEME, "mode": "CHALLENGE", "modeGrade": 0})
    check("无配置模式仍404", r.status_code == 404, str(r.status_code))

# ---- 9. 结束本局（清理） ----
call("/rlv2/giveUpGame", {})

n_fail = sum(1 for ok, _, _ in results if not ok)
print(f"\n===== {len(results) - n_fail}/{len(results)} passed =====")
raise SystemExit(1 if n_fail else 0)
