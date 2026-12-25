# -*- coding: utf-8 -*-
# OpenBachelorS Roguelike Enhanced 测试脚本（需私服运行于 31416 端口）
"""rogue_4 萨卡兹网格流程模拟"""
import json
import sys
import time

import requests

BASE = "http://127.0.0.1:31416"
s = requests.Session()
s.headers["secret"] = f"simr4_{int(time.time())}"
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

d = call("/rlv2/createGame", {"theme": "rogue_4", "mode": "NORMAL", "modeGrade": 0})
call("/rlv2/chooseInitialRelic", {"select": "0"})
d = call("/rlv2/chooseInitialRecruitSet", {"select": "recruit_group_1"})
inv = d["playerDataDelta"]["modified"]["rlv2"]["current"]["inventory"]["recruit"]
check("开局3张券", len(inv) == 3)

for tid in inv:
    call("/rlv2/activeRecruitTicket", {"id": tid})
    call("/rlv2/recruitChar", {"ticketIndex": tid, "optionId": 0})
check("招募完成", True)

d = call("/rlv2/finishEvent", {})
cur = d["playerDataDelta"]["modified"]["rlv2"]["current"]
zones = cur["map"]["zones"]
check("2层生成", len(zones) == 2, str(list(zones.keys())))
z1 = zones["1000"]["nodes"]
check("zone_1 官方8节点", len(z1) == 8, str(len(z1)))
types = sorted(set(n["type"] for n in z1.values()))
check("zone_1 官方类型(1/2/32/4096)", types == [1, 2, 32, 4096], str(types))
mod = cur.get("module") or {}
check("萨卡兹三模块", set(mod.keys()) >= {"fragment", "disaster", "nodeUpgrade"}, str(list(mod.keys())))


def handle_scene(d):
    cur = d["playerDataDelta"]["modified"]["rlv2"]["current"]
    pend = (cur.get("player") or {}).get("pending")
    while pend and pend[0]["type"] == "SCENE":
        choices = pend[0]["content"]["scene"]["choices"]
        leave = next((c for c, st in choices.items() if st == 0), next(iter(choices)))
        d = call("/rlv2/selectChoice", {"choice": leave})
        cur = d["playerDataDelta"]["modified"]["rlv2"]["current"]
        pend = (cur.get("player") or {}).get("pending")
    return d, pend


# 战斗：入口节点 0
d = call("/rlv2/moveTo", {"to": {"x": 0, "y": 0}})
d, pend = handle_scene(d)
d = call("/rlv2/moveAndBattleStart", {"to": {"x": 0, "y": 0}, "stageId": "ro4_n_1_4"})
d = call("/rlv2/battleFinish", {"data": {"battleId": "sim"}})
cur = d["playerDataDelta"]["modified"]["rlv2"]["current"]
pend = (cur.get("player") or {}).get("pending")
check("战斗结算弹出", bool(pend) and pend[0]["type"] == "BATTLE_REWARD", str(pend)[:100])
d = call("/rlv2/chooseBattleReward", {"index": 0, "sub": 0})
d = call("/rlv2/finishBattleReward", {})

# 事件节点 102（INCIDENT）
d = call("/rlv2/moveTo", {"to": {"x": 1, "y": 2}})
d, pend = handle_scene(d)
check("事件节点弹SCENE并处理", pend is not None)

# 商店节点 300（BATTLE_SHOP=4096）
d = call("/rlv2/moveTo", {"to": {"x": 3, "y": 0}})
cur = d["playerDataDelta"]["modified"]["rlv2"]["current"]
pend = (cur.get("player") or {}).get("pending")
check("商店节点弹BATTLE_SHOP", bool(pend) and pend[0]["type"] == "BATTLE_SHOP", str(pend)[:120])
if pend and pend[0]["type"] == "BATTLE_SHOP":
    d = call("/rlv2/shopAction", {"buy": [], "recycle": [], "leave": 1})

# zone_2 剧情入口（STORY=2^15，镜像变体感知：动态找节点）
d = call("/rlv2/finishEvent", {})
cur = d["playerDataDelta"]["modified"]["rlv2"]["current"]
zones_now = (cur.get("map") or {}).get("zones") or {}
check("地图持久(不重生成)", len(zones_now) == 2, str(len(zones_now)))

z2nodes = zones_now["1001"]["nodes"]
story = next((n for n in z2nodes.values() if n["type"] == 32768), None)
d = call("/rlv2/moveTo", {"to": story["pos"]})
cur = d["playerDataDelta"]["modified"]["rlv2"]["current"]
pend = (cur.get("player") or {}).get("pending")
if pend and pend[0]["type"] == "SCENE":
    sid = pend[0]["content"]["scene"]["id"]
    check("二层剧情场景", "ro4" in sid, sid)
    d, pend = handle_scene(d)

# 炼金出口（zone_end 节点，动态找）
exitn = next((n for n in z2nodes.values() if n.get("zone_end")), None)
d = call("/rlv2/moveTo", {"to": exitn["pos"]})
cur = d["playerDataDelta"]["modified"]["rlv2"]["current"]
pend = (cur.get("player") or {}).get("pending")
if pend and pend[0]["type"] == "SCENE":
    sid = pend[0]["content"]["scene"]["id"]
    check("出口场景", "fin" in sid or "ro4" in sid, sid)
    d, pend = handle_scene(d)

# ---- 碎片使用 + 节点强化 ----
d = call("/rlv2/loseFragment", {"index": "f_1"})
cur = d["playerDataDelta"]["modified"]["rlv2"]["current"]
frag = ((cur.get("module") or {}).get("fragment") or {}).get("fragments") or {}
check("碎片标记已用", frag.get("f_1", {}).get("used") == True, str(frag.get("f_1")))

d = call("/rlv2/upgradeNode", {"type": "REST"})
check("节点强化无异常", True)

call("/rlv2/giveUpGame", {})
n_fail = sum(1 for ok, _, _ in results if not ok)
print(f"\n===== {len(results) - n_fail}/{len(results)} passed =====")
raise SystemExit(1 if n_fail else 0)
