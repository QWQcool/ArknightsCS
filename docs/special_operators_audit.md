# 特殊模式限定干员（`isNotObtainable: true`）数据表审计与适配说明

本文档基于本地 `ak-server/res/excel/` 官方数据表（`character_table.json`、`skill_table.json`、`skin_table.json`、`token_table.json`、`charword_table.json`）自动统计生成，用于指导 `ak-server/` 与 `ak-native/` 对 30 名模式限定干员的归一化与防崩溃适配。

## 适配要点总览

1. **潜能钳制**：全部 30 名 `isNotObtainable` 干员的 `potentialRanks` 长度均为 `0`，`ak-server` 已在 `player_data.py` 中自动将 `potentialRank` 钳制为 `0`，防止潜能界面越界。
2. **暮落解禁**：已移除原版对 `char_512_aprot`（暮落）的硬编码跳过，客户端本地拥有完整的 `chararts`/`charpack`/语音包。
3. **基建过滤**：保持 `building.chars` 跳过 `isNotObtainable` 干员，防止宿舍缺少 SD 小人动画报错。
4. **常规盒显隐开关**：通过 `ak-server/conf/config.json` 与 Web GM `:8444` 的 `include_special_ops_in_box` 控制是否在常规干员栏显示，不影响肉鸽 `FREE` 一键入队。
5. **缺立绘兜底**：`char_618_acrbot`（“暴躁铁皮”）等在客户端 AB 清单中缺少精一/精二立绘路径，由立绘兜底逻辑回退至阿米娅（`char_002_amiya`）或 `assets/custom_illusts/*.png` 占位图。

## 6★ 特殊模式精英干员 (3技能满配)（8 名）

| charId | 名称 | 星级/职业 | 满级 | 技能 | 关联召唤物/Token | 内置皮肤 | 语音 |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| `char_608_acpion` | 郁金香 | TIER_6 / `PIONEER` (`pioneer`) | 精2 Lv.90 | 钻心 (`skchr_acpion_1`)<br>迅瞬 (`skchr_acpion_2`)<br>只余芬芳 (`skchr_acpion_3`) | — | `char_608_acpion#1` | 无(`NONE`) |
| `char_609_acguad` | Sharp | TIER_6 / `WARRIOR` (`fearless`) | 精2 Lv.90 | 快刀 (`skchr_acguad_1`)<br>亮剑 (`skchr_acguad_2`)<br>力战不竭 (`skchr_acguad_3`) | — | `char_609_acguad#1` | 无(`NONE`) |
| `char_610_acfend` | Mechanist | TIER_6 / `TANK` (`protector`) | 精2 Lv.90 | 结构稳定 (`skchr_acfend_1`)<br>不变性原理 (`skchr_acfend_2`)<br>应力倒置 (`skchr_acfend_3`) | — | `char_610_acfend#1` | 无(`NONE`) |
| `char_611_acnipe` | Stormeye | TIER_6 / `SNIPER` (`fastshot`) | 精2 Lv.90 | 破空 (`skchr_acnipe_1`)<br>心手合一 (`skchr_acnipe_2`)<br>旋臂 (`skchr_acnipe_3`) | — | `char_611_acnipe#1` | 无(`NONE`) |
| `char_612_accast` | Pith | TIER_6 / `CASTER` (`splashcaster`) | 精2 Lv.90 | “书我所书” (`skchr_accast_1`)<br>“为我所为” (`skchr_accast_2`)<br>“驭我所驭” (`skchr_accast_3`) | — | `char_612_accast#1` | 无(`NONE`) |
| `char_613_acmedc` | Touch | TIER_6 / `MEDIC` (`physician`) | 精2 Lv.90 | 慨赠 (`skchr_acmedc_1`)<br>宛如天启 (`skchr_acmedc_2`)<br>恳切福音 (`skchr_acmedc_3`) | — | `char_613_acmedc#1` | 无(`NONE`) |
| `char_614_acsupo` | Raidian | TIER_6 / `SUPPORT` (`slower`) | 精2 Lv.90 | 双声 (`skchr_acsupo_1`)<br>三形 (`skchr_acsupo_2`)<br>信号跃动 (`skchr_acsupo_3`) | — | `char_614_acsupo#1` | 无(`NONE`) |
| `char_615_acspec` | Misery | TIER_6 / `SPECIAL` (`executor`) | 精2 Lv.90 | 物理的服从 (`skchr_acspec_1`)<br>战争的恭顺 (`skchr_acspec_2`)<br>空间的归依 (`skchr_acspec_3`) | — | `char_615_acspec#1` | 无(`NONE`) |

## 5★ 集成战略经典精英干员（6 名）

| charId | 名称 | 星级/职业 | 满级 | 技能 | 关联召唤物/Token | 内置皮肤 | 语音 |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| `char_508_aguard` | Sharp | TIER_5 / `WARRIOR` (`fearless`) | 精2 Lv.80 | 亮剑 (`skchr_aguard_1`) | — | `char_508_aguard#1` | 有 |
| `char_509_acast` | Pith | TIER_5 / `CASTER` (`splashcaster`) | 精2 Lv.80 | “为我所为” (`skchr_acast_1`) | — | `char_509_acast#1` | 有 |
| `char_510_amedic` | Touch | TIER_5 / `MEDIC` (`physician`) | 精2 Lv.80 | 宛如天启 (`skchr_amedic_1`) | — | `char_510_amedic#1` | 有 |
| `char_511_asnipe` | Stormeye | TIER_5 / `SNIPER` (`fastshot`) | 精2 Lv.80 | 旋臂 (`skchr_asnipe_1`) | — | `char_511_asnipe#1` | 有 |
| `char_512_aprot` | 暮落 | TIER_5 / `TANK` (`artsprotector`) | 精2 Lv.80 | 速战速决 (`skchr_aprot_1`) | — | `char_512_aprot#1` | 有 |
| `char_513_apionr` | 郁金香 | TIER_5 / `PIONEER` (`pioneer`) | 精2 Lv.80 | 只余芬芳 (`skchr_apionr_1`) | — | `char_513_apionr#1`, `char_513_apionr#2` | 有 |

## 特殊机制 / 高危缺立绘 NPC 干员（3 名）

| charId | 名称 | 星级/职业 | 满级 | 技能 | 关联召唤物/Token | 内置皮肤 | 语音 |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| `char_616_pithst` | 盟约·辅助干员 | TIER_4 / `SUPPORT` (`ritualist`) | 精2 Lv.70 | 战术咏唱·双型 (`skchr_pithst_1`) | — | `char_616_pithst#1`, `char_616_pithst#2` | 无(`NONE`) |
| `char_617_sharp2` | 领主·Sharp | TIER_6 / `WARRIOR` (`lord`) | 精2 Lv.90 | 沉默的爆发 (`skchr_sharp2_1`) | — | `char_617_sharp2#1`, `char_617_sharp2#2` | 无(`NONE`) |
| `char_618_acrbot` | “暴躁铁皮” | TIER_6 / `TANK` (`unyield`) | 精2 Lv.90 | 大丑的愤怒 (`skchr_acrbot_1`) | — | `char_618_acrbot#1`, `char_618_acrbot#2` | 无(`NONE`) |

## 3★ / 4★ 预备干员（13 名）

| charId | 名称 | 星级/职业 | 满级 | 技能 | 关联召唤物/Token | 内置皮肤 | 语音 |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| `char_504_rguard` | 预备干员-近战 | TIER_3 / `PIONEER` (`pioneer`) | 精1 Lv.55 | 无 | — | `char_504_rguard#1` | 无(`NONE`) |
| `char_505_rcast` | 预备干员-术师 | TIER_3 / `CASTER` (`corecaster`) | 精1 Lv.55 | 无 | — | `char_505_rcast#1` | 无(`NONE`) |
| `char_506_rmedic` | 预备干员-后勤 | TIER_3 / `MEDIC` (`physician`) | 精1 Lv.55 | 无 | — | `char_506_rmedic#1` | 无(`NONE`) |
| `char_507_rsnipe` | 预备干员-狙击 | TIER_3 / `SNIPER` (`fastshot`) | 精1 Lv.55 | 无 | — | `char_507_rsnipe#1` | 无(`NONE`) |
| `char_514_rdfend` | 预备干员-重装 | TIER_3 / `TANK` (`protector`) | 精1 Lv.55 | 无 | — | `char_514_rdfend#1` | 无(`NONE`) |
| `char_600_cpione` | 预备干员-先锋 | TIER_4 / `PIONEER` (`pioneer`) | 精2 Lv.70 | 冲锋号令·α型 (`skcom_charge_cost[1]`)<br>冲锋号令·β型 (`skcom_charge_cost[2]`)<br>冲锋号令·γ型 (`skcom_charge_cost[3]`) | — | `char_600_cpione#1` | 无(`NONE`) |
| `char_601_cguard` | 预备干员-近卫 | TIER_4 / `WARRIOR` (`fearless`) | 精2 Lv.70 | 攻击力强化·α型 (`skcom_atk_up[1]`)<br>攻击力强化·β型 (`skcom_atk_up[2]`)<br>攻击力强化·γ型 (`skcom_atk_up[3]`) | — | `char_601_cguard#1` | 无(`NONE`) |
| `char_602_cdfend` | 预备干员-重装 | TIER_4 / `TANK` (`protector`) | 精2 Lv.70 | 防御力强化·α型 (`skcom_def_up[1]`)<br>防御力强化·β型 (`skcom_def_up[2]`)<br>防御力强化·γ型 (`skcom_def_up[3]`) | — | `char_602_cdfend#1` | 无(`NONE`) |
| `char_603_csnipe` | 预备干员-狙击 | TIER_4 / `SNIPER` (`fastshot`) | 精2 Lv.70 | 攻击力强化·α型 (`skcom_atk_up[1]`)<br>攻击力强化·β型 (`skcom_atk_up[2]`)<br>攻击力强化·γ型 (`skcom_atk_up[3]`) | — | `char_603_csnipe#1` | 无(`NONE`) |
| `char_604_ccast` | 预备干员-术师 | TIER_4 / `CASTER` (`corecaster`) | 精2 Lv.70 | 战术咏唱·α型 (`skcom_magic_rage[1]`)<br>战术咏唱·β型 (`skcom_magic_rage[2]`)<br>战术咏唱·γ型 (`skcom_magic_rage[3]`) | — | `char_604_ccast#1` | 无(`NONE`) |
| `char_605_cmedic` | 预备干员-医疗 | TIER_4 / `MEDIC` (`physician`) | 精2 Lv.70 | 治疗强化·α型 (`skcom_heal_up[1]`)<br>治疗强化·β型 (`skcom_heal_up[2]`)<br>治疗强化·γ型 (`skcom_heal_up[3]`) | — | `char_605_cmedic#1` | 无(`NONE`) |
| `char_606_csuppo` | 预备干员-辅助 | TIER_4 / `SUPPORT` (`slower`) | 精2 Lv.70 | 战术咏唱·α型 (`skcom_magic_rage[1]`)<br>战术咏唱·β型 (`skcom_magic_rage[2]`)<br>战术咏唱·γ型 (`skcom_magic_rage[3]`) | — | `char_606_csuppo#1` | 无(`NONE`) |
| `char_607_cspec` | 预备干员-特种 | TIER_4 / `SPECIAL` (`executor`) | 精2 Lv.70 | 一击即退·α型 (`skcom_born_up[1]`)<br>一击即退·β型 (`skcom_born_up[2]`)<br>一击即退·γ型 (`skcom_born_up[3]`) | — | `char_607_cspec#1` | 无(`NONE`) |
