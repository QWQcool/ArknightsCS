# `ak-native` 方案 C 改良双 DLL 架构与扩展指南

`ak-native/` 基于 MIT 开源框架 [Mr-Courage/il2cpp-mod-template](https://github.com/Mr-Courage/il2cpp-mod-template) 改造，采用**系统加载器壳 + 可热重载业务 DLL**（方案 C 改良双 DLL），兼顾：
- 零外部手动映射注入器（由 `hgdownloadsdk.dll` 导入表在进程启动时随 Windows `Ldr` 自动加载）；
- 解除无 STL 枷锁（两枚 DLL 均由系统加载器初始化 CRT/TLS，可自由使用 C++20 STL、WinHTTP、JSON 解析）；
- **不关游戏秒级热重载**（Shadow Copy 副本加载 + `Ctrl+Shift+R` 快捷键）。

## 1. 双 DLL 分工与 ABI

| 模块 | 产物路径 | 职责 |
| :--- | :--- | :--- |
| 稳定底座壳 | `ak-native/build/ak_bootstrap.dll` | 导出 `_ak_bootstrap_init` 供 LIEF 写入 `hgdownloadsdk.dll` 导入表；解析 `ak_native.ini`；按 `enable_imgui` 开关安装 DX11 `Present` Hook 与 ImGui 1.91.0 中文上下文；注册 `exit_guard` 退出守护；负责 Shadow Copy 热重载 `ak_mod.dll`。 |
| 业务热重载 DLL | `ak-native/build/ak_mod.dll` | 导出 `AkMod_Init/Tick/OnGameThread/DrawTabs/Shutdown/OnFrame`；集成 `il2cpp_core` 反射层、非阻塞 WinHTTP `:8444` Admin 客户端、原生立绘兜底/本地 PNG 替换、6 个中文 ImGui 面板 Tab 与内置 IL2CPP 工具箱（类浏览器 / 对象 / 调用 / 监视 / 热键 / Dumper）。 |

共享 C-ABI 定义见 `ak-native/src/shared/ak_abi.h`。

## 2. `ak_native.ini` 配置项

`scripts/setup-pc.ps1` 会在游戏目录自动生成 `ak_native.ini`（模板见 `ak-native/ak_native.ini.example`）：

- `server_url`：本地游戏服地址（默认 `http://127.0.0.1:8443`）
- `admin_url`：隔离管理/Web GM 端口（默认 `http://127.0.0.1:8444`）
- `enable_imgui`：`1` 启用游戏内 DX11 ImGui 覆盖层（按 `Insert` 开关）；**若 AntiCheatExpert 或显卡驱动与 DX11 Present Hook 冲突，改为 `0` 即可完全关闭 DX11 Hook**，此时原生立绘兜底与 `:8444` 网页端 Web GM 仍可正常使用
- `enable_illust_fallback`：`1` 启用原生立绘缺失回退（默认回退阿米娅 `char_002_amiya`）与本地 `.png` 替换
- `mod_dll_path`：指向 `D:\ArknightsCS\ak-native\build\ak_mod.dll`（加载时自动拷贝到 `%TEMP%\ak_mod_<pid>_<gen>.dll`，因此在游戏运行时直接重编 `ak-native/build/ak_mod.dll` 不会触发文件锁冲突）
- `custom_illust_dir`：指向 `D:\ArknightsCS\assets\custom_illusts`
- `toggle_key`：虚拟键码，默认 `45`（`VK_INSERT`）

## 3. 热重载与编译工作流

```powershell
# 首次构建（自动通过 scripts/setup-toolchain.ps1 解析便携 Zig 0.17.0 或 MinGW-w64）
.\scripts\build-native.ps1 -Clean

# 开发期仅增量重编业务 DLL（约 1~2 秒），然后在游戏内按 Ctrl+Shift+R 秒级热重载
.\scripts\build-native.ps1 -Target Mod
```

## 4. 与本地代理模式共存说明

`scripts/setup-pc.ps1` 支持三种安装模式：
- `-Mode Both`（默认）：同时注入本地代理 `florida-17.9.1.dll` 与 `ak_bootstrap.dll`。`patches/client_launcher.py` 会自动检测 `ak_bootstrap.dll` + `enable_illust_fallback=1` 并跳过 Frida 侧 `illust_fallback.js`，避免重复 Hook 同一 IL2CPP 函数。
- `-Mode Frida`：仅注入代理与 Frida 脚本，不加载 `ak_bootstrap.dll`。
- `-Mode Native`：仅注入 `ak_bootstrap.dll`（零 Frida，适合配合自定义网络环境或纯本地工具箱研究）。

## 5. 自定义研究扩展点

- `ak-native/src/mod/battle_trainer.cpp` 已与 `http://127.0.0.1:8444/api/admin/trainer/state` 实现双向状态与指令队列同步；
- 可使用游戏内 **IL2CPP 工具箱** Tab（类浏览器 / 对象检查 / 字段监视 / Dumper）在本地测试环境自行检索目标类名与方法签名，并在 `battle_trainer.cpp` 预留的生命周期钩子中挂载自定义单机实验逻辑；所有新装 detour 需在 `Shutdown()` 中调用 `il2cpp::hook::RemoveAllDetours()` 以确保热重载安全。
