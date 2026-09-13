# 生产部署

身份是后台自己的账号密码和 D1 会话，不依赖 Cloudflare Access。

```text
登录页 → 用户名/密码 → Worker 校验 PBKDF2 → HttpOnly Cookie
      → 按当前用户的 workspace_id 读写 D1
```

生产 Worker 名：**`tg-guanlipindao`**。前端构建产物和 `/api` 在同一个 Worker 上（Cookie `SameSite=Lax`）。

配置在 `worker/wrangler.toml` 的 `[env.production]`：D1 `tg-guanlipindao-db-production`、R2 `tg-guanlipindao-media-production`、Queue `tg-guanlipindao-dispatch-production`。本地 `wrangler dev` 不要加 `--env production`。

## 1. GitHub → Cloudflare（推荐）

推送 `main` 后，`.github/workflows/deploy.yml` 会构建前端、应用 D1 迁移、部署 Worker。

仓库需要密钥 **`CLOUDFLARE_API_TOKEN`**：

1. 打开 [API Tokens](https://dash.cloudflare.com/profile/api-tokens)
2. 用 **Edit Cloudflare Workers** 模板创建
3. 权限需覆盖 Workers、D1、R2、Queues（以及已绑定的 KV）
4. 在仓库 Settings → Secrets and variables → Actions 里填入该 token

本机已登录 Wrangler 时，也可以直接发一次生产：

```bash
npm run deploy
```

打开 `https://tg-guanlipindao.<子域>.workers.dev`。生产环境变量 `ENVIRONMENT=production` 会给会话 Cookie 加上 `Secure`。

## 2. 首次初始化

数据库迁移完成、站点可访问后，由负责人打开后台。没有账号时会显示「初始化总控账号」：显示名称、登录账号、至少 8 位密码。该账号写入 `platform_admins`。

已有任何账号后，初始化接口会拒绝再次执行。

## 3. 日常账号

总控进入「用户管理」：

- 新建：显示名称、全站唯一的登录账号、初始密码。
- 编辑：登录账号、显示名称；新密码留空则不改。重置密码后，该用户需重新登录。
- 删除：永久删除该用户及其全部数据。不能删除总控。

每个普通用户登录后只看到自己的分类和内容。总控可用右上角切换查看。

## 4. 系统设置

总控在「系统设置」填写阿里云兼容接口：

- `baseUrl`（HTTPS）
- API Key（只在服务端保存，前端只知道有没有配）
- 文本模型、图像模型
- 缩略图宽高（默认 1200×675）

侧栏颜色所有登录用户都能看；修改外观也走系统设置。

## 5. 验收

- 未登录访问业务 API → `401`
- 普通用户改 `X-Tenant-Id` 指向别人的空间 → `403 workspace_forbidden`
- 普通用户调 `POST/PATCH/DELETE /api/users` 或读写 AI 配置 → `403`
- 总控可列出用户、进入其数据、编辑账号与重置密码
- 注销后服务端会话删除，原 Cookie 不能继续用
- 二级分类完成缩略图后出现在帖子库；间隔大于 0 时，Cron 会按间隔自动发未发帖
