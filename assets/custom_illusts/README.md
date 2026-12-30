# 自定义立绘替换目录（`assets/custom_illusts/`）

本目录用于为缺少官方资源（或你想自定义替换）的干员提供本地 `.png` 立绘，**无需解包或重打包 Unity AssetBundle**。

## 使用方法

1. 将透明背景或普通 RGBA `.png` 文件放入本目录，按以下优先级自动匹配：
   1. `<illustId>.png`（例如 `illust_char_618_acrbot_2.png`、`illust_char_618_acrbot_1.png`）
   2. `<charId>.png`（例如 `char_618_acrbot.png`）
   3. `assets/custom_illusts/illust_fallback.json` 中 `overrides` 字段显式指定的映射（默认已将 `illust_char_618_acrbot_2` 映射到 `_placeholder.png`）
2. 当目标干员立绘在客户端清单中缺失且没有匹配到本地 `.png` 时，原生模块 `ak_mod.dll`（`illust_fallback`）会自动回退到 **阿米娅**（精一 `illust_char_002_amiya_1` / 精二 `illust_char_002_amiya_2`），防止换装页抛出 `NullReferenceException` 卡死。
3. 如需让**所有**缺失立绘都显示占位图 `_placeholder.png` 而不是阿米娅，将 `assets/custom_illusts/illust_fallback.json` 中的 `missing_use_placeholder_png` 改为 `true` 即可。

## 重新生成占位图

```powershell
python scripts/generate-placeholder-illust.py
```

`_placeholder.png` 为 `1024×1024` 透明底 RGBA PNG，由纯 Python 标准库生成。
