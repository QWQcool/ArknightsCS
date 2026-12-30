#!/usr/bin/env python3
"""Offline Arknights PC client symbol sentinel (Direction D-1).

Verifies native PE exports (Qt5Core.dll, Qt5Network.dll, libcurl.dll),
reports hgdownloadsdk.dll patch/backup status, and parses IL2CPP
global-metadata.dat (v24-v31, including Arknights v2.8.01 extended 92-byte
v29 TypeDefinitions) purely in Python to check every class, nested type,
method, and parameterCount used by:
  - qt_net_hook.cpp (Qt5/libcurl)
  - net_redirect.cpp
  - illust_fallback.cpp
  - battle_trainer.cpp

Run with: ak-server\\.venv\\Scripts\\python.exe scripts\\verify-client-symbols.py
"""
from __future__ import annotations

import argparse
import difflib
import json
import re
import struct
import sys
from dataclasses import asdict, dataclass, field
from pathlib import Path
from typing import Any, Optional

try:
    import lief  # type: ignore[import-untyped]
except ImportError as exc:  # pragma: no cover - runtime guard
    lief = None  # type: ignore[assignment]
    _LIEF_IMPORT_ERROR = exc
else:
    _LIEF_IMPORT_ERROR = None

METADATA_SANITY = 0xFAB11BAF
MIN_SUPPORTED_VERSION = 24
MAX_SUPPORTED_VERSION = 31

# ---------------------------------------------------------------------------
# Expected native PE exports (from ak-native/src/bootstrap/qt_net_hook.cpp)
# ---------------------------------------------------------------------------
NATIVE_EXPORTS: list[dict[str, Any]] = [
    {
        "dll": "Qt5Core.dll",
        "symbol": "?toString@QUrl@@QEBA?AVQString@@V?$QUrlTwoFlags@W4UrlFormattingOption@QUrl@@W4ComponentFormattingOption@2@@@@Z",
        "label": "QUrl::toString",
        "required": True,
    },
    {
        "dll": "Qt5Core.dll",
        "symbol": "?toUtf8@QString@@QEGBA?AVQByteArray@@XZ",
        "fallbacks": ["?toUtf8@QString@@QEBA?AVQByteArray@@XZ"],
        "label": "QString::toUtf8",
        "required": True,
    },
    {
        "dll": "Qt5Core.dll",
        "symbol": "?constData@QByteArray@@QEBAPEBDXZ",
        "label": "QByteArray::constData",
        "required": True,
    },
    {
        "dll": "Qt5Core.dll",
        "symbol": "?fromUtf8@QString@@SA?AV1@PEBDH@Z",
        "label": "QString::fromUtf8",
        "required": True,
    },
    {
        "dll": "Qt5Core.dll",
        "symbol": "??0QUrl@@QEAA@AEBVQString@@W4ParsingMode@0@@Z",
        "label": "QUrl::QUrl(QString, ParsingMode)",
        "required": True,
    },
    {
        "dll": "Qt5Core.dll",
        "symbol": "??1QUrl@@QEAA@XZ",
        "label": "QUrl::~QUrl",
        "required": True,
    },
    {
        "dll": "Qt5Core.dll",
        "symbol": "??1QString@@QEAA@XZ",
        "label": "QString::~QString",
        "required": True,
    },
    {
        "dll": "Qt5Core.dll",
        "symbol": "??1QByteArray@@QEAA@XZ",
        "label": "QByteArray::~QByteArray",
        "required": True,
    },
    {
        "dll": "Qt5Network.dll",
        "symbol": "??0QNetworkRequest@@QEAA@AEBV0@@Z",
        "label": "QNetworkRequest::QNetworkRequest(copy)",
        "required": True,
    },
    {
        "dll": "Qt5Network.dll",
        "symbol": "??1QNetworkRequest@@QEAA@XZ",
        "label": "QNetworkRequest::~QNetworkRequest",
        "required": True,
    },
    {
        "dll": "Qt5Network.dll",
        "symbol": "?url@QNetworkRequest@@QEBA?AVQUrl@@XZ",
        "label": "QNetworkRequest::url",
        "required": True,
    },
    {
        "dll": "Qt5Network.dll",
        "symbol": "?setUrl@QNetworkRequest@@QEAAXAEBVQUrl@@@Z",
        "label": "QNetworkRequest::setUrl",
        "required": True,
    },
    {
        "dll": "Qt5Network.dll",
        "symbol": "?createRequest@QNetworkAccessManager@@MEAAPEAVQNetworkReply@@W4Operation@1@AEBVQNetworkRequest@@PEAVQIODevice@@@Z",
        "label": "QNetworkAccessManager::createRequest",
        "required": True,
    },
    {
        "dll": "Qt5Network.dll",
        "symbol": "?setPeerVerifyMode@QSslConfiguration@@QEAAXW4PeerVerifyMode@QSslSocket@@@Z",
        "label": "QSslConfiguration::setPeerVerifyMode",
        "required": True,
    },
    {
        "dll": "libcurl.dll",
        "symbol": "curl_easy_setopt",
        "label": "curl_easy_setopt",
        "required": True,
    },
]

# ---------------------------------------------------------------------------
# Expected IL2CPP targets extracted from ak-native/src/mod/*.cpp
#   class_name uses '+' for nested types (e.g. Deck+Card)
#   method=None checks class presence only
#   argc=None accepts any parameter count
# ---------------------------------------------------------------------------
IL2CPP_SPECS: dict[str, list[dict[str, Any]]] = {
    "net_redirect": [
        {
            "class": "UnityEngine.Networking.UnityWebRequest",
            "method": "InternalSetUrl",
            "argc": 1,
            "fallbacks": [("UnityEngine.Networking.UnityWebRequest", "set_url", 1)],
            "role": "hook",
            "required": True,
        },
        {
            "class": "UnityEngine.Networking.UnityWebRequest",
            "method": "Get",
            "argc": 1,
            "role": "hook",
            "required": True,
        },
        {
            "class": "UnityEngine.Networking.UnityWebRequest",
            "method": ".ctor",
            "argc": 2,
            "role": "hook",
            "required": True,
        },
        {
            "class": "Torappu.Network.Certificate.CertificateHandlerFactory+BouncyCastleCertVerifyer",
            "method": "IsValid",
            "argc": 2,
            "role": "hook",
            "required": True,
        },
        {
            "class": "Torappu.Network.Certificate.TorappuInlandCertValidator",
            "method": "CheckIfCertValid",
            "argc": 1,
            "role": "hook",
            "required": True,
        },
        {
            "class": "Torappu.Network.Certificate.CertificateHandlerFactory",
            "method": "CheckDomainProtected",
            "argc": 1,
            "role": "hook",
            "required": True,
        },
        {
            "class": "Torappu.CryptUtils",
            "method": "VerifySignMD5RSA",
            "argc": 3,
            "role": "hook",
            "required": True,
        },
        {
            "class": "System.Security.Cryptography.RSACryptoServiceProvider",
            "method": "VerifyHash",
            "argc": 3,
            "role": "hook",
            "required": True,
        },
    ],
    "illust_fallback": [
        {
            "class": "Torappu.Resource.AB.ABResourceManager",
            "method": "Load",
            "argc": 1,
            "role": "hook",
            "required": True,
        },
        {
            "class": "Torappu.Resource.AB.ABResourceManager",
            "method": "CheckExists",
            "argc": 1,
            "role": "helper",
            "required": True,
        },
        {
            "class": "Torappu.UI.UICharacterIllustLoader",
            "method": "ControllerOnlyLoadChrIllust",
            "argc": 2,
            "role": "hook",
            "required": True,
        },
        {
            "class": "Torappu.CharUISkinStruct",
            "method": None,
            "argc": None,
            "role": "class",
            "required": True,
        },
        {
            "class": "System.Byte",
            "method": None,
            "argc": None,
            "role": "class",
            "required": True,
        },
        {
            "class": "UnityEngine.Texture2D",
            "method": ".ctor",
            "argc": 2,
            "role": "helper",
            "required": True,
        },
        {
            "class": "UnityEngine.Texture2D",
            "method": "get_width",
            "argc": 0,
            "role": "helper",
            "required": True,
        },
        {
            "class": "UnityEngine.Texture2D",
            "method": "get_height",
            "argc": 0,
            "role": "helper",
            "required": True,
        },
        {
            "class": "UnityEngine.ImageConversion",
            "method": "LoadImage",
            "argc": 3,
            "role": "helper",
            "required": True,
        },
        {
            "class": "UnityEngine.Sprite",
            "method": "Create",
            "argc": 4,
            "fallbacks": [("UnityEngine.Sprite", "CreateSprite_Injected", 8)],
            "role": "helper",
            "required": True,
        },
        {
            "class": "UnityEngine.Sprite",
            "method": "CreateSprite_Injected",
            "argc": 8,
            "role": "helper_fallback",
            "required": False,
        },
        {
            "class": "UnityEngine.UI.Image",
            "method": "set_sprite",
            "argc": 1,
            "role": "helper",
            "required": True,
        },
        {
            "class": "UnityEngine.UI.Image",
            "method": "set_material",
            "argc": 1,
            "role": "helper",
            "required": False,
        },
        {
            "class": "UnityEngine.UI.Image",
            "method": "set_preserveAspect",
            "argc": 1,
            "role": "helper",
            "required": False,
        },
    ],
    "battle_trainer": [
        # Reflection helper classes & methods
        {"class": "Torappu.FP", "method": "FromFloat", "argc": 1, "role": "helper", "required": True},
        {"class": "Torappu.Battle.BattleController", "method": "get_unitManager", "argc": 0, "role": "helper", "required": True},
        {"class": "Torappu.Battle.BattleController", "method": "get_isPaused", "argc": 0, "role": "helper", "required": True},
        {"class": "Torappu.Battle.BattleController", "method": "get_isFinished", "argc": 0, "role": "helper", "required": True},
        {"class": "Torappu.Battle.BattleController", "method": "MarkAlwaysWinWhenFinish", "argc": 1, "role": "helper", "required": True},
        {"class": "Torappu.Battle.BattleController", "method": "FinishGame", "argc": 3, "role": "helper", "required": True},
        {"class": "Torappu.Battle.BattleController", "method": "set_timeScale", "argc": 1, "role": "helper+hook", "required": True},
        {"class": "Torappu.Battle.UnitManager", "method": "get_enemies", "argc": 0, "role": "helper", "required": True},
        {"class": "Torappu.Battle.UnitManager", "method": "get_enemyCnt", "argc": 0, "role": "helper", "required": True},
        {"class": "Torappu.Battle.UnitManager", "method": "get_characters", "argc": 0, "role": "helper", "required": True},
        {"class": "Torappu.Battle.BObject", "method": "get_side", "argc": 0, "role": "helper", "required": True},
        {"class": "Torappu.Battle.Entity", "method": "get_isAlive", "argc": 0, "role": "helper", "required": True},
        {"class": "Torappu.Battle.Entity", "method": "SetHpInternal", "argc": 4, "role": "helper", "required": True},
        {"class": "Torappu.Battle.Entity", "method": "OnHpZero", "argc": 2, "role": "helper", "required": True},
        {"class": "Torappu.Battle.Entity", "method": "FinishMe", "argc": 1, "role": "helper", "required": True},
        {"class": "Torappu.Battle.Character", "method": "get_skill", "argc": 0, "role": "helper", "required": True},
        {"class": "Torappu.Battle.Character", "method": "get_isInSkillState", "argc": 0, "role": "helper", "required": True},
        {"class": "Torappu.Battle.Character", "method": "TriggerAutoSkill", "argc": 0, "role": "helper", "required": True},
        {"class": "Torappu.Battle.BasicSkill", "method": "get_spEnough", "argc": 0, "role": "helper+hook", "required": True},
        {"class": "Torappu.Battle.Modifier", "method": "get_isDamage", "argc": 0, "role": "helper", "required": True},
        {"class": "Torappu.Battle.Modifier", "method": "get_isElementDamage", "argc": 0, "role": "helper", "required": True},
        {"class": "Torappu.Battle.Modifier", "method": "get_value", "argc": 0, "role": "helper", "required": True},
        {"class": "Torappu.Battle.Modifier", "method": "set_value", "argc": 1, "role": "helper", "required": True},
        {"class": "Torappu.Battle.TargetSelector", "method": "get_owner", "argc": 0, "role": "helper", "required": True},
        # Hooked methods
        {"class": "Torappu.Battle.BattleController", "method": "FixedUpdate", "argc": 0, "role": "hook", "required": True},
        {"class": "Torappu.Battle.BattleController", "method": "Update", "argc": 0, "role": "hook", "required": True},
        {"class": "Torappu.Battle.BattleController", "method": "_DoFinishGame", "argc": 2, "role": "hook", "required": True},
        {"class": "Torappu.Battle.BattleController", "method": "GetRemainingAvailableCharacterCnt", "argc": 1, "role": "hook", "required": True},
        {"class": "Torappu.Battle.BattleController", "method": "get_disableDragCard", "argc": 0, "role": "hook", "required": True},
        {"class": "Torappu.Battle.BattleController", "method": "get_disableDragCardForced", "argc": 0, "role": "hook", "required": True},
        {"class": "Torappu.Battle.BattleCostManager", "method": "IsCostEnough", "argc": 2, "role": "hook", "required": True},
        {"class": "Torappu.Battle.Deck+Card", "method": "get_cost", "argc": 0, "role": "hook", "required": True},
        {"class": "Torappu.Battle.Deck+TokenCard", "method": "get_cost", "argc": 0, "role": "hook", "required": True},
        {"class": "Torappu.Battle.Deck+Card", "method": "get_dontOccupyDeployCnt", "argc": 0, "role": "hook", "required": True},
        {"class": "Torappu.Battle.Deck+Card", "method": "get_dontOccupyMaxDeployCnt", "argc": 0, "role": "hook", "required": True},
        {"class": "Torappu.Battle.Deck+Card", "method": "get_respawnRemainingTime", "argc": 0, "role": "hook", "required": True},
        {"class": "Torappu.Battle.Deck+Card", "method": "get_respawnValid", "argc": 0, "role": "hook", "required": True},
        {"class": "Torappu.Battle.Deck+Card", "method": "get_state", "argc": 0, "role": "hook", "required": True},
        {"class": "Torappu.Battle.Deck+Card", "method": "get_isAvailable", "argc": 0, "role": "hook", "required": True},
        {"class": "Torappu.Battle.Deck+Card", "method": "get_isMaxDeployed", "argc": 0, "role": "hook", "required": True},
        {"class": "Torappu.Battle.Deck+Card", "method": "get_remainingCnt", "argc": 0, "role": "hook", "required": True},
        {"class": "Torappu.Battle.Deck+TokenCard", "method": "get_isMaxDeployed", "argc": 0, "role": "hook", "required": True},
        {"class": "Torappu.Battle.Deck+TokenCard", "method": "get_readyToSpawn", "argc": 0, "role": "hook", "required": True},
        {"class": "Torappu.Battle.Deck+TokenCard", "method": "get_cardPolicy", "argc": 0, "role": "hook", "required": True},
        {"class": "Torappu.Battle.Tile", "method": "get_buildableType", "argc": 0, "role": "hook", "required": True},
        {"class": "Torappu.Battle.Tile", "method": "CheckBuildable", "argc": 2, "role": "hook", "required": True},
        {"class": "Torappu.Battle.Tile", "method": "CheckExtraBuildable", "argc": 1, "role": "hook", "required": True},
        {"class": "Torappu.Battle.Entity", "method": "get_sp", "argc": 0, "role": "hook", "required": True},
        {"class": "Torappu.Battle.BasicSkill", "method": "get_canCastWithNoSp", "argc": 0, "role": "hook", "required": True},
        {"class": "Torappu.Battle.BasicSkill", "method": "get_spCostZero", "argc": 0, "role": "hook", "required": True},
        {"class": "Torappu.Battle.BasicSkill", "method": "get_availableCnt", "argc": 0, "role": "hook", "required": True},
        {"class": "Torappu.Battle.BasicSkill", "method": "get_isUsedUp", "argc": 0, "role": "hook", "required": True},
        {"class": "Torappu.Battle.BasicSkill", "method": "ReduceSp", "argc": 1, "role": "hook", "required": True},
        {"class": "Torappu.Battle.BasicSkill", "method": "IsAutoSkillTriggerable", "argc": 1, "role": "hook", "required": True},
        {"class": "Torappu.Battle.Character", "method": "get_withdrawable", "argc": 0, "role": "hook", "required": True},
        {"class": "Torappu.Battle.Character", "method": "get_manuallyWithdrawable", "argc": 0, "role": "hook", "required": True},
        {"class": "Torappu.Battle.Trap", "method": "get_withdrawable", "argc": 0, "role": "hook", "required": True},
        {"class": "Torappu.Battle.CastSkillWithLimitTimes", "method": "ConsumeEventCount", "argc": 2, "role": "hook", "required": True},
        {"class": "Torappu.Battle.Abilities.AbilityEventCounter", "method": "get_maxCount", "argc": 0, "role": "hook", "required": True},
        {"class": "Torappu.Battle.Entity", "method": "ApplyModifier", "argc": 2, "role": "hook", "required": True},
        {"class": "Torappu.Battle.Entity", "method": "get_isHealFree", "argc": 0, "role": "hook", "required": True},
        {"class": "Torappu.Battle.Entity", "method": "get_canRecoverHp", "argc": 0, "role": "hook", "required": True},
        {"class": "Torappu.Battle.TargetSelector", "method": "get_ignoreHitRange", "argc": 0, "role": "hook", "required": True},
        {"class": "Torappu.Battle.TargetSelector", "method": "get_ignoreMapLayer", "argc": 0, "role": "hook", "required": True},
        {"class": "Torappu.Battle.TargetSelector", "method": "get_forceIgnoreCamouflage", "argc": 0, "role": "hook", "required": True},
        {"class": "Torappu.Battle.AdvancedSelector", "method": "get_targetMotion", "argc": 0, "role": "hook", "required": True},
        {"class": "Torappu.Battle.AdvancedSelector", "method": "get_maxTargetNum", "argc": 0, "role": "hook", "required": True},
        {"class": "Torappu.Battle.BattleUtil", "method": "LimitMaxNumToBlockCnt", "argc": 3, "role": "hook", "required": True},
        {"class": "Torappu.Battle.ViewRangeFogManager", "method": "MarkNotInView", "argc": 1, "role": "hook", "required": True},
    ],
    "studio_s1": [
        # Live stat injection & battle report telemetry (ArknightsCS Studio S1)
        {"class": "Torappu.Battle.Attributes", "method": "GetRawValue", "argc": 1, "role": "helper", "required": True},
        {"class": "Torappu.Battle.Attributes", "method": "GetValue", "argc": 1, "role": "helper", "required": True},
        {"class": "Torappu.Battle.Attributes", "method": "OverwriteRawData", "argc": 3, "role": "helper", "required": True},
        {"class": "Torappu.Battle.Attributes", "method": "AddModifierToSingleAttribute", "argc": 2, "role": "helper", "required": True},
        {"class": "Torappu.Battle.Attributes", "method": "MarkAttributeDirty", "argc": 1, "role": "helper", "required": True},
        {"class": "Torappu.Battle.Modifier", "method": "get_source", "argc": 0, "role": "helper", "required": True},
        {"class": "Torappu.Battle.Modifier", "method": "get_originalSource", "argc": 0, "role": "helper", "required": True},
        {"class": "Torappu.Battle.Modifier", "method": "get_target", "argc": 0, "role": "helper", "required": True},
        {"class": "Torappu.Battle.Modifier", "method": "get_finalDelta", "argc": 0, "role": "helper", "required": True},
        {"class": "Torappu.Battle.Modifier", "method": "get_isCancelled", "argc": 0, "role": "helper", "required": True},
        {"class": "Torappu.Battle.Modifier", "method": "get_isHeal", "argc": 0, "role": "helper", "required": True},
        {"class": "Torappu.Battle.Modifier", "method": "get_isElementHeal", "argc": 0, "role": "helper", "required": True},
        {"class": "Torappu.Battle.Modifier", "method": "get_damageType", "argc": 0, "role": "helper", "required": True},
        {"class": "Torappu.Battle.Character", "method": "get_characterId", "argc": 0, "role": "helper", "required": True},
        {"class": "Torappu.Battle.Character", "method": "get_isPlayerCharacter", "argc": 0, "role": "helper", "required": True},
        {"class": "Torappu.Battle.Character", "method": "get_isToken", "argc": 0, "role": "helper", "required": True},
        {"class": "Torappu.Battle.Character", "method": "get_data", "argc": 0, "role": "helper", "required": True},
        {"class": "Torappu.Battle.Character", "method": "get_createdTime", "argc": 0, "role": "helper", "required": True},
        {"class": "Torappu.Battle.Token", "method": "get_isEnemySideToken", "argc": 0, "role": "helper", "required": True},
        {"class": "Torappu.Battle.Unit", "method": "FetchHost", "argc": 0, "role": "helper", "required": True},
        {"class": "Torappu.Battle.BObject", "method": "get_instanceUid", "argc": 0, "role": "helper", "required": True},
        {"class": "Torappu.Battle.Entity", "method": "get_id", "argc": 0, "role": "helper", "required": True},
        {"class": "Torappu.Battle.Entity", "method": "get_hp", "argc": 0, "role": "helper", "required": True},
        {"class": "Torappu.Battle.Entity", "method": "get_maxHp", "argc": 0, "role": "helper", "required": True},
        {"class": "Torappu.Battle.Entity", "method": "get_attributes", "argc": 0, "role": "helper", "required": True},
        {"class": "Torappu.Battle.Enemy", "method": "get_data", "argc": 0, "role": "helper", "required": True},
        {"class": "Torappu.Battle.Enemy", "method": "get_isBoss", "argc": 0, "role": "helper", "required": True},
        {"class": "Torappu.Battle.BattleController", "method": "OnUnitBorn", "argc": 1, "role": "hook", "required": True},
        {"class": "Torappu.Battle.BattleController", "method": "OnCharacterFinished", "argc": 2, "role": "hook", "required": True},
        {"class": "Torappu.Battle.BattleController", "method": "get_fixedPlayTime", "argc": 0, "role": "helper", "required": True},
        {"class": "Torappu.Battle.BattleController", "method": "get_fixedFrameCnt", "argc": 0, "role": "helper", "required": True},
        {"class": "Torappu.Battle.BattleController", "method": "get_isPausedOrNotPlaying", "argc": 0, "role": "helper", "required": True},
        {"class": "Torappu.Battle.BattleCharacterData", "method": None, "argc": None, "role": "class", "required": True},
        {"class": "Torappu.Battle.BattleEntityData", "method": None, "argc": None, "role": "class", "required": True},
        {"class": "Torappu.AttributeType", "method": None, "argc": None, "role": "class", "required": True},
        {"class": "Torappu.Battle.DamageType", "method": None, "argc": None, "role": "class", "required": True},
    ],
    "studio_s3": [
        # Custom roguelike choice/story scene hooks & data (ArknightsCS Studio S3, v2.8.01 verified)
        {"class": "Torappu.UI.Roguelike.RoguelikeChoiceScene", "method": "get_sceneId", "argc": 0, "role": "hook", "required": True},
        {"class": "Torappu.UI.Roguelike.RoguelikeChoiceScene", "method": "get_dialogTitle", "argc": 0, "role": "hook", "required": True},
        {"class": "Torappu.UI.Roguelike.RoguelikeChoiceScene", "method": "get_dialogContent", "argc": 0, "role": "hook", "required": True},
        {"class": "Torappu.UI.Roguelike.RoguelikeChoiceScene", "method": "get_choiceCount", "argc": 0, "role": "hook", "required": True},
        {"class": "Torappu.UI.Roguelike.RoguelikeChoiceScene", "method": "GetChoice", "argc": 1, "role": "hook", "required": True},
        {"class": "Torappu.UI.Roguelike.RoguelikeDefaultChoiceModel", "method": "get_choiceData", "argc": 0, "role": "hook", "required": True},
        {"class": "Torappu.UI.Roguelike.RoguelikeDefaultChoiceModel", "method": "get_choiceTitle", "argc": 0, "role": "hook", "required": True},
        {"class": "Torappu.UI.Roguelike.RoguelikeDefaultChoiceModel", "method": "get_choiceContent", "argc": 0, "role": "hook", "required": True},
        {"class": "Torappu.UI.Roguelike.RoguelikeDefaultChoiceModel", "method": "get_choiceHint", "argc": 0, "role": "hook", "required": True},
        {"class": "Torappu.RoguelikeChoiceSceneData", "method": None, "argc": None, "role": "class", "required": True},
        {"class": "Torappu.RoguelikeChoiceData", "method": None, "argc": None, "role": "class", "required": True},
        {"class": "Torappu.RoguelikeTopicDetail", "method": None, "argc": None, "role": "class", "required": True},
        {"class": "Torappu.CharacterData", "method": None, "argc": None, "role": "class", "required": True},
    ],
    "studio_s4_preview": [
        # Optional probe for upcoming Studio S4 choice view rendering helpers
        {"class": "Torappu.UI.Roguelike.RoguelikeChoiceView", "method": "Render", "argc": 2, "role": "helper", "required": False},
        {"class": "Torappu.UI.Roguelike.RoguelikeChoiceItemView", "method": "Setup", "argc": 4, "role": "helper", "required": False},
    ],
    "studio_s5": [
        # Custom level hot-injection via LevelUtils & JSON deserialization (ArknightsCS Studio S5, v2.8.01)
        {"class": "Torappu.Battle.LevelUtils", "method": "LoadLevel", "argc": 1, "role": "hook", "required": True},
        {"class": "Torappu.Battle.LevelUtils", "method": "ParseLevelData", "argc": 1, "role": "helper", "required": True},
        {"class": "Torappu.Battle.LevelUtils", "method": "_LoadLevelTextAsset", "argc": 2, "role": "helper", "required": True},
        {"class": "Torappu.Battle.LevelUtils", "method": "GetSceneName", "argc": 1, "role": "helper", "required": True},
        {"class": "Torappu.Battle.ResourceRouter", "method": "GetLevelDataPath", "argc": 2, "role": "helper", "required": True},
        {"class": "UnityEngine.TextAsset", "method": ".ctor", "argc": 1, "role": "helper", "required": True},
        {"class": "Newtonsoft.Json.JsonConvert", "method": "DeserializeObject", "argc": 2, "role": "helper", "required": True},
        {"class": "Torappu.LevelData", "method": None, "argc": None, "role": "class", "required": True},
        {"class": "Torappu.MapData", "method": None, "argc": None, "role": "class", "required": True},
        {"class": "Torappu.TileData", "method": None, "argc": None, "role": "class", "required": True},
        {"class": "Torappu.RouteData", "method": None, "argc": None, "role": "class", "required": True},
    ],
}


@dataclass
class CheckResult:
    group: str
    target: str
    role: str
    required: bool
    ok: bool
    detail: str = ""
    candidates: list[str] = field(default_factory=list)


@dataclass
class TypeDef:
    index: int
    name: str
    namespace: str
    byval_type_index: int
    declaring_type_index: int
    parent_index: int
    method_start: int
    method_count: int
    nested_types_start: int
    nested_type_count: int

    @property
    def full_name(self) -> str:
        return f"{self.namespace}.{self.name}" if self.namespace else self.name


@dataclass
class MethodDef:
    name: str
    declaring_type: int
    parameter_count: int
    token: int


@dataclass
class Il2CppMetadata:
    version: int
    string_offset: int
    string_size: int
    methods_offset: int
    methods_size: int
    nested_types_offset: int
    nested_types_size: int
    type_defs_offset: int
    type_defs_size: int
    method_stride: int
    typedef_layout: str
    typedef_stride: int
    data: bytes = field(repr=False)
    type_defs: list[TypeDef] = field(default_factory=list, repr=False)
    by_full_name: dict[str, list[int]] = field(default_factory=dict, repr=False)
    byval_to_td: dict[int, int] = field(default_factory=dict, repr=False)
    declaring_children: dict[int, list[int]] = field(default_factory=dict, repr=False)

    def read_cstr(self, index: int) -> str:
        if index < 0 or index >= self.string_size:
            return ""
        start = self.string_offset + index
        end = self.data.find(b"\x00", start, self.string_offset + self.string_size)
        if end == -1:
            end = self.string_offset + self.string_size
        return self.data[start:end].decode("utf-8", errors="replace")

    def get_nested_indices(self, td_idx: int) -> list[int]:
        td = self.type_defs[td_idx]
        seen: set[int] = set()
        result: list[int] = []
        if (
            self.nested_types_size >= 4
            and td.nested_types_start >= 0
            and td.nested_type_count > 0
        ):
            base = self.nested_types_offset + td.nested_types_start * 4
            end = base + td.nested_type_count * 4
            if end <= self.nested_types_offset + self.nested_types_size:
                for nt_idx in struct.unpack_from(f"<{td.nested_type_count}i", self.data, base):
                    if 0 <= nt_idx < len(self.type_defs) and nt_idx not in seen:
                        seen.add(nt_idx)
                        result.append(nt_idx)
        # Fallback: scan declaringTypeIndex -> byvalTypeIndex mapping
        for child_idx in self.declaring_children.get(td.byval_type_index, ()):
            if child_idx not in seen:
                seen.add(child_idx)
                result.append(child_idx)
        return result

    def find_type(self, spec: str) -> Optional[int]:
        parts = spec.split("+")
        candidates = self.by_full_name.get(parts[0], [])
        for root_idx in candidates:
            cur: Optional[int] = root_idx
            for sub in parts[1:]:
                next_idx = None
                for nt_idx in self.get_nested_indices(cur):
                    if self.type_defs[nt_idx].name == sub:
                        next_idx = nt_idx
                        break
                if next_idx is None:
                    cur = None
                    break
                cur = next_idx
            if cur is not None:
                return cur
        return None

    def get_methods(self, td_idx: int) -> list[MethodDef]:
        td = self.type_defs[td_idx]
        if td.method_start < 0 or td.method_count <= 0:
            return []
        out: list[MethodDef] = []
        limit = self.methods_offset + self.methods_size
        for j in range(td.method_count):
            off = self.methods_offset + (td.method_start + j) * self.method_stride
            if off + self.method_stride > limit:
                break
            m_ni, m_dt, m_tok, m_pc = _unpack_method_row(self.data, off, self.method_stride)
            out.append(MethodDef(self.read_cstr(m_ni), m_dt, m_pc, m_tok))
        return out

    def find_method(
        self, class_spec: str, method_name: Optional[str], argc: Optional[int]
    ) -> tuple[bool, Optional[str], str]:
        td_idx = self.find_type(class_spec)
        if td_idx is None:
            return False, None, "class not found"
        if method_name is None:
            return True, self.type_defs[td_idx].full_name, f"class td[{td_idx}]"

        visited: set[int] = set()
        cur: Optional[int] = td_idx
        same_name_arities: list[int] = []
        while cur is not None and cur not in visited:
            visited.add(cur)
            td = self.type_defs[cur]
            methods = self.get_methods(cur)
            matched = [m for m in methods if m.name == method_name and (argc is None or m.parameter_count == argc)]
            if matched:
                if cur == td_idx:
                    detail = f"td[{td_idx}] {len(matched)} match(es)"
                    return True, td.full_name, detail
                return True, td.full_name, f"inherited from {td.full_name} (td[{cur}])"
            for m in methods:
                if m.name == method_name:
                    same_name_arities.append(m.parameter_count)
            cur = self.byval_to_td.get(td.parent_index)

        if same_name_arities:
            return False, self.type_defs[td_idx].full_name, f"arity mismatch (found {sorted(set(same_name_arities))})"
        return False, self.type_defs[td_idx].full_name, "method not found"

    def _resolve_parent_td(self, td: TypeDef) -> Optional[int]:
        if td.parent_index in self.byval_to_td:
            return self.byval_to_td[td.parent_index]
        if 0 <= td.parent_index < len(self.type_defs):
            return td.parent_index
        return None

    def _display_type_name(self, td_idx: int) -> str:
        chain: list[TypeDef] = []
        visited: set[int] = set()
        cur: Optional[int] = td_idx
        while cur is not None and 0 <= cur < len(self.type_defs) and cur not in visited:
            visited.add(cur)
            td = self.type_defs[cur]
            chain.append(td)
            if td.declaring_type_index < 0:
                break
            if td.declaring_type_index in self.byval_to_td:
                cur = self.byval_to_td[td.declaring_type_index]
            elif 0 <= td.declaring_type_index < len(self.type_defs):
                cur = td.declaring_type_index
            else:
                break
        if not chain:
            return ""
        chain.reverse()
        root_name = chain[0].full_name
        if len(chain) == 1:
            return root_name
        return "+".join([root_name, *(t.name for t in chain[1:])])

    def _find_matching_types(self, spec: str) -> list[int]:
        parts = spec.split("+")
        current = list(self.by_full_name.get(parts[0], []))
        for sub in parts[1:]:
            nxt: list[int] = []
            seen: set[int] = set()
            for td_idx in current:
                for nt_idx in self.get_nested_indices(td_idx):
                    if self.type_defs[nt_idx].name == sub and nt_idx not in seen:
                        seen.add(nt_idx)
                        nxt.append(nt_idx)
            current = nxt
            if not current:
                break
        return current

    def suggest_candidates(
        self,
        full_class: str,
        method_name: Optional[str],
        argc: Optional[int],
        limit: int = 6,
    ) -> list[str]:
        if limit <= 0:
            return []

        matching_tds = self._find_matching_types(full_class)

        # Case A — Class exists
        if matching_tds:
            if method_name is None:
                return []

            best_by_key: dict[tuple[str, str, int], tuple[int, int, str]] = {}
            for root_td_idx in matching_tds:
                visited: set[int] = set()
                cur: Optional[int] = root_td_idx
                hop = 0
                while cur is not None and cur not in visited and hop <= 3:
                    visited.add(cur)
                    td = self.type_defs[cur]
                    disp_cls = self._display_type_name(cur)
                    for m in self.get_methods(cur):
                        scored = _score_candidate_method(method_name, argc, m)
                        if scored is None:
                            continue
                        score, tag = scored
                        label = f"{disp_cls}::{m.name}({m.parameter_count}) {tag}"
                        key = (disp_cls, m.name, m.parameter_count)
                        prev = best_by_key.get(key)
                        if prev is None or (score, -hop) > (prev[0], -prev[1]):
                            best_by_key[key] = (score, hop, label)
                    cur = self._resolve_parent_td(td)
                    hop += 1

            ranked = sorted(best_by_key.values(), key=lambda item: (-item[0], item[1], item[2]))
            return [item[2] for item in ranked[:limit]]

        # Case B — Class itself is missing
        short_cls = full_class.rsplit(".", 1)[-1].rsplit("+", 1)[-1]
        if not short_cls:
            return []

        short_low = short_cls.lower()
        short_len = len(short_low)
        outer_prefix = full_class.rsplit(".", 1)[0] if "." in full_class else ""
        root_ns = outer_prefix.split(".", 1)[0] if outer_prefix else ""

        sm = difflib.SequenceMatcher(None, short_low, "")
        c0 = short_low[0]
        c_last = short_low[-1]
        mid = short_len // 2
        tok_head = short_low[:3]
        tok_mid = short_low[max(0, mid - 1) : max(0, mid - 1) + 3]
        tok_tail = short_low[-3:]

        class_cands: list[tuple[int, int, str, int]] = []
        for td in self.type_defs:
            tname = td.name
            if not tname or tname[0] == "<":
                continue
            if tname == short_cls:
                if self._display_type_name(td.index) == full_class:
                    continue
                base_score = 92
                cls_tag = "[moved-class]"
            else:
                if abs(len(tname) - short_len) > 6:
                    continue
                cand_low = tname.lower()
                if short_len >= 6:
                    if not (
                        (cand_low[0] == c0 and cand_low[-1] == c_last)
                        or tok_head in cand_low
                        or tok_mid in cand_low
                        or tok_tail in cand_low
                    ):
                        continue
                elif cand_low[0] != c0 and cand_low[-1] != c_last and tok_head not in cand_low:
                    continue
                sm.set_seq2(cand_low)
                if sm.real_quick_ratio() < 0.68 or sm.quick_ratio() < 0.68:
                    continue
                ratio = sm.ratio()
                if ratio < 0.68:
                    continue
                base_score = int(ratio * 80)
                cls_tag = "[similar-class]"

            ns_aff = (
                2
                if (outer_prefix and td.namespace == outer_prefix)
                else (1 if (root_ns and td.namespace.startswith(root_ns)) else 0)
            )
            class_cands.append((base_score, ns_aff, cls_tag, td.index))

        if not class_cands:
            return []

        class_cands.sort(key=lambda item: (-item[0], -item[1], item[3]))

        if method_name is None:
            best_cls: dict[str, tuple[int, int, str]] = {}
            for base_score, ns_aff, cls_tag, td_idx in class_cands:
                disp_cls = self._display_type_name(td_idx)
                label = f"{disp_cls} {cls_tag}"
                prev_c = best_cls.get(disp_cls)
                if prev_c is None or (base_score, ns_aff) > (prev_c[0], prev_c[1]):
                    best_cls[disp_cls] = (base_score, ns_aff, label)
            ranked_cls = sorted(best_cls.values(), key=lambda item: (-item[0], -item[1], item[2]))
            return [item[2] for item in ranked_cls[:limit]]

        # Inspect methods on all moved-class matches plus top similar-class matches
        shortlist: list[tuple[int, int, str, int]] = []
        similar_kept = 0
        for item in class_cands:
            if item[2] == "[moved-class]":
                shortlist.append(item)
            elif similar_kept < 48:
                shortlist.append(item)
                similar_kept += 1

        best_entries: dict[str, tuple[int, int, int, str]] = {}
        for base_score, ns_aff, cls_tag, td_idx in shortlist:
            disp_cls = self._display_type_name(td_idx)
            visited_p: set[int] = set()
            cur_p: Optional[int] = td_idx
            hop_p = 0
            method_hits: list[tuple[int, int, MethodDef]] = []
            while cur_p is not None and cur_p not in visited_p and hop_p <= 3:
                visited_p.add(cur_p)
                cur_td = self.type_defs[cur_p]
                for m in self.get_methods(cur_p):
                    if m.name == method_name and (argc is None or m.parameter_count == argc):
                        method_hits.append((105, hop_p, m))
                    else:
                        m_scored = _score_candidate_method(method_name, argc, m)
                        if m_scored is not None:
                            method_hits.append((m_scored[0], hop_p, m))
                cur_p = self._resolve_parent_td(cur_td)
                hop_p += 1

            if method_hits:
                method_hits.sort(key=lambda h: (-h[0], h[1], h[2].name, h[2].parameter_count))
                kept_per_cls = 0
                for m_sub, _hop, m in method_hits:
                    dedup_key = f"{disp_cls}::{m.name}({m.parameter_count})"
                    total_score = base_score + 15
                    label = f"{dedup_key} {cls_tag}"
                    prev_e = best_entries.get(dedup_key)
                    if prev_e is None or (total_score, m_sub, ns_aff) > (prev_e[0], prev_e[1], prev_e[2]):
                        best_entries[dedup_key] = (total_score, m_sub, ns_aff, label)
                        kept_per_cls += 1
                        if kept_per_cls >= 2:
                            break
            else:
                label = f"{disp_cls} {cls_tag}"
                prev_e = best_entries.get(disp_cls)
                if prev_e is None or (base_score, 0, ns_aff) > (prev_e[0], prev_e[1], prev_e[2]):
                    best_entries[disp_cls] = (base_score, 0, ns_aff, label)

        ranked_entries = sorted(
            best_entries.values(),
            key=lambda item: (-item[0], -item[1], -item[2], item[3]),
        )
        return [item[3] for item in ranked_entries[:limit]]


def _normalize_method_name(name: str) -> str:
    s = name.lstrip("_")
    low = s.lower()
    if low.startswith("get_") or low.startswith("set_"):
        s = s[4:].lstrip("_")
    return s.lower()


def _score_candidate_method(
    method_name: str, argc: Optional[int], cand: MethodDef
) -> Optional[tuple[int, str]]:
    if cand.name == method_name:
        if argc is not None and cand.parameter_count != argc:
            return 100, "[same-name diff-argc]"
        return None

    if (cand.name in (".ctor", ".cctor") and not method_name.startswith(".")) or (
        cand.name.startswith("<") and not method_name.startswith("<")
    ):
        return None

    t_low = method_name.lower()
    c_low = cand.name.lower()
    norm_t = _normalize_method_name(method_name)
    norm_c = _normalize_method_name(cand.name)

    if t_low == c_low or (norm_t and norm_t == norm_c):
        return 88, "[case/accessor]"

    if (len(t_low) >= 3 and len(c_low) >= 3 and (t_low in c_low or c_low in t_low)) or (
        len(norm_t) >= 3 and len(norm_c) >= 3 and (norm_t in norm_c or norm_c in norm_t)
    ):
        return 78, "[substring]"

    ratio = difflib.SequenceMatcher(None, t_low, c_low).ratio()
    if ratio >= 0.56:
        return int(ratio * 75), f"[fuzzy {ratio:.2f}]"
    return None


def suggest_native_export_candidates(
    exports: set[str],
    primary_symbol: str,
    label: str,
    limit: int = 4,
) -> list[str]:
    """Suggest closest PE export replacements when MSVC decoration or C export name changes."""
    if not exports or limit <= 0:
        return []

    mangled_head = primary_symbol.split("@@", 1)[0] if "@@" in primary_symbol else ""
    bare_head = mangled_head.lstrip("?")

    cls_name = ""
    meth_name = ""
    if mangled_head.startswith("??0") or mangled_head.startswith("??1"):
        cls_name = mangled_head[3:]
        meth_name = mangled_head[:3]
    elif "@" in bare_head:
        meth_name, cls_name = bare_head.split("@", 1)

    if not cls_name and "::" in label:
        raw_cls, raw_meth = label.split("::", 1)
        cls_name = raw_cls.strip()
        raw_meth = raw_meth.split("(", 1)[0].strip()
        if raw_meth.startswith("~"):
            meth_name = "??1"
        elif raw_meth == cls_name:
            meth_name = "??0"
        else:
            meth_name = raw_meth

    prim_low = primary_symbol.lower()
    meth_low = meth_name.lower()
    cls_low = cls_name.lower()

    scored: list[tuple[int, str]] = []
    for exp in exports:
        if not exp or exp == primary_symbol:
            continue
        exp_low = exp.lower()
        score = 0

        if mangled_head and (exp.startswith(f"{mangled_head}@@") or (bare_head and bare_head in exp)):
            sim = difflib.SequenceMatcher(None, primary_symbol, exp).ratio()
            score = 100 + int(sim * 20)
        elif cls_name and f"@{cls_name}@@" in exp:
            exp_head = exp.split("@@", 1)[0].lstrip("?")
            exp_meth = exp_head.split("@", 1)[0]
            if meth_name in ("??0", "??1") and exp.startswith(f"{meth_name}{cls_name}@@"):
                sim = difflib.SequenceMatcher(None, primary_symbol, exp).ratio()
                score = 98 + int(sim * 20)
            elif meth_low and not meth_low.startswith("?"):
                em_low = exp_meth.lower()
                if em_low == meth_low:
                    score = 95
                elif len(meth_low) >= 3 and (meth_low in em_low or em_low in meth_low):
                    score = 82
                else:
                    r = difflib.SequenceMatcher(None, meth_low, em_low).ratio()
                    if r >= 0.58:
                        score = int(r * 78)
        elif not primary_symbol.startswith("?") and not exp.startswith("?"):
            if len(prim_low) >= 4 and (prim_low in exp_low or exp_low in prim_low):
                score = 85
            else:
                r = difflib.SequenceMatcher(None, prim_low, exp_low).ratio()
                if r >= 0.60:
                    score = int(r * 80)
        elif cls_low and cls_low in exp_low and meth_low and not meth_low.startswith("?") and meth_low in exp_low:
            score = 75

        if score > 0:
            scored.append((score, exp))

    scored.sort(key=lambda item: (-item[0], item[1]))
    return [sym for _sc, sym in scored[:limit]]


def _score_typedef_layout(
    data: bytes,
    string_offset: int,
    string_size: int,
    methods_count: int,
    type_defs_offset: int,
    type_defs_size: int,
    layout_name: str,
    stride: int,
) -> int:
    if type_defs_size == 0 or type_defs_size % stride != 0:
        return -1
    count = type_defs_size // stride
    sample = min(count, 16)
    score = 0
    for i in range(sample):
        off = type_defs_offset + i * stride
        ni, nsi = struct.unpack_from("<II", data, off)
        if ni >= string_size or nsi >= string_size:
            return -1
        # First byte of name should be printable ASCII or empty (for namespace)
        b0 = data[string_offset + ni]
        if b0 != 0 and not (32 <= b0 <= 126):
            return -1
        if layout_name == "std_88":
            u = struct.unpack_from("<16i", data, off)
            h = struct.unpack_from("<8H", data, off + 64)
            m_start, m_cnt = u[9], h[0]
        elif layout_name == "ext_92":
            u = struct.unpack_from("<16i", data, off)
            h = struct.unpack_from("<8H", data, off + 68)
            m_start, m_cnt = u[9], h[0]
        elif layout_name == "v24_92":
            u = struct.unpack_from("<17i", data, off)
            h = struct.unpack_from("<8H", data, off + 68)
            m_start, m_cnt = u[10], h[0]
        else:
            return -1
        if m_cnt > 0:
            if 0 <= m_start and m_start + m_cnt <= methods_count:
                score += 2
            else:
                return -1
        elif m_start == -1 or m_start == 0:
            score += 1
        # Validate declaring/parent sentinel or non-negative
        if u[2] >= 0:
            score += 1
    return score


def _unpack_method_row(data: bytes, off: int, stride: int) -> tuple[int, int, int, int]:
    if stride == 32:
        m_ni, m_dt, _rt, _ps, _gc, m_tok, _fl, _ifl, _slot, m_pc = struct.unpack_from(
            "<IiiiiIHHHH", data, off
        )
    elif stride == 36:
        m_ni, m_dt, _rt, _ps, _gc, _ca, m_tok, _fl, _ifl, _slot, m_pc = struct.unpack_from(
            "<IiiiiiIHHHH", data, off
        )
    else:
        m_ni, m_dt = struct.unpack_from("<Ii", data, off)
        m_tok = struct.unpack_from("<I", data, off + stride - 12)[0]
        m_pc = struct.unpack_from("<H", data, off + stride - 2)[0]
    return m_ni, m_dt, m_tok, m_pc


def _is_valid_cstr(data: bytes, string_offset: int, string_size: int, idx: int, *, allow_empty: bool) -> bool:
    if idx < 0 or idx >= string_size:
        return False
    start = string_offset + idx
    end_limit = string_offset + string_size
    end = data.find(b"\x00", start, min(end_limit, start + 512))
    if end == -1:
        if start + 512 < end_limit:
            return False
        end = end_limit
    raw = data[start:end]
    if not raw:
        return allow_empty
    for b in raw:
        if b < 32 or b == 127:
            return False
    return True


def _extract_typedef_method_range(data: bytes, off: int, layout_name: str) -> tuple[int, int]:
    if layout_name == "std_88":
        u = struct.unpack_from("<16i", data, off)
        h = struct.unpack_from("<8H", data, off + 64)
        return u[9], h[0]
    if layout_name == "ext_92":
        u = struct.unpack_from("<16i", data, off)
        h = struct.unpack_from("<8H", data, off + 68)
        return u[9], h[0]
    if layout_name == "v24_92":
        u = struct.unpack_from("<17i", data, off)
        h = struct.unpack_from("<8H", data, off + 68)
        return u[10], h[0]
    raise ValueError(f"Unknown typedef layout: {layout_name}")


def _score_method_layout(
    data: bytes,
    string_offset: int,
    string_size: int,
    methods_offset: int,
    methods_size: int,
    method_stride: int,
    type_defs_offset: int,
    type_defs_size: int,
    td_layout: str,
    td_stride: int,
) -> int:
    if methods_size == 0 or methods_size % method_stride != 0:
        return -1
    if type_defs_size == 0 or type_defs_size % td_stride != 0:
        return -1
    methods_count = methods_size // method_stride
    td_count = type_defs_size // td_stride

    score = 0
    max_end = 0
    checked_td_indices: list[int]
    if td_count <= 256:
        checked_td_indices = list(range(td_count))
    else:
        step = max(1, td_count // 224)
        checked_td_indices = sorted(set(range(32)) | set(range(0, td_count, step)))

    for td_i in checked_td_indices:
        td_off = type_defs_offset + td_i * td_stride
        m_start, m_cnt = _extract_typedef_method_range(data, td_off, td_layout)
        if m_cnt == 0:
            continue
        if m_start < 0 or m_start + m_cnt > methods_count:
            return -1
        if m_start + m_cnt > max_end:
            max_end = m_start + m_cnt
        for m_idx in {m_start, m_start + m_cnt - 1}:
            m_off = methods_offset + m_idx * method_stride
            m_ni, m_dt, m_tok, m_pc = _unpack_method_row(data, m_off, method_stride)
            if m_dt != td_i:
                return -1
            if not _is_valid_cstr(data, string_offset, string_size, m_ni, allow_empty=False):
                return -1
            score += 5
            if (m_tok >> 24) == 0x06 and (m_tok & 0x00FFFFFF) > 0:
                score += 4
            else:
                score -= 6
            if m_pc <= 64:
                score += 1
            elif m_pc > 255:
                score -= 4

    # Check coverage across all typedefs when cheap enough
    if td_count > 256:
        for td_i in range(td_count):
            td_off = type_defs_offset + td_i * td_stride
            m_start, m_cnt = _extract_typedef_method_range(data, td_off, td_layout)
            if m_cnt > 0:
                if m_start < 0 or m_start + m_cnt > methods_count:
                    return -1
                if m_start + m_cnt > max_end:
                    max_end = m_start + m_cnt

    if max_end == methods_count:
        score += 20
    elif max_end < methods_count:
        score -= 4

    # Sample method rows directly across the methods table
    if methods_count <= 128:
        sample_methods = list(range(methods_count))
    else:
        step = max(1, methods_count // 128)
        sample_methods = list(range(0, methods_count, step))[:128]
    for m_idx in sample_methods:
        m_off = methods_offset + m_idx * method_stride
        m_ni, m_dt, m_tok, m_pc = _unpack_method_row(data, m_off, method_stride)
        if m_dt < 0 or m_dt >= td_count:
            return -1
        if not _is_valid_cstr(data, string_offset, string_size, m_ni, allow_empty=False):
            return -1
        if (m_tok >> 24) == 0x06 and (m_tok & 0x00FFFFFF) > 0:
            score += 4
        else:
            score -= 6
        if m_pc <= 64:
            score += 1
        elif m_pc > 255:
            score -= 4

    return score


def _detect_method_stride(
    version: int,
    methods_size: int,
    *,
    data: Optional[bytes] = None,
    string_offset: int = 0,
    string_size: int = 0,
    methods_offset: int = 0,
    type_defs_offset: int = 0,
    type_defs_size: int = 0,
) -> int:
    candidates = [32, 36, 52, 56] if version <= 26 else [32, 36]
    divisible = [stride for stride in candidates if methods_size % stride == 0]
    if not divisible:
        raise ValueError(f"Unsupported IL2CPP v{version} methodsSize={methods_size} (no known stride matches)")
    if data is None or methods_size == 0:
        return divisible[0]
    method_stride, _td_layout, _td_stride = _detect_metadata_layouts(
        data,
        version,
        string_offset,
        string_size,
        methods_offset,
        methods_size,
        type_defs_offset,
        type_defs_size,
    )
    return method_stride


def _detect_metadata_layouts(
    data: bytes,
    version: int,
    string_offset: int,
    string_size: int,
    methods_offset: int,
    methods_size: int,
    type_defs_offset: int,
    type_defs_size: int,
) -> tuple[int, str, int]:
    method_candidates = [32, 36, 52, 56] if version <= 26 else [32, 36]
    td_candidates = (
        [("v24_92", 92), ("std_88", 88), ("ext_92", 92)]
        if version <= 26
        else [("std_88", 88), ("ext_92", 92)]
    )

    if methods_size == 0:
        td_layout, td_stride = _detect_typedef_layout(
            data, version, string_offset, string_size, 0, type_defs_offset, type_defs_size
        )
        return method_candidates[0], td_layout, td_stride

    divisible_strides = [s for s in method_candidates if methods_size % s == 0]
    if not divisible_strides:
        raise ValueError(f"Unsupported IL2CPP v{version} methodsSize={methods_size} (no known stride matches)")

    scored: list[tuple[int, int, str, int]] = []
    for m_stride in divisible_strides:
        methods_count = methods_size // m_stride
        for td_layout, td_stride in td_candidates:
            td_score = _score_typedef_layout(
                data,
                string_offset,
                string_size,
                methods_count,
                type_defs_offset,
                type_defs_size,
                td_layout,
                td_stride,
            )
            if td_score < 0:
                continue
            m_score = _score_method_layout(
                data,
                string_offset,
                string_size,
                methods_offset,
                methods_size,
                m_stride,
                type_defs_offset,
                type_defs_size,
                td_layout,
                td_stride,
            )
            if m_score < 0:
                continue
            scored.append((td_score + m_score, m_stride, td_layout, td_stride))

    if not scored:
        raise ValueError(
            f"Unsupported IL2CPP v{version} layout: methodsSize={methods_size}, "
            f"typeDefinitionsSize={type_defs_size} (no valid method/typedef layout matched)"
        )

    scored.sort(key=lambda item: item[0], reverse=True)
    best_score = scored[0][0]
    top = [item for item in scored if item[0] == best_score]
    if len(top) > 1:
        desc = ", ".join(f"method_stride={m}/{tl}({ts})" for _, m, tl, ts in top)
        raise ValueError(
            f"Ambiguous IL2CPP v{version} metadata layout (score={best_score}): {desc}"
        )
    _, best_m_stride, best_td_layout, best_td_stride = top[0]
    return best_m_stride, best_td_layout, best_td_stride


def _detect_typedef_layout(
    data: bytes,
    version: int,
    string_offset: int,
    string_size: int,
    methods_count: int,
    type_defs_offset: int,
    type_defs_size: int,
) -> tuple[str, int]:
    if version <= 26:
        candidates = [("v24_92", 92), ("std_88", 88), ("ext_92", 92)]
    else:
        candidates = [("std_88", 88), ("ext_92", 92)]

    best_score = -1
    best: Optional[tuple[str, int]] = None
    for name, stride in candidates:
        score = _score_typedef_layout(
            data, string_offset, string_size, methods_count, type_defs_offset, type_defs_size, name, stride
        )
        if score > best_score:
            best_score = score
            best = (name, stride)
    if best is None:
        raise ValueError(
            f"Unsupported IL2CPP v{version} typeDefinitionsSize={type_defs_size} "
            f"(no matching TypeDefinition layout)"
        )
    return best


def parse_il2cpp_metadata(data: bytes) -> Il2CppMetadata:
    """Parse IL2CPP global-metadata.dat (v24-v31) using stdlib struct."""
    if len(data) < 42 * 4:
        raise ValueError(f"global-metadata.dat too small ({len(data)} bytes)")

    header = struct.unpack_from("<42I", data, 0)
    sanity, version = header[0], header[1]
    if sanity != METADATA_SANITY:
        raise ValueError(f"Invalid metadata sanity: 0x{sanity:08X} (expected 0x{METADATA_SANITY:08X})")
    if not (MIN_SUPPORTED_VERSION <= version <= MAX_SUPPORTED_VERSION):
        raise ValueError(f"Unsupported IL2CPP metadata version: {version} (supported {MIN_SUPPORTED_VERSION}-{MAX_SUPPORTED_VERSION})")

    string_offset, string_size = header[6], header[7]
    methods_offset, methods_size = header[12], header[13]
    nested_offset, nested_size = header[32], header[33]
    typedef_offset, typedef_size = header[40], header[41]

    for label, off, sz in (
        ("string", string_offset, string_size),
        ("methods", methods_offset, methods_size),
        ("nestedTypes", nested_offset, nested_size),
        ("typeDefinitions", typedef_offset, typedef_size),
    ):
        if off + sz > len(data):
            raise ValueError(f"Section '{label}' out of bounds: {off}+{sz} > {len(data)}")

    method_stride, typedef_layout, typedef_stride = _detect_metadata_layouts(
        data,
        version,
        string_offset,
        string_size,
        methods_offset,
        methods_size,
        typedef_offset,
        typedef_size,
    )

    meta = Il2CppMetadata(
        version=version,
        string_offset=string_offset,
        string_size=string_size,
        methods_offset=methods_offset,
        methods_size=methods_size,
        nested_types_offset=nested_offset,
        nested_types_size=nested_size,
        type_defs_offset=typedef_offset,
        type_defs_size=typedef_size,
        method_stride=method_stride,
        typedef_layout=typedef_layout,
        typedef_stride=typedef_stride,
        data=data,
    )

    td_count = typedef_size // typedef_stride
    for i in range(td_count):
        off = typedef_offset + i * typedef_stride
        if typedef_layout == "std_88":
            u = struct.unpack_from("<16i", data, off)
            h = struct.unpack_from("<8H", data, off + 64)
            td = TypeDef(
                index=i,
                name=meta.read_cstr(u[0]),
                namespace=meta.read_cstr(u[1]),
                byval_type_index=u[2],
                declaring_type_index=u[3],
                parent_index=u[4],
                method_start=u[9],
                method_count=h[0],
                nested_types_start=u[12],
                nested_type_count=h[4],
            )
        elif typedef_layout == "ext_92":
            # Verified on Arknights PC v2.8.01 (Unity IL2CPP v29 + 4-byte field at offset 64)
            u = struct.unpack_from("<16i", data, off)
            h = struct.unpack_from("<8H", data, off + 68)
            td = TypeDef(
                index=i,
                name=meta.read_cstr(u[0]),
                namespace=meta.read_cstr(u[1]),
                byval_type_index=u[2],
                declaring_type_index=u[3],
                parent_index=u[4],
                method_start=u[9],
                method_count=h[0],
                nested_types_start=u[12],
                nested_type_count=h[4],
            )
        elif typedef_layout == "v24_92":
            u = struct.unpack_from("<17i", data, off)
            h = struct.unpack_from("<8H", data, off + 68)
            td = TypeDef(
                index=i,
                name=meta.read_cstr(u[0]),
                namespace=meta.read_cstr(u[1]),
                byval_type_index=u[2],
                declaring_type_index=u[4],
                parent_index=u[5],
                method_start=u[10],
                method_count=h[0],
                nested_types_start=u[13],
                nested_type_count=h[4],
            )
        else:  # pragma: no cover
            raise ValueError(f"Unexpected typedef_layout: {typedef_layout}")

        meta.type_defs.append(td)
        meta.by_full_name.setdefault(td.full_name, []).append(i)
        if td.byval_type_index >= 0:
            meta.byval_to_td[td.byval_type_index] = i
        if td.declaring_type_index >= 0:
            meta.declaring_children.setdefault(td.declaring_type_index, []).append(i)

    return meta


def parse_pe_exports(dll_path: Path) -> set[str]:
    if lief is None:
        raise RuntimeError(f"lief is required for PE export inspection: {_LIEF_IMPORT_ERROR}")
    pe = lief.PE.parse(dll_path)
    if pe is None:
        raise RuntimeError(f"Failed to parse PE file: {dll_path}")
    return {exp.name for exp in pe.exported_functions if exp.name}


def inspect_patch_dll(path: Path) -> dict[str, Any]:
    info: dict[str, Any] = {
        "path": str(path),
        "exists": path.is_file(),
        "imports": [],
        "highlighted_imports": [],
        "legacy_imports": [],
    }
    if not path.is_file() or lief is None:
        return info
    pe = lief.PE.parse(path)
    if pe is None:
        info["error"] = "failed to parse PE"
        return info
    imports = [imp.name for imp in pe.imports if imp.name]
    info["imports"] = imports
    info["highlighted_imports"] = [
        name for name in imports if name.lower() == "ak_bootstrap.dll"
    ]
    info["legacy_imports"] = [
        name
        for name in imports
        if name.lower().startswith("florida-") or name.lower().startswith("frida-")
    ]
    return info


def discover_game_dir(repo_root: Path) -> Optional[Path]:
    candidate_file = repo_root / "ak_exe_filepath.txt"
    if not candidate_file.is_file():
        return None
    raw = candidate_file.read_text(encoding="utf-8", errors="ignore").strip().strip('"')
    if not raw:
        return None
    p = Path(raw)
    if p.is_file():
        return p.parent
    if p.is_dir():
        return p
    return None


def verify_game_dir(game_dir: Path) -> dict[str, Any]:
    results: list[CheckResult] = []
    dll_exports_cache: dict[str, tuple[Optional[set[str]], Optional[str]]] = {}

    for entry in NATIVE_EXPORTS:
        dll_name = entry["dll"]
        if dll_name not in dll_exports_cache:
            dll_path = game_dir / dll_name
            if not dll_path.is_file():
                dll_exports_cache[dll_name] = (None, f"missing {dll_name}")
            else:
                try:
                    dll_exports_cache[dll_name] = (parse_pe_exports(dll_path), None)
                except Exception as exc:
                    dll_exports_cache[dll_name] = (None, str(exc))

        exports, err = dll_exports_cache[dll_name]
        primary = entry["symbol"]
        candidates = [primary, *entry.get("fallbacks", [])]
        if exports is None:
            results.append(
                CheckResult("Qt5/libcurl", f"{dll_name}!{entry['label']}", "export", entry["required"], False, err or "load failed")
            )
            continue

        matched = [sym for sym in candidates if sym in exports]
        if matched:
            detail = matched[0] if matched[0] == primary else f"fallback: {matched[0]}"
            results.append(
                CheckResult("Qt5/libcurl", f"{dll_name}!{entry['label']}", "export", entry["required"], True, detail)
            )
        else:
            export_cands = suggest_native_export_candidates(exports, primary, entry["label"])
            results.append(
                CheckResult(
                    "Qt5/libcurl",
                    f"{dll_name}!{entry['label']}",
                    "export",
                    entry["required"],
                    False,
                    f"missing {primary}",
                    candidates=export_cands,
                )
            )

    patch_info = {
        "hgdownloadsdk.dll": inspect_patch_dll(game_dir / "hgdownloadsdk.dll"),
        "hgdownloadsdk.dll.bak": inspect_patch_dll(game_dir / "hgdownloadsdk.dll.bak"),
    }

    meta_path = game_dir / "Arknights_Data" / "il2cpp_data" / "Metadata" / "global-metadata.dat"
    meta_info: dict[str, Any] = {"path": str(meta_path), "exists": meta_path.is_file()}
    meta: Optional[Il2CppMetadata] = None
    if not meta_path.is_file():
        meta_info["error"] = "global-metadata.dat not found"
    else:
        try:
            meta = parse_il2cpp_metadata(meta_path.read_bytes())
            meta_info.update(
                {
                    "version": meta.version,
                    "typedef_layout": meta.typedef_layout,
                    "typedef_stride": meta.typedef_stride,
                    "method_stride": meta.method_stride,
                    "type_count": len(meta.type_defs),
                    "method_count": meta.methods_size // meta.method_stride,
                }
            )
        except Exception as exc:
            meta_info["error"] = str(exc)

    for group, specs in IL2CPP_SPECS.items():
        for spec in specs:
            cls_name = spec["class"]
            m_name = spec["method"]
            argc = spec["argc"]
            target = cls_name if m_name is None else f"{cls_name}::{m_name}({'' if argc is None else argc})"
            if meta is None:
                results.append(
                    CheckResult(group, target, spec["role"], spec["required"], False, meta_info.get("error", "metadata unavailable"))
                )
                continue

            ok, _found_cls, detail = meta.find_method(cls_name, m_name, argc)
            if not ok:
                for fb_cls, fb_m, fb_argc in spec.get("fallbacks", []):
                    fb_ok, _fb_found, fb_detail = meta.find_method(fb_cls, fb_m, fb_argc)
                    if fb_ok:
                        ok = True
                        detail = f"fallback {fb_cls}::{fb_m}({fb_argc}) [{fb_detail}]"
                        break
            il2cpp_cands = [] if ok else meta.suggest_candidates(cls_name, m_name, argc)
            results.append(
                CheckResult(group, target, spec["role"], spec["required"], ok, detail, candidates=il2cpp_cands)
            )

    groups: dict[str, dict[str, Any]] = {}
    for gname in ("Qt5/libcurl", *IL2CPP_SPECS.keys()):
        g_items = [r for r in results if r.group == gname]
        req_items = [r for r in g_items if r.required]
        groups[gname] = {
            "passed": sum(1 for r in g_items if r.ok),
            "missed": sum(1 for r in g_items if not r.ok),
            "required_passed": sum(1 for r in req_items if r.ok),
            "required_missed": sum(1 for r in req_items if not r.ok),
            "total": len(g_items),
            "items": [asdict(r) for r in g_items],
        }

    total_passed = sum(g["passed"] for g in groups.values())
    total_missed = sum(g["missed"] for g in groups.values())
    required_missed = sum(g["required_missed"] for g in groups.values())
    hook_items = [r for r in results if "hook" in r.role]
    hooks_passed = sum(1 for r in hook_items if r.ok)
    hooks_total = len(hook_items)

    return {
        "game_dir": str(game_dir),
        "ok": required_missed == 0,
        "summary": {
            "passed": total_passed,
            "missed": total_missed,
            "required_missed": required_missed,
            "total": total_passed + total_missed,
            "hooks_passed": hooks_passed,
            "hooks_total": hooks_total,
        },
        "patch_info": patch_info,
        "metadata": meta_info,
        "groups": groups,
    }


def format_text(report: dict[str, Any], quiet: bool = False) -> str:
    lines: list[str] = []
    s = report["summary"]
    meta = report["metadata"]
    status = "PASS" if report["ok"] else "FAIL"
    header = (
        f"[{status}] {report['game_dir']} | "
        f"{s['passed']}/{s['total']} matched (required_missed={s['required_missed']})"
    )
    if meta.get("version") is not None:
        header += (
            f" | IL2CPP v{meta['version']} ({meta['typedef_layout']}, "
            f"{meta['type_count']} types, {meta['method_count']} methods)"
        )
    elif meta.get("error"):
        header += f" | IL2CPP ERROR: {meta['error']}"
    lines.append(header)

    if quiet:
        for gname, gdata in report["groups"].items():
            for item in gdata["items"]:
                if not item["ok"]:
                    tag = "MISS" if item["required"] else "OPT-MISS"
                    lines.append(f"  [{tag}] {gname}: {item['target']} — {item['detail']}")
                    cands = item.get("candidates") or []
                    if cands:
                        lines.append(f"           candidates: {', '.join(cands)}")
        return "\n".join(lines)

    for name in ("hgdownloadsdk.dll", "hgdownloadsdk.dll.bak"):
        info = report["patch_info"][name]
        if info["exists"]:
            hi = info["highlighted_imports"] or ["(stock / none)"]
            legacy = info.get("legacy_imports") or []
            legacy_note = f" | legacy_frida={', '.join(legacy)}" if legacy else ""
            lines.append(f"  [INFO] {name}: present | injected={', '.join(hi)}{legacy_note} | total_imports={len(info['imports'])}")
        else:
            lines.append(f"  [INFO] {name}: absent")

    for gname, gdata in report["groups"].items():
        lines.append(
            f"\n== {gname}: {gdata['passed']}/{gdata['total']} pass, "
            f"{gdata['missed']} miss (req_miss={gdata['required_missed']}) =="
        )
        for item in gdata["items"]:
            if item["ok"]:
                mark = "PASS"
            else:
                mark = "MISS" if item["required"] else "OPT "
            suffix = f" ({item['detail']})" if item["detail"] else ""
            lines.append(f"  [{mark}] [{item['role']}] {item['target']}{suffix}")
            if not item["ok"]:
                cands = item.get("candidates") or []
                if cands:
                    lines.append(f"           candidates: {', '.join(cands)}")
    return "\n".join(lines)


def format_markdown(report: dict[str, Any]) -> str:
    s = report["summary"]
    meta = report["metadata"]
    lines = [
        "# Arknights Client Symbol Sentinel Report",
        "",
        f"- **Game Dir**: `{report['game_dir']}`",
        f"- **Result**: **{'PASS' if report['ok'] else 'FAIL'}** ({s['passed']}/{s['total']} matched, required missed: {s['required_missed']})",
    ]
    if meta.get("version") is not None:
        lines.append(
            f"- **IL2CPP Metadata**: v{meta['version']} (`{meta['typedef_layout']}`, "
            f"typedef stride {meta['typedef_stride']}B, method stride {meta['method_stride']}B, "
            f"{meta['type_count']} types, {meta['method_count']} methods)"
        )
    elif meta.get("error"):
        lines.append(f"- **IL2CPP Metadata Error**: `{meta['error']}`")

    lines.extend(["", "## Patch Files", "", "| File | Present | Injected Imports | Total Imports |", "| :--- | :--- | :--- | ---: |"])
    for name in ("hgdownloadsdk.dll", "hgdownloadsdk.dll.bak"):
        info = report["patch_info"][name]
        hi_list = list(info["highlighted_imports"])
        for leg in info.get("legacy_imports") or []:
            hi_list.append(f"{leg} (legacy)")
        hi = ", ".join(hi_list) if hi_list else "—"
        lines.append(f"| `{name}` | {'yes' if info['exists'] else 'no'} | {hi} | {len(info['imports'])} |")

    lines.extend(["", "## Summary by Group", "", "| Group | Pass | Miss | Req Miss | Total |", "| :--- | ---: | ---: | ---: | ---: |"])
    for gname, gdata in report["groups"].items():
        lines.append(
            f"| `{gname}` | {gdata['passed']} | {gdata['missed']} | {gdata['required_missed']} | {gdata['total']} |"
        )

    for gname, gdata in report["groups"].items():
        lines.extend(["", f"### {gname}", "", "| Status | Role | Symbol | Detail |", "| :--- | :--- | :--- | :--- |"])
        for item in gdata["items"]:
            mark = "PASS" if item["ok"] else ("MISS" if item["required"] else "OPT-MISS")
            detail_cell = item["detail"]
            cands = item.get("candidates") or []
            if not item["ok"] and cands:
                cand_hint = "candidates: " + ", ".join(f"`{c}`" for c in cands)
                detail_cell = f"{detail_cell} — {cand_hint}" if detail_cell else cand_hint
            detail_cell = detail_cell.replace("|", "\\|")
            lines.append(f"| {mark} | `{item['role']}` | `{item['target']}` | {detail_cell} |")
    return "\n".join(lines)


def _ensure_utf8_stdio() -> None:
    for stream in (sys.stdout, sys.stderr):
        reconf = getattr(stream, "reconfigure", None)
        if callable(reconf):
            try:
                reconf(encoding="utf-8", errors="replace")
            except Exception:
                pass


def main(argv: Optional[list[str]] = None) -> int:
    _ensure_utf8_stdio()
    parser = argparse.ArgumentParser(description="Verify Arknights PC client native & IL2CPP symbols offline.")
    parser.add_argument("--exe", type=Path, help="Path to Arknights.exe")
    parser.add_argument("--game-dir", type=Path, help="Path to Arknights game directory")
    parser.add_argument("--json", action="store_true", help="Output JSON report")
    parser.add_argument("--markdown", action="store_true", help="Output Markdown report")
    parser.add_argument("--quiet", action="store_true", help="Only show summary and missing symbols")
    args = parser.parse_args(argv)

    repo_root = Path(__file__).resolve().parent.parent
    if args.game_dir:
        game_dir = args.game_dir
    elif args.exe:
        game_dir = args.exe.parent
    else:
        discovered = discover_game_dir(repo_root)
        if discovered is None:
            print("error: could not auto-discover game directory; pass --exe or --game-dir", file=sys.stderr)
            return 2
        game_dir = discovered

    report = verify_game_dir(game_dir)
    if args.json:
        print(json.dumps(report, indent=2, ensure_ascii=False))
    elif args.markdown:
        print(format_markdown(report))
    else:
        print(format_text(report, quiet=args.quiet))

    return 0 if report["ok"] else 1


if __name__ == "__main__":
    raise SystemExit(main())
