# 频道运营中心

Telegram 频道运营后台。按**两级分类**管机器人、按钮、频道，用阿里云 AI 写标题、正文和横版缩略图，成稿进帖子库，可手动或按间隔发到 Telegram。

## 生产部署

项目支持两种运行方式：原 Cloudflare Worker 部署，以及自有服务器上的 Docker Compose 部署。服务器版使用 PostgreSQL 数据库任务队列，不再依赖 Cloudflare Queues；API、AI 执行器和定时调度器相互独立。

服务器迁移、D1 数据导入、R2 复用和切流步骤见 [docs/SERVER_DEPLOYMENT.md](docs/SERVER_DEPLOYMENT.md)。Cloudflare 旧版部署说明见 [docs/PRODUCTION.md](docs/PRODUCTION.md)。

代码仓库：[berr7773/tg-pindaoguanli](https://github.com/berr7773/tg-pindaoguanli)。当前 Worker 名：**`tg-guanlipindao`**。在 GitHub 仓库变量 `DEPLOY_TARGET` 未设为 `server` 前，推送 `main` 仍会部署 Cloudflare，方便迁移期间保持线上服务。

1. 仓库密钥 `CLOUDFLARE_API_TOKEN`：Cloudflare 控制台 → [API Tokens](https://dash.cloudflare.com/profile/api-tokens) → 用 **Edit Cloudflare Workers** 模板创建（需含 Workers、D1、R2、Queues）。
2. 第一次打开线上地址，初始化总控，再到系统设置填阿里云 Key。

本地不要用 `--env production`。日常：`npm run dev:web` + `npm run dev:worker`。

详见 [docs/PRODUCTION.md](docs/PRODUCTION.md)。

## 能做什么

- **一级分类**：人设与内容策略、机器人、按钮模板（含静默发送；按钮每行两个）。
- **二级分类**：频道、内容生产、帖子库。生产只在二级进行，机器人和模板从一级只读继承。
- **内容生产**：主题 → 标题 → 文章 → 缩略图，失败可重试；缩略图队列会自动恢复。
- **帖子库**：待发送 / 已发送。二级可设发送间隔，定时任务按间隔自动发最早一条未发帖。
- **生成日志**：分页查看成功/失败，可一键清空当前空间的日志（不影响帖子）。
- **用户隔离**：一个账号一个数据空间。总控可新建、编辑（登录账号 / 显示名称 / 重置密码）、删除用户，并可切换查看任意用户数据。

## 结构

npm workspaces，两块：

| 目录 | 技术 | 作用 |
|------|------|------|
| `web/` | Vite + React 18 + Ant Design | 管理后台，`http://localhost:5173`，`/api` 代理到 Worker |
| `worker/` | Hono 业务核心 + Cloudflare Workers | 共用接口与业务逻辑；原 D1 / R2 / Queue 运行入口 |
| `server/` | Node.js + PostgreSQL | 自有服务器 API、数据库任务执行器、定时调度器和存储适配 |

产品页面叫「频道运营中心」，包名 `tg-category-console`。

## 怎么用（界面）

```
工作区
  分类管理              ← 一级总览 + 新建一级分类
    服务器              ← 一级工作台（机器人、按钮、策略）
      阿里云            ← 二级工作台（生产 / 帖子 / 频道）
      腾讯云
    + 新建一级分类
  生成日志
  用户管理（仅总控）
系统设置                ← 侧栏外观；总控可配阿里云 AI
```

- 点「分类管理」进总览；点名称进工作台；箭头只展开/收起。
- 侧栏锁在窗口高度，主区单独滚动。

## 本地运行

```bash
npm install
npm run db:migrate --workspace worker
npm run dev:worker   # http://localhost:8787
# 另开终端
npm run dev:web      # http://localhost:5173
```

首次打开若没有账号，会要求**初始化总控**（显示名称、登录账号、至少 8 位密码）。之后总控在「用户管理」里给其他人开账号。

本地 D1 数据在 `worker/.wrangler/state/`。改库结构后重新执行 `npm run db:migrate --workspace worker`。

## 鉴权与隔离

- 用户名/密码 → PBKDF2-SHA-256（10 万次，Cloudflare Workers 上限）→ `HttpOnly` Cookie `tg_session`（7 天）。
- 普通用户只能访问自己的 `workspace_id`；伪造 `X-Tenant-Id` 会 `403 workspace_forbidden`。
- 总控可切任意用户空间。删除用户是硬删除（账号、会话、分类、资源、AI 产物、R2 图）。
- 业务表仍用内部字段 `tenant_id` 分区，产品上叫「用户数据空间」，不再做多租户控制台。`/api/tenants` 已停用（`410`）。

详见 [docs/USER_DATA_ISOLATION.md](docs/USER_DATA_ISOLATION.md)。

## 主要 API

`/api` 与 `/api/v1` 两套前缀相同。浏览器走 Cookie，并带 `X-Tenant-Id`（当前空间）。

```text
POST   /api/auth/setup | login | logout
GET    /api/auth/me

GET|POST        /api/categories
PATCH|DELETE    /api/categories/:id
GET|POST|PATCH|DELETE  /api/categories/:id/{bots|channels|button-templates}

GET    /api/categories/:id/ai
POST   /api/categories/:id/ai/titles | articles | thumbnails
GET    /api/categories/:id/posts
POST   /api/categories/:id/posts/:postId/publish
DELETE /api/categories/:id/posts/:postId

GET|DELETE /api/generation-logs
GET|POST|PATCH|DELETE /api/users
GET|PUT  /api/ai-settings          # 仅总控
GET|PUT  /api/ui-settings
```

内容生产和发帖只接受**二级分类**。

## 定时任务

Worker Cron（本地 `wrangler.toml` 为每 15 分钟）会：

1. 恢复卡住的缩略图任务  
2. 按各二级分类的发送间隔，自动发布到期未发帖

本地 `wrangler dev` **不会自动跑 Cron**。需要时：

```bash
curl "http://localhost:8787/cdn-cgi/local/scheduled"
```

## 校验

```bash
npm run typecheck
npm run build
```
