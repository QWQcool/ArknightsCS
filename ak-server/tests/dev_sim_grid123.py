# -*- coding: utf-8 -*-
# OpenBachelorS Roguelike Enhanced 测试脚本（需私服运行于 31416 端口）
"""rogue_1/2/3 官方网格流程模拟（参数化主题）"""
import json
import sys
import time

import requests

BASE = "http://127.0.0.1:31416"
THEME = sys.argv[1] if len(sys.argv) > 1 else "rogue_1"
EXPECT_NODES = {"rogue_1": 7, "rogue_2": 7, "rogue_3": 9}[THEME]

s = requests.Session()
s.headers["secret"] = f"simold_{int(time.time())}"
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


d = call("/account/login", {"token": s.headers["secret"]})
s.headers["secret"] = d["secret"]

d = call("/rlv2/createGame", {"theme": THEME, "mode": "NORMAL", "modeGrade": 0})
call("/rlv2/chooseInitialRelic", {"select": "0"})
d = call("/rlv2/chooseInitialRecruitSet", {"select": "recruit_group_1"})
inv = d["playerDataDelta"]["modified"]["rlv2"]["current"]["inventory"]["recruit"]
check("开局3张券", len(inv) == 3, str(len(inv)))

for tid in inv:
    call("/rlv2/activeRecruitTicket", {"id": tid})
    call("/rlv2/recruitChar", {"ticketIndex": tid, "optionId": 0})
check("招募完成", True)

# 开局支援三选一（rogue_2 官服 GAME_INIT_SUPPORT）
d = call("/account/syncData", {})
_pend = ((d.get("playerDataDelta", {}).get("modified", {}).get("rlv2", {}).get("current", {}) or {}).get("player") or {}).get("pending") or []
if _pend and _pend[0]["type"] == "GAME_INIT_SUPPORT":
    _choices = _pend[0]["content"]["initSupport"]["scene"]["choices"]
    call("/rlv2/selectChoice", {"choice": next(iter(_choices))})
    check("开局支援已选择", True)

d = call("/rlv2/finishEvent", {})
cur = d["playerDataDelta"]["modified"]["rlv2"]["current"]
zones = cur["map"]["zones"]
z1 = zones["1000"]["nodes"]
check(f"zone_1 官方拓扑({EXPECT_NODES}节点)", len(z1) == EXPECT_NODES, str(len(z1)))
types = sorted(set(n["type"] for n in z1.values()))
check("含官方出口类型", (8 in types) or (4096 in types) or (256 in types), str(types))
zone_ends = [nid for nid, n in z1.items() if n.get("zone_end")]
check("出口节点带zone_end", len(zone_ends) >= 1, str(zone_ends))

# 走一个 SCENE 类节点（32 事端）
scene_target = next((nid for nid, n in z1.items() if n["type"] == 32), None)
if scene_target:
    pos = z1[scene_target]["pos"]
    d = call("/rlv2/moveTo", {"to": pos})
    cur = d["playerDataDelta"]["modified"]["rlv2"]["current"]
    pend = (cur.get("player") or {}).get("pending") or []
    n_scenes = 0
    while pend and pend[0]["type"] == "SCENE" and n_scenes < 4:
        choices = pend[0]["content"]["scene"]["choices"]
        leave = next((c for c, st in choices.items() if st == 0), next(iter(choices)))
        d = call("/rlv2/selectChoice", {"choice": leave})
        cur = d["playerDataDelta"]["modified"]["rlv2"]["current"]
        pend = (cur.get("player") or {}).get("pending") or []
        n_scenes += 1
    check("事端场景可完成", n_scenes >= 1, str(n_scenes))

# 打一场战斗（入口节点 0）
pos0 = z1["0"]["pos"]
d = call("/rlv2/moveTo", {"to": pos0})
d = call("/rlv2/moveAndBattleStart", {"to": pos0, "stageId": z1["0"].get("stage", "")})
d = call("/rlv2/battleFinish", {"data": {"battleId": "sim"}})
cur = d["playerDataDelta"]["modified"]["rlv2"]["current"]
pend = (cur.get("player") or {}).get("pending") or []
check("战斗结算弹出", bool(pend) and pend[0]["type"] == "BATTLE_REWARD", str(pend)[:80])
d = call("/rlv2/chooseBattleReward", {"index": 0, "sub": 0})
d = call("/rlv2/finishBattleReward", {})

# 出口推进：走向 zone_end 节点并离开
exit_id = zone_ends[0]
exit_pos = z1[exit_id]["pos"]
d = call("/rlv2/moveTo", {"to": exit_pos})
# 若出口是商店类型先离开商店
cur = d["playerDataDelta"]["modified"]["rlv2"]["current"]
pend = (cur.get("player") or {}).get("pending") or []
if pend and pend[0]["type"] in ("SHOP", "BATTLE_SHOP"):
    d = call("/rlv2/shopAction", {"buy": [], "recycle": [], "leave": 1})
elif pend and pend[0]["type"] == "SCENE":
    choices = pend[0]["content"]["scene"]["choices"]
    leave = next((c for c, st in choices.items() if st == 0), next(iter(choices)))
    d = call("/rlv2/selectChoice", {"choice": leave})

d = call("/account/syncData", {})
d2 = call("/rlv2/gameSettle", {})
brief = d2.get("game", {}).get("brief") or {}
check("局结算返回brief", brief.get("theme") == THEME and brief.get("over") == True, str(brief)[:100])

call("/rlv2/giveUpGame", {})
n_fail = sum(1 for ok, _, _ in results if not ok)
print(f"\n===== {len(results) - n_fail}/{len(results)} passed =====")
raise SystemExit(1 if n_fail else 0)
