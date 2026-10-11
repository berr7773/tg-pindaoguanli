# 频道运营中心

Telegram 频道运营后台。按**两级分类**管机器人、按钮、频道，通过可配置的 AI 接口写标题、正文和横版缩略图，成稿进帖子库，可手动或按间隔发到 Telegram。

## 生产部署

项目使用自有服务器上的 Docker Compose 部署。运行组件包括 PostgreSQL、Node.js API、AI 执行器、定时调度器和 Nginx Web 前端；AI 图片继续保存在项目专用的 Cloudflare R2 桶中。

部署、备份和运维步骤见 [docs/SERVER_DEPLOYMENT.md](docs/SERVER_DEPLOYMENT.md)。

代码仓库：[berr7773/tg-pindaoguanli](https://github.com/berr7773/tg-pindaoguanli)。推送 `main` 后，GitHub Actions 会通过 SSH 自动部署到正式服务器。

第一次打开全新环境时初始化总控，再到系统设置配置 AI API Key。

## 能做什么

- **一级分类**：人设与内容策略、机器人、按钮模板（含静默发送；按钮每行两个）。
- **二级分类**：频道、内容生产、帖子库。生产只在二级进行，机器人和模板从一级只读继承。
- **内容生产**：主题 → 标题 → 文章 → 缩略图，失败可重试；缩略图队列会自动恢复。
- **帖子库**：待发送 / 已发送。二级可设发送间隔，定时任务按间隔自动发最早一条未发帖。
- **生成日志**：分页查看成功/失败，可一键清空当前空间的日志（不影响帖子）。
- **用户隔离**：一个账号一个数据空间。总控可新建、编辑（登录账号 / 显示名称 / 重置密码）、删除用户，并可切换查看任意用户数据。

## 结构

npm workspaces，三块：

| 目录 | 技术 | 作用 |
|------|------|------|
| `web/` | Vite + React 18 + Ant Design | 管理后台，`http://localhost:5173`，`/api` 代理到服务器 API |
| `core/` | Hono 业务核心 | API 路由和共用业务逻辑，由服务器运行时加载 |
| `server/` | Node.js + PostgreSQL | API 运行时、数据库任务执行器、定时调度器和 R2 存储适配 |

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
系统设置                ← 侧栏外观；按租户配置文本与图片 AI 接口
```

- 点「分类管理」进总览；点名称进工作台；箭头只展开/收起。
- 侧栏锁在窗口高度，主区单独滚动。

## 本地运行

```bash
npm install
npm run db:migrate:server
npm run dev:server   # http://localhost:8787
# 另开终端
npm run dev:web      # http://localhost:5173
# 按需再开两个终端
npm run dev:ai-worker
npm run dev:scheduler
```

首次打开若没有账号，会要求**初始化总控**（显示名称、登录账号、至少 8 位密码）。之后总控在「用户管理」里给其他人开账号。

本地开发需要可访问的 PostgreSQL，并在 `.env` 中配置连接信息。改库结构后执行 `npm run db:migrate:server`。

## 鉴权与隔离

- 用户名/密码 → PBKDF2-SHA-256（10 万次）→ `HttpOnly` Cookie `tg_session`（7 天）。
- 普通用户只能访问自己的 `workspace_id`；伪造 `X-Tenant-Id` 会 `403 workspace_forbidden`。
- 总控可切任意用户空间。删除用户是硬删除（账号、会话、分类、资源、AI 产物和本地图片）。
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

独立 `scheduler` 容器按 `SCHEDULER_INTERVAL_SECONDS` 执行：

1. 恢复卡住的缩略图任务  
2. 按各二级分类的发送间隔，自动发布到期未发帖

生产环境保持单个 `scheduler` 实例；PostgreSQL advisory lock 会阻止同一轮任务重复执行。

## 校验

```bash
npm run typecheck
npm run build
```
