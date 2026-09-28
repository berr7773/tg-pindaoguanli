# 自有服务器部署

服务器版保留现有 React 页面和 Hono 业务接口，把 Cloudflare 基础设施替换为：

| 原组件 | 服务器版 |
|---|---|
| Worker HTTP | Node.js API 容器 |
| D1 | PostgreSQL 16 |
| Cloudflare Queue | PostgreSQL `production_jobs` 任务表 |
| Queue Consumer | 独立 `ai-worker` 容器 |
| Cron Trigger | 独立 `scheduler` 容器 |
| Worker Assets | Nginx 静态文件 |
| R2 | 可继续使用 R2，或改成本地 Docker volume |

AI 任务不会自动重试。执行失败时任务进入 `FAILED`，仍由后台手动重试。数据库队列的租约只用于进程崩溃后的任务状态核对，不会把已失败的生成任务重新执行。

## 1. 服务器准备

建议 Ubuntu 24.04、2 核 4 GB 起步，并安装 Docker Engine、Docker Compose Plugin 和 Git。防火墙只开放 SSH、HTTP 和 HTTPS，不要把 PostgreSQL 的 5432 端口暴露到公网。

```bash
git clone https://github.com/berr7773/tg-pindaoguanli.git /opt/tg-channel-console
cd /opt/tg-channel-console
cp .env.server.example .env
openssl rand -hex 32
```

把最后一条命令生成的随机值填入 `.env` 的 `POSTGRES_PASSWORD`。`.env` 不应提交到 Git。

已有线上数据时，首次切换建议把 `STORAGE_DRIVER` 改为 `s3` 并填写 R2 的 S3 凭据。这样历史缩略图无需搬迁；确认稳定后再决定是否迁到本地磁盘。

## 2. 首次启动

```bash
docker compose build
docker compose up -d postgres api
docker compose ps
curl http://127.0.0.1/health
```

`api` 启动前会自动执行 PostgreSQL 结构迁移。全新系统可直接启动其余服务：

```bash
docker compose up -d
docker compose logs -f --tail=100 api ai-worker scheduler
```

## 3. 迁移现有 D1 数据

先保持旧 Worker 正常运行，在本地仓库导出生产 D1：

```bash
cd worker
npx wrangler d1 export tg-guanlipindao-db-production --remote --env production --output ../d1-export.sql
```

切流维护窗口开始后，停止用户提交新生成任务并再次导出最终数据。把导出文件传到服务器项目目录，再执行一次性覆盖导入：

```bash
cd /opt/tg-channel-console
docker compose run --rm \
  -e ALLOW_D1_IMPORT=true \
  -v "$PWD/d1-export.sql:/tmp/d1-export.sql:ro" \
  api node dist/import-d1.js /tmp/d1-export.sql
docker compose up -d
```

导出文件包含账号数据、Bot Token 和 AI API Key。导入完成并确认备份无误后，应从服务器工作目录删除 `d1-export.sql`，且不要提交到 Git。

导入工具按 D1 和 PostgreSQL 的共同列迁移数据，目标业务表会先清空，因此只用于首次切换。迁移时仍为 `RUNNING` 的 AI 任务会变成失败任务并释放 Key 并发，需要在日志页手动重试；`QUEUED` 任务会在导入时写入新的数据库任务队列。

## 4. 验收与切流

先通过临时 HTTPS 域名验收。生产容器会给登录 Cookie 设置 `Secure`，因此不要用纯 HTTP 的服务器 IP 测试登录：

1. 登录、用户空间和分类数据正确。
2. 新建一条标题任务，确认 `ai-worker` 执行并正确释放 API Key 并发。
3. 测试正文、图片、手动重试和图片访问。
4. 测试一个频道的 Telegram 手动发送。
5. 确认 `scheduler` 每两分钟执行一次，且分类周期发布规则正确。

正式切流前，在 Cloudflare 控制台删除旧 Worker 的 Cron Trigger，并移除生产 Queue 的 Consumer，防止新旧两套调度器同时发送内容。随后把业务域名 DNS 指向服务器，并通过 Cloudflare 代理或服务器证书提供 HTTPS。验证稳定后再关闭旧 `workers.dev` 入口。

## 5. GitHub 自动部署

迁移完成后，在 GitHub 仓库设置变量：

```text
DEPLOY_TARGET=server
```

并设置 Actions Secrets：

```text
SERVER_HOST       服务器 IP 或域名
SERVER_PORT       SSH 端口，可留空表示 22
SERVER_USER       SSH 用户
SERVER_SSH_KEY    SSH 私钥全文
SERVER_PATH       部署目录，可留空表示 /opt/tg-channel-console
```

先在服务器部署目录手工保留 `.env`。之后推送 `main` 时，Actions 会上传代码并执行 `docker compose up -d --build --remove-orphans`；设置 `DEPLOY_TARGET=server` 后不会再部署旧 Cloudflare Worker。

## 6. 运维命令

```bash
# 查看状态和日志
docker compose ps
docker compose logs -f --tail=200 api ai-worker scheduler

# 更新并重建
git pull
docker compose up -d --build --remove-orphans

# PostgreSQL 备份
docker compose exec -T postgres pg_dump -U tgapp -d tgapp -Fc > backup.dump

# 本地图片 volume 备份
docker run --rm -v tg-channel-console_media_data:/data -v "$PWD:/backup" alpine \
  tar -czf /backup/media-backup.tgz -C /data .
```

不要横向启动多个 `scheduler`。代码有 PostgreSQL advisory lock 防重，但保持单实例更容易排查。`ai-worker` 可以横向扩容，每个 API Key 的 `running_count < max_concurrency` 条件仍在数据库中原子控制。

## 7. 回滚

切流后的短期内保留旧 Worker、D1 和 R2。需要回滚时先停止服务器的 `scheduler` 与 `ai-worker`，再恢复旧 Queue Consumer、Cron Trigger 和 DNS。不要让两套调度器同时在线，否则可能重复发送频道内容。
