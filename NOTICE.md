# 致谢与授权声明（NOTICE）

`ArknightsCS` 是一个面向个人学习、本地单机机制研究与集成战略（肉鸽）体验增强的自主维护项目。本项目**不包含、不分发**任何鹰角网络（Hypergryph）的游戏客户端本体或美术资源；为便于个人离线学习与开箱直玩，仓库随附了 `ak-server/res/excel/` 离线 JSON 数据表快照（仍可通过 `scripts/sync-gamedata.py` 在本机自行更新），其全部版权归鹰角网络（Hypergryph）所有。

## 上游项目致谢与授权说明

1. **OpenBachelorS** ([`pfyy/OpenBachelorS`](https://github.com/pfyy/OpenBachelorS))
   - 构成 `ak-server/` 的主服务端框架基础（S 端）。
   - 上游仓库本身未附加标准开源许可证文件；本项目维护者已联系原作者并获得明确授权在 `ArknightsCS` 中进行自主维护与公开迭代。原作者保留上游原始代码的全部权利。

2. **OpenBachelorC** ([`pfyy/OpenBachelorC`](https://github.com/pfyy/OpenBachelorC))
   - 曾作为项目早期 `client/` 子模块，构成 Windows PC / 模拟器 / 移动端客户端 Frida 代理与启动器基线（C 端）；后续已全面迁移至纯原生双 DLL 方案（`ak-native/`）并移除该子模块，此处保留对上游原项目与作者的完整致谢。
   - 原作者保留上游原始代码的全部权利。

3. **openbachelors-roguelike** ([`DDD27433/openbachelors-roguelike`](https://github.com/DDD27433/openbachelors-roguelike))
   - 构成 `ak-server/` 中六期集成战略（肉鸽）增强逻辑（`bp_rlv2.py`、`r*.py`、`rlv2_data.json` 与模拟测试套件）。
   - 该部分代码以 **GNU General Public License v3.0 (GPL-3.0)** 发布，完整许可证副本保留在 [ak-server/LICENSE.roguelike-GPLv3](ak-server/LICENSE.roguelike-GPLv3)。

4. **il2cpp-mod-template** ([`Mr-Courage/il2cpp-mod-template`](https://github.com/Mr-Courage/il2cpp-mod-template))
   - 构成 `ak-native/` 原生 C++ DLL 架构基础（`il2cpp_core`、DX11 `Present` Hook、跨线程队列、`exit_guard` 与内置 IL2CPP 工具箱）。
   - 以 **MIT License** 发布，许可证副本保留在 [ak-native/LICENSE.il2cpp-mod-template](ak-native/LICENSE.il2cpp-mod-template)。

5. **Dear ImGui** ([`ocornut/imgui`](https://github.com/ocornut/imgui), v1.91.0)
   - 用于 `ak-native/` 游戏内中文菜单面板与 DPS 浮窗。
   - 以 **MIT License** 发布，许可证副本保留在 [ak-native/third_party/imgui/imgui-1.91.0/LICENSE.txt](ak-native/third_party/imgui/imgui-1.91.0/LICENSE.txt)。

6. **其他开源数据、工具与设计参考**
   - **ArknightsGameData** ([`Kengxxiao/ArknightsGameData`](https://github.com/Kengxxiao/ArknightsGameData))：用于 `scripts/sync-gamedata.py` 社区数据表与版本镜像同步。
   - **UnityPy** ([`K0lb3/UnityPy`](https://github.com/K0lb3/UnityPy), MIT) & **Spine Runtimes 3.8 WebGL** ([`EsotericSoftware/spine-runtimes`](https://github.com/EsotericSoftware/spine-runtimes))：用于本机按需解包官方资源与启动器动态 Spine 2D 渲染。
   - **ArkDPS** ([`ChildeRolando/ArkDPS`](https://github.com/ChildeRolando/ArkDPS))：为局内实时 DPS 统计口径与独立伴侣展示形态提供设计参考。

## 免责声明

- 本项目仅限本地单机学习与研究使用，严禁任何商业用途，严禁用于联网/官服/B 服正式账号作弊或破坏游戏平衡。
- 游戏角色、数值表、美术与世界观版权均归上海鹰角网络科技有限公司（Hypergryph）所有。
