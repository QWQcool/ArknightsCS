import os
import json

from fastapi import APIRouter
from fastapi import Request
from fastapi import Response
import aiofiles
import orjson

from ..const.json_const import true, false, null
from ..const.filepath import CONFIG_JSON, VERSION_JSON, TMP_DIRPATH, CHARACTER_TABLE
from ..util.const_json_loader import const_json_loader
from ..util.player_data import PlayerData, player_data_decorator
from ..util.save_lock import async_player_save_lock
from ..util.mail_helper import get_player_mailbox
from ..util.faketime import faketime
from ..util.log_helper import IS_DEBUG

router = APIRouter()


@router.post("/account/login")
async def account_login(request: Request):
    request_json = await request.json()
    token = request_json["token"]

    response = {
        "result": 0,
        "uid": "123456789",
        "secret": token,
        "serviceLicenseVersion": 0,
        "majorVersion": "354",
    }

    return response


@router.post("/account/syncData")
async def account_syncData(request: Request):
    save_key = PlayerData.resolve_save_key(request=request)
    async with async_player_save_lock(save_key):
        player_data = await PlayerData.create(request=request)

        t = int(faketime())
        player_data["status"]["lastRefreshTs"] = t

        battle_replay_lst = (
            await player_data.battle_replay_manager.get_battle_replay_lst()
        )
        stages = player_data["dungeon"]["stages"]
        for stage_id in battle_replay_lst:
            if stage_id in stages:
                stages[stage_id]["hasBattleReplay"] = 1

        mail_json_obj, pending_mail_set = get_player_mailbox(player_data)
        player_data["pushFlags"]["hasGifts"] = int(bool(pending_mail_set))

        delta_response = player_data.build_delta_response()
        await player_data.save()

        player_data_json_obj = player_data.copy()

    # Respect runtime include_special_ops_in_box toggle (allows hiding 30 mode-only
    # isNotObtainable operators from the normal box while keeping them available for rlv2/GM)
    if not const_json_loader[CONFIG_JSON].get("include_special_ops_in_box", True):
        character_table = const_json_loader[CHARACTER_TABLE]
        troop_chars = player_data_json_obj.get("troop", {}).get("chars")
        if isinstance(troop_chars, dict):
            player_data_json_obj["troop"]["chars"] = {
                k: v
                for k, v in troop_chars.items()
                if not (
                    v.get("charId") in character_table
                    and character_table[v["charId"]]["isNotObtainable"]
                )
            }

    if IS_DEBUG:
        os.makedirs(TMP_DIRPATH, exist_ok=True)
        async with aiofiles.open(
            os.path.join(TMP_DIRPATH, "player_data.json"), "w", encoding="utf-8"
        ) as f:
            await f.write(
                json.dumps(player_data_json_obj, ensure_ascii=False, indent=4)
            )

    response = {
        "result": 0,
        "ts": t,
        "user": player_data_json_obj,
        "playerDataDelta": {"modified": {}, "deleted": {}},
    }
    return Response(content=orjson.dumps(response), media_type="application/json")


@router.post("/account/syncStatus")
@player_data_decorator
async def account_syncStatus(player_data, request: Request):
    request_json = await request.json()
    response = {"result": {}}
    return response


@router.post("/account/syncPushMessage")
@player_data_decorator
async def account_syncPushMessage(player_data, request: Request):
    request_json = await request.json()
    response = {}
    return response
