# -*- coding: utf-8 -*-
# OpenBachelorS Roguelike Enhanced 测试脚本（需私服运行于 31416 端口）
"""rogue_6 官方拓扑流程模拟（2026-10-05 官服通关抓包 capture_new/ 对齐）：
开局仅下发第 1 层（懒生成）/ 官方 13 节点 / 行动力 5 + needConfirmStepZero +
readStepZero / 战斗内容官服字段 / 废品掉落入账 module.scrap.inventory / 层推进"""
import json
import time

import requests

BASE = "http://127.0.0.1:31416"
s = requests.Session()
s.headers["secret"] = f"simgrid_{int(time.time())}"
results = []


def call(path, body=None, expect=200):
    r = s.post(BASE + path, json=body if body is not None else {})
    ok = r.status_code == expect
    results.append((ok, path, r.status_code))
    if not ok:
        print(f"FAIL {path} -> {r.status_code}\n{r.text[:300]}")
        raise SystemExit(1)
    return r.json()


def check(name, cond, detail=""):
    results.append((bool(cond), name, detail))
    print(f"[{'PASS' if cond else 'FAIL'}] {name} {detail if not cond else ''}")


def cur_of(d):
    return d["playerDataDelta"]["modified"]["rlv2"]["current"]


d = call("/account/login", {"token": s.headers["secret"]})
s.headers["secret"] = d["secret"]

d = call("/rlv2/createGame", {"theme": "rogue_6", "mode": "NORMAL", "modeGrade": 0})
call("/rlv2/chooseInitialRelic", {"select": "0"})
d = call("/rlv2/chooseInitialRecruitSet", {"select": "recruit_group_1"})
inv = cur_of(d)["inventory"]["recruit"]
check("开局3张券", len(inv) == 3, str(list(inv.keys())))

for tid in inv:
    call("/rlv2/activeRecruitTicket", {"id": tid})
    call("/rlv2/recruitChar", {"ticketIndex": tid, "optionId": 0})
check("招募完成", True)

# 地图生成：官服行为=仅第 1 层
d = call("/rlv2/finishEvent", {})
cur = cur_of(d)
zones = cur["map"]["zones"]
check("开局仅第1层(懒生成)", list(zones.keys()) == ["1000"], str(list(zones.keys())))
nodes = zones["1000"]["nodes"]
check("zone_1 官方13节点", len(nodes) == 13, str(len(nodes)))
gz = cur["module"]["gridZone"]
check("行动力=5(官服)", gz.get("stepRemain") == 5, str(gz.get("stepRemain")))
check("gz 仅 zone_1", list(gz["zones"].keys()) == ["zone_1"], str(list(gz["zones"].keys())))
check("needConfirmStepZero=False", gz.get("needConfirmStepZero") == False, str(gz.get("needConfirmStepZero")))
check(
    "scrap 官服初始格式",
    cur["module"]["scrap"] == {"activeVehicle": {"isWalk": True}, "inventory": {}, "limit": 10},
    json.dumps(cur["module"]["scrap"], ensure_ascii=False)[:150],
)

battle_ids = [nid for nid, n in nodes.items() if n.get("stage") and not n.get("zone_end")]
boss_id = next(nid for nid, n in nodes.items() if n.get("zone_end"))
shop_id = next(nid for nid, n in nodes.items() if n["type"] == 4096)
event_id = next(nid for nid, n in nodes.items() if n["type"] == 32)
check(
    "官方节点齐备(3战斗+Boss+商店+事件)",
    len(battle_ids) == 3 and shop_id and event_id and boss_id,
    f"battles={battle_ids} boss={boss_id} shop={shop_id} event={event_id}",
)

cur_node = "1"
scrap_seen = False


def fight(target):
    """打一场战斗：移动→开战→(官服字段断言)→结算→领奖→收尾，返回 scrap 是否掉落"""
    global cur_node, scrap_seen
    call("/rlv2/gridZone/moveTo", {"route": [cur_node, target]})
    d = call("/rlv2/gridZone/moveAndBattleStart", {"route": [cur_node, target]})
    pend = cur_of(d)["player"]["pending"]
    battle = pend[0]["content"]["battle"]
    check(
        "战斗字段官服格式(chestCnt=0/无diceRoll/isFailProtect)",
        pend[0]["type"] == "BATTLE"
        and battle.get("chestCnt") == 0
        and "diceRoll" not in battle
        and "isFailProtect" in battle,
        str(sorted(battle.keys())),
    )
    d = call("/rlv2/battleFinish", {"data": {"battleId": "sim"}})
    pend = cur_of(d)["player"]["pending"]
    items = pend[0]["content"]["battleReward"]["rewards"][0]["items"]
    dropped = False
    scrap_sub = next(
        (it["sub"] for it in items if str(it["id"]).startswith("rogue_6_scrap_")),
        None,
    )
    if scrap_sub is not None:
        d = call("/rlv2/chooseBattleReward", {"index": 0, "sub": scrap_sub})
        sc = cur_of(d)["module"]["scrap"]["inventory"]
        check("废品入账 module.scrap.inventory", len(sc) >= 1, str(sc)[:150])
        scrap_seen = True
        dropped = True
    else:
        call("/rlv2/chooseBattleReward", {"index": 0, "sub": 0})
    call("/rlv2/finishBattleReward", {})
    cur_node = target
    return dropped


fight(battle_ids[0])
fight(battle_ids[1])
check("两场战斗完成", True)

# 商店节点
d = call("/rlv2/gridZone/moveTo", {"route": [cur_node, shop_id]})
cur = cur_of(d)
pend = cur["player"]["pending"]
check("商店节点弹出BATTLE_SHOP", bool(pend) and pend[0]["type"] == "BATTLE_SHOP", str(pend)[:120])
if pend and pend[0]["type"] == "BATTLE_SHOP":
    shop_content = pend[0]["content"].get("battleShop") or pend[0]["content"].get("shop")
    goods = shop_content["goods"]
    check("官方定价(收藏品8锭)", any(g["priceCount"] == 8 for g in goods), str([(g["itemId"], g["priceCount"]) for g in goods])[:150])
    call("/rlv2/shopAction", {"buy": [], "recycle": [], "leave": 0})
    call("/rlv2/shopAction", {"buy": [], "recycle": [], "leave": 1})

# 事件节点（场景链：选到没有下一段为止）
d = call("/rlv2/gridZone/moveTo", {"route": [cur_node, event_id]})
cur = cur_of(d)
pend = (cur.get("player") or {}).get("pending")
check("事件节点弹出SCENE", bool(pend) and pend[0]["type"] == "SCENE", str(pend)[:150])
hops = 0
while pend and pend[0]["type"] == "SCENE" and hops < 6:
    choices = pend[0]["content"]["scene"]["choices"]
    pick = next((c for c, st in choices.items() if st == 0), next(iter(choices)))
    d = call("/rlv2/selectChoice", {"choice": pick})
    pend = (cur_of(d).get("player") or {}).get("pending")
    hops += 1
check("场景链推进完成", hops >= 1, str(hops))

# 行动力耗尽流程：连续移动至 0 → needConfirm=True → readStepZero 清标志
gz_now = None
guard = 0
while guard < 12:
    d = call("/rlv2/gridZone/moveTo", {"route": [cur_node, shop_id]})
    gz_now = cur_of(d)["module"]["gridZone"]
    if gz_now.get("stepRemain") == 0:
        break
    guard += 1
check("行动力耗尽=0", gz_now is not None and gz_now.get("stepRemain") == 0, str(gz_now))
check("needConfirmStepZero=True", gz_now.get("needConfirmStepZero") == True, str(gz_now.get("needConfirmStepZero")))
d = call("/rlv2/gridZone/readStepZero", {})
gz_now = cur_of(d)["module"]["gridZone"]
check("readStepZero 清确认标志", gz_now.get("needConfirmStepZero") == False and gz_now.get("stepRemain") == 0, str(gz_now)[:120])

# Boss（zone_end）→ 层推进：新层懒生成 + 行动力重置 + gz 登记
d = call("/rlv2/gridZone/moveTo", {"route": [cur_node, boss_id]})
d = call("/rlv2/gridZone/moveAndBattleStart", {"route": [cur_node, boss_id]})
check("Boss节点带官方关卡(ro6_c_1_c)", nodes[boss_id].get("stage") == "ro6_c_1_c", str(nodes[boss_id]))
call("/rlv2/battleFinish", {"data": {"battleId": "sim"}})
call("/rlv2/chooseBattleReward", {"index": 0, "sub": 0})
d = call("/rlv2/finishBattleReward", {})
cur = cur_of(d)
gz_now = cur["module"]["gridZone"]
check("层推进:zone_2 落盘", "1001" in cur["map"]["zones"], str(list(cur["map"]["zones"].keys())))
check("层推进:gz 登记 zone_2", "zone_2" in gz_now["zones"], str(list(gz_now["zones"].keys())))
check("层推进:行动力重置=5", gz_now.get("stepRemain") == 5, str(gz_now.get("stepRemain")))
check("层推进:zone_2 官方20节点", len(cur["map"]["zones"]["1001"]["nodes"]) == 20, str(len(cur["map"]["zones"]["1001"]["nodes"])))

call("/rlv2/giveUpGame", {})
n_fail = sum(1 for ok, _, _ in results if not ok)
print(f"\n===== {len(results) - n_fail}/{len(results)} passed =====")
raise SystemExit(1 if n_fail else 0)
