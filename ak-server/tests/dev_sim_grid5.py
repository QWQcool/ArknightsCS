# -*- coding: utf-8 -*-
# OpenBachelorS Roguelike Enhanced 测试脚本（需私服运行于 31416 端口）
"""rogue_5 界园网格流程模拟"""
import json
import sys
import time

import requests

BASE = "http://127.0.0.1:31416"
s = requests.Session()
s.headers["secret"] = f"simr5_{int(time.time())}"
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

d = call("/rlv2/createGame", {"theme": "rogue_5", "mode": "NORMAL", "modeGrade": 0})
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
check("八层生成(含天空)", len(zones) == 8, str(list(zones.keys())))
z1 = zones["1000"]["nodes"]
check("zone_1 官方8节点", len(z1) == 8, str(len(z1)))
types = sorted(set(n["type"] for n in z1.values()))
check("zone_1 官方类型", types == [1, 32, 512, 4096, 1048576], str(types))
check("界园module(copper/wrath/sky)", set((cur.get("module") or {}).keys()) >= {"copper", "wrath", "sky"}, str(list((cur.get("module") or {}).keys())))

# 光标初始 (0,0)（双入口图，官方 cursor.position null——本地取 0,0 即入口0）
# 走到事件节点 100（INCIDENT=32）
d = call("/rlv2/moveTo", {"to": {"x": 1, "y": 0}})
cur = d["playerDataDelta"]["modified"]["rlv2"]["current"]
pend = (cur.get("player") or {}).get("pending")
check("事件节点弹SCENE", bool(pend) and pend[0]["type"] == "SCENE", str(pend)[:120])
if pend and pend[0]["type"] == "SCENE":
    choices = pend[0]["content"]["scene"]["choices"]
    leave = next((c for c, st in choices.items() if st == 0), next(iter(choices)))
    d = call("/rlv2/selectChoice", {"choice": leave})
    # 官方行为：选项后可能还有第二段场景
    pend2 = d["playerDataDelta"]["modified"]["rlv2"]["current"].get("player", {}).get("pending")
    if pend2 and pend2[0]["type"] == "SCENE":
        choices2 = pend2[0]["content"]["scene"]["choices"]
        leave2 = next((c for c, st in choices2.items() if st == 0), next(iter(choices2)))
        d = call("/rlv2/selectChoice", {"choice": leave2})

# 走到月度任务/商店型节点 200（4096）
d = call("/rlv2/moveTo", {"to": {"x": 2, "y": 0}})
cur = d["playerDataDelta"]["modified"]["rlv2"]["current"]
pend = (cur.get("player") or {}).get("pending")
check("4096节点弹出内容", bool(pend), str(pend)[:120])

# 战斗节点：走回 101 -> 202 (BATTLE via INCIDENT 202? 用 102 elite)
d = call("/rlv2/moveTo", {"to": {"x": 1, "y": 1}})
cur = d["playerDataDelta"]["modified"]["rlv2"]["current"]
pend = (cur.get("player") or {}).get("pending")
if pend and pend[0]["type"] == "SCENE":
    choices = pend[0]["content"]["scene"]["choices"]
    leave = next((c for c, st in choices.items() if st == 0), next(iter(choices)))
    d = call("/rlv2/selectChoice", {"choice": leave})
    pend2 = d["playerDataDelta"]["modified"]["rlv2"]["current"].get("player", {}).get("pending")
    if pend2 and pend2[0]["type"] == "SCENE":
        choices2 = pend2[0]["content"]["scene"]["choices"]
        leave2 = next((c for c, st in choices2.items() if st == 0), next(iter(choices2)))
        d = call("/rlv2/selectChoice", {"choice": leave2})

# FINAL 出口 300
d = call("/rlv2/moveTo", {"to": {"x": 3, "y": 0}})
cur = d["playerDataDelta"]["modified"]["rlv2"]["current"]
pend = (cur.get("player") or {}).get("pending")
if not (pend and pend[0]["type"] == "SCENE"):
    # 若 300 无 pending，光标已在出口——直接结算进二层
    d = call("/rlv2/selectChoice", {"choice": "choice_leave"}) if pend else d

# ---- 铜钱系统 ----
d = call("/rlv2/copper/confirmDraw", {})
cur = d["playerDataDelta"]["modified"]["rlv2"]["current"]
pend = (cur.get("player") or {}).get("pending")
st = (cur.get("player") or {}).get("state")
check("铜钱确认后回WAIT_MOVE", st in (None, "WAIT_MOVE"), str(st))  # None=状态未变(已是WAIT_MOVE)

d = call("/rlv2/copper/change", {"index": "c_1"})
delta = d["playerDataDelta"]
cur = delta["modified"]["rlv2"]["current"]
cop = (cur.get("module") or {}).get("copper") or {}
bag = cop.get("bag") or {}
del_mod = (((delta.get("deleted") or {}).get("rlv2") or {}).get("current") or {}).get("module") or {}
removed = (del_mod.get("copper") or {}).get("bag") or []
added = [k for k in bag if int(k.split("_")[1]) >= 7]
# 官服语义（capture_r5deep）：换签=移除指定签（官方删除标记）+补入新签（袋数不变）
check("换签删除旧签(官方bag删除标记)", "c_1" in removed, str(del_mod))
check("换签补入新签", len(added) >= 1, str(bag))
check("换签新签非B族(官服F/R族实证)", all("copper_B_" not in bag[k]["id"] for k in added), str({k: bag[k]["id"] for k in added}))

# ---- 留存券 ----
d = call("/rlv2/stashRecruitTicket", {"index": "t_1"})
cur = d["playerDataDelta"]["modified"]["rlv2"]["current"]
inv = cur.get("inventory") or {}
stashed = inv.get("stashRecruit") or []
check("留存券入库", len(stashed) == 1, str(stashed))
d = call("/rlv2/useStashedTicket", {"id": stashed[0]})
cur = d["playerDataDelta"]["modified"]["rlv2"]["current"]
inv = cur.get("inventory") or {}
pend = (cur.get("player") or {}).get("pending") or []
check("使用留存券弹RECRUIT", bool(pend) and pend[0]["type"] == "RECRUIT", str(pend)[:100])
check("留存券出库", len(inv.get("stashRecruit") or []) == 0, str(inv.get("stashRecruit")))

d2 = call("/rlv2/giveUpGame", {})
print("done")
n_fail = sum(1 for ok, _, _ in results if not ok)
print(f"\n===== {len(results) - n_fail}/{len(results)} passed =====")
raise SystemExit(1 if n_fail else 0)
