# 服务器邮件索引与聊天只读入口

服务器入口：server/tools/query-server-mail-index.cjs。与本地入口共用查询实现，每次查询前增量同步真实 IMAP，再通过 SQLite 地址索引定位并读取匹配正文。没有页面、HTTP 接口、发送或定时收信任务。

首次部署记录（2026-12-22）：release 为 /opt/kol-campaign-os/releases/20261222-mail-index-a8cc6fe，工具代码提交 a8cc6fe170911e4e2639ceaba1cf0324aba68f0c。正式入口已验证：撤销临时管理员权限后，仍可查询完整往来且无需重读旧信封。

## 固定配置

- 环境文件固定为 /etc/kol-campaign-os/kol-campaign-os.env，读取失败立即报错，不回退到 release 中的 .env。
- 持久化索引固定为 /var/lib/kol-campaign-os/mail-address-index/，目录 kolapp:kolapp 0700、文件 0600，位于 release 和网站静态目录之外。忽略本地目录覆盖环境变量。
- 运行用户 kolapp；owner_user_id 和我方邮箱只能由 root 管理的启动器指定。标准输入不能更改查询归属、路径或执行命令。
- 独立 Node.js 24 运行时供该工具使用。主服务继续使用 /usr/bin/node，不修改其运行时。版本和官方 SHA-256 见 deploy/mail-index-runtime.json。
- 原有 sudo 规则继续仅允许 codexdiag 无参数运行 /usr/local/bin/kol-read-email-correspondence，以 kolapp 身份执行。不得授予通用 node、shell 或读取环境文件的长期权限。

## 发布步骤

1. 按 AGENTS.md 用新的 release 发布：本地测试、提交并推送；从当前生产 release 创建新 release，仅叠加已审阅的工具文件。不要把本地无关改动一并发布。
2. 备份生产数据库；只读审阅迁移状态。本功能没有业务数据库迁移，只在独立目录建立元数据缓存。未执行的其他迁移不得顺带上线。
3. 从 Node.js 官方 HTTPS 地址下载清单指定的运行时，按清单 SHA-256 验证；在主机检查 glibc 兼容及内置 SQLite。安装目录与 node24 符号链接应由 root 管理且不可由诊断账号写入。
4. 在待发布 release 上，使用独立 Node.js 24 运行相关测试。不要替换 /usr/bin/node，也不要修改或重启 /opt/webhook-service。
5. 创建持久化索引目录。可用 node:sqlite 的 backup 对本地已有索引创建一致性快照，通过 SSH 传至权限 0700 的暂存目录；确认 scope 与服务器实际 owner、邮箱记录、账号、主机及端口完全相符，清除副本租约、检查 integrity_check 后以 0600 安装。不得复制 .env、授权码或正文。也可不导入，由首次查询建立索引。
6. 将当前固定启动器备份到本次部署备份目录，用 deploy/kol-query-mail-index.example 替换并填写已核实的 OWNER_ID。文件 root:root 0755；使用已校验的现有 sudo 规则。新启动器最多运行 30 分钟，适配首次建索引，超时后已提交索引可供下次续传。
7. 原子切换 current 到新 release，按主系统发布规则重启并验证 kol-campaign-os.service。回滚时优先切回旧 release，并还原旧启动器；元数据缓存不影响业务数据库，不修改已有业务数据。
8. 从 codexdiag 实际调用固定入口，验证目标邮箱结果、增量元数据读取数和已读状态；重复查询应避免全扫旧信封。只读确认 feishu-webhook 仍在线、PID 未变化且健康接口正常。
9. 撤销部署临时 sudo 并确认 root 操作被拒绝，固定只读查询仍可用。保留的仅是已授权的固定查询命令权限。

## 聊天查询

```powershell
'{"peer":"thekraemerlife@outlook.com","source":"imap","limit":100}' |
  ssh -i /path/to/authorized-key codexdiag@59.110.45.218 'sudo -n -u kolapp /usr/local/bin/kol-read-email-correspondence'
```

后续换电脑无需迁移索引，但新环境仍需使用已授权的服务器连接凭证；部署不会向任何未授权的聊天或电脑开放邮箱。无需在聊天中提供授权码。

返回字段与本地索引相同。正文、附件、邮箱授权码不缓存于索引。分页、邮件可见范围、UIDVALIDITY、删除与移动的行为见 local-mail-address-index.md。索引丢失时可重建，业务数据和邮箱原件不受影响。
