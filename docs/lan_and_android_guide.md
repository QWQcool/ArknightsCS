# 局域网与 MuMu 12 / Android 接入指南

默认情况下，`ak-server` 游戏服（`:8443`）与隔离 Admin / Web GM（`:8444`）仅监听 `127.0.0.1`（仅本机可访问）。如需让同一局域网下的手机、平板或 **MuMu 12 模拟器** 接入本机私服，请按以下流程操作。

## 1. 一键切换局域网监听

使用 `scripts/setup-lan.ps1` 管理 `ak-server/conf/config.json` 中的监听地址（脚本**不会**自动修改 Windows 防火墙）：

```powershell
# 查看当前监听状态、本机活动局域网 IPv4 及连接地址（只读）
.\scripts\setup-lan.ps1 -Status

# 开启局域网游戏服监听（host=0.0.0.0，admin_host 保持 127.0.0.1）
.\scripts\setup-lan.ps1 -Enable

# 关闭局域网监听，恢复仅本机（host=127.0.0.1, admin_host=127.0.0.1）
.\scripts\setup-lan.ps1 -Disable
```

修改配置后，需重启 `ak-server`（例如 `.\scripts\start-server.ps1 -HostAddr 0.0.0.0 -Port 8443` 或重新运行 `start-pc.bat`）才会生效。

> [!WARNING]
> `scripts/start-server.ps1` 默认参数 `-HostAddr "127.0.0.1"` 会覆盖命令行绑定地址；手动启动时若需开放局域网，请传 `-HostAddr 0.0.0.0`（或通过 `python -m openbachelors.app` 读取 `config.json`）。`launch-pc.ps1` 会自动读取 `ak-server/conf/config.json` 中的 `host`。

## 2. 按需放行 Windows 防火墙（Private 网络）

在**管理员 PowerShell** 中按需执行（也可直接复制 `setup-lan.ps1` 打印的命令）：

```powershell
# 放行游戏服 TCP 8443（仅限专用/家庭网络 Private）
New-NetFirewallRule -DisplayName "ArknightsCS Game (8443)" -Direction Inbound -Protocol TCP -LocalPort 8443 -Action Allow -Profile Private

# 使用完毕后删除规则
Remove-NetFirewallRule -DisplayName "ArknightsCS Game (8443)"
```

## 3. MuMu 12 / Android 设备接入

假设 `.\scripts\setup-lan.ps1 -Status` 报告的宿主机局域网 IP 为 `192.168.1.100`，游戏端口为 `8443`：

1. **确保网络互通**：手机/平板与 PC 需处于同一 Wi-Fi / 局域网；MuMu 12 推荐使用桥接模式（可直接访问 `192.168.1.100:8443`）或确认 NAT 模式下宿主机可达（Android 模拟器常见网关地址也可测试 `10.0.2.2:8443`）。
2. **连通性自检**：在设备浏览器打开 `http://192.168.1.100:8443/openapi.json`，应能看到 FastAPI 接口定义 JSON。
3. **客户端重定向**：
   - **OpenBachelorG / 定制 APK**：将目标服务端地址指向 `http://192.168.1.100:8443`（`redirect_asset` 保持 `false`，让静态资源仍走官方 CDN）。
   - **局域网内其他 Windows PC 客户端**：运行 `.\scripts\setup-pc.ps1 -Mode Native -ServerUrl "http://192.168.1.100:8443"` 即可通过纯原生网络重定向直连宿主机私服（零 Frida、无需代理工具）。
   - **Android 第三方代理方案**：如使用第三方局域网代理脚本将 Android 流量转发至宿主机，请将目标游戏服设为 `192.168.1.100:8443` 并放行官方静态资源 CDN。
4. **存档与多用户**：`ak-server/conf/config.json` 中默认开启 `multi_user: true`，PC 端与移动端可使用各自 UID/账号互不干扰，也可在 Web GM 中管理。

## 4. `:8444` Admin / Web GM 安全说明

> [!CAUTION]
> **切勿在公网、校园网或不可信 Wi-Fi 中开放 `:8444` 端口！**

- **无内置鉴权**：`:8444`（`openbachelors.admin_app:app`）面向单机本地调试设计，**没有任何登录密码或 Token 校验**，拥有完整存档修改、资源发放、干员与肉鸽编辑权限。
- **默认隔离**：`scripts/setup-lan.ps1 -Enable` 默认强制将 `admin_host` 保持为 `127.0.0.1`，即使开放游戏服 `:8443` 也不会暴露 Web GM。
- **CORS 限制**：`admin_app.py` 的 CORS 策略仅放行 `^https?://(127\.0\.0\.1|localhost)(:\d+)?$`。
- 如确需在**完全可信的家庭私网**下通过另一台设备打开 Web GM，才可显式使用 `.\scripts\setup-lan.ps1 -Enable -ExposeAdmin`，并配合 `-Profile Private` 临时放行 `:8444`；调试结束后务必立即运行 `.\scripts\setup-lan.ps1 -Disable` 并移除防火墙规则。
