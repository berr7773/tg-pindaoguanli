# 自有服务器部署

生产环境由以下组件组成：

| 组件 | 作用 |
|---|---|
| `web` | Nginx 静态前端和 API 反向代理 |
| `api` | Node.js + Hono HTTP API |
| `postgres` | PostgreSQL 16 业务数据和 `production_jobs` 任务表 |
| `ai-worker` | 独立 AI 任务执行器 |
| `scheduler` | 独立定时发布调度器 |
| Cloudflare R2 | 项目专用 AI 图片存储，服务器通过 S3 兼容接口访问 |

AI 任务不会自动重试。执行失败时任务进入 `FAILED`，仍由后台手动重试。数据库队列的租约只用于进程崩溃后的任务状态核对，不会把已失败的生成任务重新执行。文本接口支持 OpenAI Chat 兼容、Anthropic Messages 和 Google Gemini；图片接口支持返回 `data[].url` 或 `data[].b64_json` 的同步接口（包括 OpenAI Images、腾讯 TokenHub Seedream）、Google Gemini 和阿里云 DashScope 异步协议。

## 1. 服务器准备

建议 Ubuntu 24.04、2 核 4 GB 起步，并安装 Docker Engine、Docker Compose Plugin 和 Git。防火墙只开放 SSH、HTTP 和 HTTPS，不要把 PostgreSQL 的 5432 端口暴露到公网。

```bash
git clone https://github.com/berr7773/tg-pindaoguanli.git /opt/tg-channel-console
cd /opt/tg-channel-console
cp .env.server.example .env
openssl rand -hex 32
```

把最后一条命令生成的随机值填入 `.env` 的 `POSTGRES_PASSWORD`。`.env` 不应提交到 Git。

正式环境还需要配置 R2：`STORAGE_DRIVER=s3`，并填写项目专用的 `S3_ACCESS_KEY_ID` 和 `S3_SECRET_ACCESS_KEY`。该凭据只授予 `tg-guanlipindao-media-production` 桶的对象读写权限。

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

## 3. 验收

先通过临时 HTTPS 域名验收。生产容器会给登录 Cookie 设置 `Secure`，因此不要用纯 HTTP 的服务器 IP 测试登录：

1. 登录、用户空间和分类数据正确。
2. 新建一条标题任务，确认 `ai-worker` 执行并正确释放 API Key 并发。
3. 测试正文、图片、手动重试和图片访问。
4. 测试一个频道的 Telegram 手动发送。
5. 确认 `scheduler` 每两分钟执行一次，且分类周期发布规则正确。

## 4. GitHub 自动部署

在 GitHub 仓库设置以下 Actions Secrets：

```text
SERVER_HOST       服务器 IP 或域名
SERVER_PORT       SSH 端口，可留空表示 22
SERVER_USER       SSH 用户
SERVER_SSH_KEY    SSH 私钥全文
SERVER_PATH       部署目录，可留空表示 /opt/tg-channel-console
```

先在服务器部署目录手工保留 `.env`。之后推送 `main` 时，Actions 会上传代码并执行 `docker compose up -d --build --remove-orphans`。

## 5. 运维命令

```bash
# 查看状态和日志
docker compose ps
docker compose logs -f --tail=200 api ai-worker scheduler

# 更新并重建
git pull
docker compose up -d --build --remove-orphans

# PostgreSQL 备份
docker compose exec -T postgres pg_dump -U tgapp -d tgapp -Fc > backup.dump

# 本地存储模式下的图片 volume 备份
docker run --rm -v tg-channel-console_media_data:/data -v "$PWD:/backup" alpine \
  tar -czf /backup/media-backup.tgz -C /data .
```

不要横向启动多个 `scheduler`。代码有 PostgreSQL advisory lock 防重，但保持单实例更容易排查。`ai-worker` 可以横向扩容，每个 API Key 的 `running_count < max_concurrency` 条件仍在数据库中原子控制。

## 6. 故障回滚

发布异常时，从 Git 中检出上一个稳定提交并重新执行 `docker compose up -d --build --remove-orphans`。数据库变更前先完成 PostgreSQL 备份；需要恢复数据时，先停止 `api`、`ai-worker` 和 `scheduler`，再恢复数据库和图片 volume，避免恢复期间继续写入。
