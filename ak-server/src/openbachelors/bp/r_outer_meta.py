# -*- coding: utf-8 -*-
"""rogue 跨局元数据模板（结构按官服 wire：rlv2.outer.<theme>.buff / .bank）。

默认全零/全空——各主题天赋树（outbuff 解锁表）与跨局银行按需自行填充。
字段结构参考 ROGUELIKE_NOTES.md「天赋树 + 跨局银行接入」一节。
"""

import json

RLV2_OUTER_META = json.loads(
    r"""
{"buffs":{"rogue_1":{"pointOwned":0,"pointCost":0,"score":0,"unlocked":{}},"rogue_2":{"pointOwned":0,"pointCost":0,"score":0,"unlocked":{}},"rogue_3":{"pointOwned":0,"pointCost":0,"score":0,"unlocked":{}},"rogue_4":{"pointOwned":0,"pointCost":0,"score":0,"unlocked":{}},"rogue_5":{"pointOwned":0,"pointCost":0,"score":0,"unlocked":{}},"rogue_6":{"pointOwned":0,"pointCost":0,"score":0,"unlocked":{}}},"banks":{"rogue_1":{"show":true,"current":0,"record":0,"reward":{}},"rogue_2":{"show":true,"current":0,"record":0,"reward":{}},"rogue_3":{"show":true,"current":0,"record":0,"reward":{}},"rogue_4":{"show":true,"current":0,"record":0,"reward":{}},"rogue_5":{"show":true,"current":0,"record":0,"reward":{}},"rogue_6":{"show":true,"current":0,"record":0,"reward":{}}}}
    """
)
