# ClawSync

将 [OpenClaw](https://openclaw.com) 存储在 VPS 上的每日日志自动同步到 Obsidian 每日笔记中。

## 工作流程

```
你 → OpenClaw 对话 → VPS 保存原始记录(.md) → ClawSync 同步 → Obsidian 每日笔记
```

## 功能

- **增量同步** — 基于文件列表 + mtime 对比，仅下载新增或修改的文件
- **自动合并** — 日志内容使用标记定位，更新时精确替换，不影响笔记其他内容
- **灵活路径** — 支持 `YYYY`/`MM`/`DD` 占位符，适配任意每日笔记目录结构
- **启动自动同步** — 打开 Obsidian 即自动拉取最新日志（可关闭）
- **手动同步命令** — Command Palette 中提供全量同步、强制同步今天/昨天
- **VPS 一键部署** — 附带全自动 `setup.sh`，Nginx + HTTPS + Token 认证

## 安装

### 1. VPS 端部署

在 VPS 上执行一键部署脚本：

```bash
# 使用域名（自动申请 Let's Encrypt 证书）
sudo ./vps-server/setup.sh --domain log.example.com --log-dir /path/to/logs

# 或使用 IP（自动生成自签名证书）
sudo ./vps-server/setup.sh --ip 203.0.113.10 --log-dir /path/to/logs

# 自定义端口和 Token
sudo ./vps-server/setup.sh --domain log.example.com --log-dir /path/to/logs --port 8443 --token your-secret
```

部署完成后会输出 VPS 地址和 Token，记下来用于插件配置。

### 2. Obsidian 插件安装

1. 下载 [最新 Release](https://github.com/Reno9527/clawsync/releases) 中的 `main.js`、`manifest.json`、`styles.css`
2. 在 Obsidian vault 中创建 `.obsidian/plugins/clawsync/` 目录
3. 将下载的文件复制到该目录
4. 在 Obsidian 设置 → 第三方插件 中启用 ClawSync

### 3. 插件配置

| 设置项 | 说明 | 示例 |
|--------|------|------|
| VPS 地址 | 部署脚本输出的地址 | `https://log.example.com` |
| API Token | 部署脚本输出的 Token | `75af44...` |
| 每日笔记路径模板 | 支持 YYYY/MM/DD 占位符 | `0. 周期笔记/YYYY/Daily/MM/YYYY-MM-DD` |
| 日志标题 | 日志在笔记中的 section 标题 | `## openclaw日志` |
| 启动时自动同步 | 打开 Obsidian 时自动同步 | 开/关 |

## 使用

### 命令面板 (Ctrl/Cmd + P)

- **Sync VPS Logs** — 全量增量同步（对比文件列表，仅下载变化的文件）
- **Sync VPS Logs (Force Today)** — 强制重新下载今天的日志
- **Sync VPS Logs (Force Yesterday)** — 强制重新下载昨天的日志

### 同步逻辑

1. 获取 VPS 文件列表（Nginx autoindex JSON）
2. 与本地同步记录对比 mtime
3. 仅下载新增或 mtime 变化的 `.md` 文件
4. 写入对应日期的每日笔记（自动创建目录和文件）
5. 已有日志内容通过 `<!--vps-log-start-->` / `<!--vps-log-end-->` 标记精确替换

## VPS 端原理

部署脚本会配置 Nginx 提供两个接口：

- `GET /logs/` — 返回 JSON 格式的文件列表（带 mtime）
- `GET /logs/{filename}` — 下载指定文件

所有请求需携带 `Authorization: Bearer <token>` 认证头。通过 HTTPS 加密传输。

```bash
# 验证部署
curl https://your-vps.com/logs/ -H 'Authorization: Bearer your-token'
```

## 开发

```bash
npm install       # 安装依赖
npm run dev       # 开发模式（带 sourcemap）
npm run build     # 生产构建
```

## License

[MIT](LICENSE)
