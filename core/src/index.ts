import { Hono } from 'hono';
import { cors } from 'hono/cors';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import { z } from 'zod';
import type { Database, JobQueue, ObjectStorage, PreparedStatement } from './platform.ts';
import { assertBotCanDeleteChannelMessages, CleanupError, clearBotWebhook, clearChannelCleanupLogs, createAdBlockRule, deleteAdBlockRule, drainPendingChannelCleanups, getChannelCleanup, handleTelegramWebhook, ownedPostMarker, reconnectChannelCleanup, recordOutboundMessage, setChannelCleanupMode, setCleanupLogRetention, syncBotWebhook, syncParentWebhooks, textWithOwnedMarker, updateAdBlockRule } from './channel-cleanup';
import { assertPublicUrl, clientSource, fetchCredentialed, fetchPublic, loginLockActive, nextLoginFailures, RestrictedUrlError, topicLooksLikeUrl } from './public-url';
import { compileTelegramCustomEmoji, prepareTelegramCaption, type TelegramCustomEmoji } from './telegram-emoji';

export { ownedPostMarker };

export interface MediaStoreProbe {
  endpoint: string;
  region: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
  forcePathStyle: boolean;
}

export interface Env {
  DB: Database;
  ENVIRONMENT?: string;
  ASSETS?: ObjectStorage;
  DELIVERY_QUEUE?: JobQueue;
  publicBaseUrl?: string;
  probeMediaStore?: (settings: MediaStoreProbe) => Promise<void>;
}

type TenantRole = 'SUPER_ADMIN' | 'OWNER' | 'ADMIN' | 'EDITOR' | 'VIEWER';
type AppEnv = { Bindings: Env; Variables: { tenantId: string; userId: string; username: string; displayName: string; workspaceId: string; tenantRole?: TenantRole; isSuperAdmin: boolean } };
type ResourceType = 'bots' | 'buttons' | 'channels' | 'button-templates';

const sessionCookie = 'tg_session';
const sessionMaxAge = 60 * 60 * 24 * 7;
const passwordIterations = 100_000;

const resourceTable: Record<ResourceType, string> = {
  bots: 'bots', buttons: 'buttons', channels: 'channels', 'button-templates': 'button_templates',
};

const resourceSchemas: Record<ResourceType, z.ZodObject<any>> = {
  bots: z.object({ name: z.string().trim().min(1).max(80), username: z.string().trim().max(80).optional().nullable(), token: z.string().trim().max(256).optional().nullable(), status: z.enum(['ACTIVE', 'INACTIVE', 'PENDING', 'ERROR']).optional() }),
  buttons: z.object({ name: z.string().trim().min(1).max(80), label: z.string().trim().min(1).max(80), url: z.string().url().max(500), sortOrder: z.number().int().min(0).max(9999).optional(), status: z.enum(['ACTIVE', 'INACTIVE', 'PENDING', 'ERROR']).optional() }),
  channels: z.object({ name: z.string().trim().min(1).max(120), username: z.string().trim().max(120).optional().nullable(), chatId: z.string().trim().min(1).max(80), accountKey: z.string().trim().max(120).optional().nullable(), isCollected: z.boolean().optional(), adCleanupEnabled: z.boolean().optional(), replacePreviousPush: z.boolean().optional(), pushTtlMinutes: z.number().int().min(1).max(1440).nullable().optional(), status: z.enum(['ACTIVE', 'INACTIVE', 'PENDING', 'ERROR']).optional() }),
  'button-templates': z.object({ name: z.string().trim().min(1).max(80), description: z.string().trim().max(240).optional().nullable(), silent: z.boolean().optional(), buttons: z.array(z.object({ label: z.string().trim().min(1).max(80), url: z.string().url().max(500), sortOrder: z.number().int().min(0).max(9999).optional() })).min(1).max(12), status: z.enum(['ACTIVE', 'INACTIVE', 'PENDING', 'ERROR']).optional() }),
};

const adBlockRuleSchema = z.object({
  matchType: z.enum(['BUTTON_URL', 'KEYWORD', 'AUTHOR_SIGNATURE', 'FULL_TEXT']),
  pattern: z.string().trim().min(2).max(300),
  enabled: z.boolean().optional(),
});

const channelAdminPermissionsSchema = z.object({
  isAnonymous: z.boolean().default(false),
  canPostMessages: z.boolean().default(false),
  canEditMessages: z.boolean().default(false),
  canDeleteMessages: z.boolean().default(false),
  canChangeInfo: z.boolean().default(false),
  canInviteUsers: z.boolean().default(false),
  canRestrictMembers: z.boolean().default(false),
  canManageVideoChats: z.boolean().default(false),
  canPostStories: z.boolean().default(false),
  canEditStories: z.boolean().default(false),
  canDeleteStories: z.boolean().default(false),
  canManageDirectMessages: z.boolean().default(false),
  canSendWelcomeMessages: z.boolean().default(false),
  canPromoteMembers: z.boolean().default(false),
});

const promoteChannelAdminSchema = z.object({
  userId: z.string().trim().regex(/^[1-9]\d*$/, 'Telegram 用户 ID 必须为正整数').refine((value) => Number.isSafeInteger(Number(value)), 'Telegram 用户 ID 超出安全范围'),
  permissions: channelAdminPermissionsSchema,
}).superRefine((value, context) => {
  const { isAnonymous: _, ...rights } = value.permissions;
  if (!Object.values(rights).some(Boolean)) context.addIssue({ code: z.ZodIssueCode.custom, path: ['permissions'], message: '至少选择一项管理员权限' });
});

type ChannelAdminPermissions = z.infer<typeof channelAdminPermissionsSchema>;
const channelAdminPermissionFields = [
  ['canPostMessages', 'can_post_messages', '发布消息'],
  ['canEditMessages', 'can_edit_messages', '编辑消息'],
  ['canDeleteMessages', 'can_delete_messages', '删除消息'],
  ['canChangeInfo', 'can_change_info', '更改频道信息'],
  ['canInviteUsers', 'can_invite_users', '邀请用户'],
  ['canRestrictMembers', 'can_restrict_members', '封禁成员'],
  ['canManageVideoChats', 'can_manage_video_chats', '管理视频聊天'],
  ['canPostStories', 'can_post_stories', '发布动态'],
  ['canEditStories', 'can_edit_stories', '编辑动态'],
  ['canDeleteStories', 'can_delete_stories', '删除动态'],
  ['canManageDirectMessages', 'can_manage_direct_messages', '管理频道私信'],
  ['canSendWelcomeMessages', 'can_send_welcome_messages', '发送欢迎消息'],
  ['canPromoteMembers', 'can_promote_members', '添加其他管理员'],
] as const satisfies ReadonlyArray<readonly [keyof ChannelAdminPermissions, string, string]>;

const categorySchema = z.object({
  name: z.string().trim().min(1).max(80),
  description: z.string().trim().max(240).optional().nullable(),
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional(),
  status: z.enum(['RUNNING', 'PAUSED', 'DRAFT']).optional(),
  parentId: z.string().trim().min(1).optional().nullable(),
  contentPrompt: z.string().trim().max(1200).optional().nullable(),
  contentFormat: z.enum(['BRIEF', 'STEPS', 'PITFALLS', 'COMPARE', 'TROUBLESHOOT']).optional().nullable(),
  publishIntervalHours: z.number().int().min(0).max(168).optional(),
});
const credentialsSchema = z.object({ username: z.string().trim().toLowerCase().regex(/^[a-z0-9_.-]{3,40}$/), password: z.string().min(8).max(128) });
const aiTaskReferenceSchema = z.object({ stage: z.enum(['TITLE', 'ARTICLE', 'THUMBNAIL']), id: z.string().min(1) });
type AiTaskReference = z.infer<typeof aiTaskReferenceSchema>;

function encodeBase64Url(bytes: Uint8Array) {
  let binary = '';
  for (let index = 0; index < bytes.length; index += 0x8000) binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
  return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}
function decodeBase64Url(value: string): Uint8Array<ArrayBuffer> {
  const normalized = value.replaceAll('-', '+').replaceAll('_', '/').padEnd(Math.ceil(value.length / 4) * 4, '=');
  const binary = atob(normalized); const bytes = new Uint8Array(new ArrayBuffer(binary.length));
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}
function randomToken(size = 32) { const bytes = new Uint8Array(size); crypto.getRandomValues(bytes); return encodeBase64Url(bytes); }
async function sha256(value: string) { return encodeBase64Url(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value)))); }
async function derivePassword(password: string, salt: Uint8Array<ArrayBuffer>, iterations = passwordIterations) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveBits']);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations }, key, 256));
}
async function createPasswordRecord(password: string) {
  const salt = new Uint8Array(new ArrayBuffer(16)); crypto.getRandomValues(salt);
  return { passwordHash: encodeBase64Url(await derivePassword(password, salt)), passwordSalt: encodeBase64Url(salt), passwordIterations };
}
function timingSafeEqual(left: Uint8Array<ArrayBuffer>, right: Uint8Array<ArrayBuffer>) {
  if (left.byteLength !== right.byteLength) return false;
  let difference = 0;
  for (let index = 0; index < left.byteLength; index += 1) difference |= left[index] ^ right[index];
  return difference === 0;
}
async function verifyPassword(password: string, hash: string, salt: string, iterations: number) {
  try {
    const actual = await derivePassword(password, decodeBase64Url(salt), iterations);
    const expected = decodeBase64Url(hash);
    return timingSafeEqual(actual, expected);
  } catch { return false; }
}

async function loginGuardsLocked(env: Env, subjects: string[], nowMs: number) {
  for (const subject of subjects) {
    const row = await env.DB.prepare('SELECT locked_until FROM auth_login_guards WHERE subject = ? LIMIT 1').bind(subject).first<{ locked_until: string | null }>();
    if (loginLockActive(row?.locked_until, nowMs)) return true;
  }
  return false;
}

async function recordLoginFailures(env: Env, subjects: string[], nowMs: number) {
  let locked = false;
  for (const subject of subjects) {
    const row = await env.DB.prepare('SELECT failures, window_started_at, locked_until FROM auth_login_guards WHERE subject = ? LIMIT 1')
      .bind(subject).first<{ failures: number; window_started_at: string; locked_until: string | null }>();
    if (loginLockActive(row?.locked_until, nowMs)) {
      locked = true;
      continue;
    }
    const next = nextLoginFailures(row ? { failures: Number(row.failures), windowStartedAt: row.window_started_at } : null, nowMs);
    await env.DB.prepare(`INSERT INTO auth_login_guards (subject, failures, window_started_at, locked_until, updated_at)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT (subject) DO UPDATE SET failures = excluded.failures, window_started_at = excluded.window_started_at, locked_until = excluded.locked_until, updated_at = excluded.updated_at`)
      .bind(subject, next.failures, next.windowStartedAt, next.lockedUntil, new Date(nowMs).toISOString()).run();
    if (next.lockedUntil) locked = true;
  }
  return locked;
}

async function writeLoginLog(env: Env, username: string, source: string, result: 'SUCCESS' | 'FAILED' | 'LOCKED') {
  const timestamp = now();
  await env.DB.batch([
    env.DB.prepare('INSERT INTO auth_login_logs (id, username, source, result, created_at) VALUES (?, ?, ?, ?, ?)').bind(newId('login'), username, source, result, timestamp),
    env.DB.prepare('DELETE FROM auth_login_logs WHERE created_at < ?').bind(new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString()),
  ]);
}

async function publicUrlError(raw: string, httpsOnly: boolean) {
  try {
    await assertPublicUrl(raw, httpsOnly);
    return null;
  } catch (error) {
    return error instanceof RestrictedUrlError ? error.message : '地址不正确';
  }
}

const app = new Hono<AppEnv>();
app.onError((error, c) => c.json({ error: 'internal_error', message: error instanceof Error ? error.message : '服务调用失败' }, 500));
app.use('*', cors({ origin: '*', allowHeaders: ['Content-Type', 'X-Tenant-Id'], allowMethods: ['GET', 'POST', 'PATCH', 'DELETE', 'OPTIONS'] }));
app.use('*', async (c, next) => {
  if (/^\/api(?:\/v1)?\/telegram\/webhook\/[^/]+$/.test(c.req.path)) {
    await next();
    return;
  }
  const publicAuthPath = /^\/api(?:\/v1)?\/auth\/(?:status|setup|login|logout)$/.test(c.req.path);
  const assetWorkspace = c.req.path.match(/^\/api\/(?:assets|ad-images)\/([^/]+)\//)?.[1];
  const tenantId = c.req.header('x-tenant-id')?.trim() || (assetWorkspace ? decodeURIComponent(assetWorkspace) : 'default');
  const token = getCookie(c, sessionCookie);
  let userId = ''; let username = ''; let displayName = ''; let workspaceId = '';
  if (token) {
    const session = await c.env.DB.prepare(`SELECT ua.id, ua.username, ua.display_name, ua.workspace_id FROM auth_sessions sessions INNER JOIN user_accounts ua ON ua.id = sessions.user_id WHERE sessions.token_hash = ? AND sessions.expires_at > ? AND ua.status = 'ACTIVE' LIMIT 1`).bind(await sha256(token), now()).first<{ id: string; username: string; display_name: string; workspace_id: string }>();
    if (session) { userId = session.id; username = session.username; displayName = session.display_name; workspaceId = session.workspace_id; }
  }
  c.set('tenantId', tenantId);
  c.set('userId', userId);
  c.set('username', username);
  c.set('displayName', displayName);
  c.set('workspaceId', workspaceId);
  c.set('isSuperAdmin', false);
  if (c.req.path.startsWith('/api/') && userId) {
    const platformAdmin = await c.env.DB.prepare("SELECT user_id FROM platform_admins WHERE user_id = ? AND status = 'ACTIVE' LIMIT 1").bind(userId).first();
    c.set('isSuperAdmin', Boolean(platformAdmin));
  }
  if (c.req.path.startsWith('/api/') && !publicAuthPath) {
    if (!userId) return c.json({ error: 'unauthorized', message: '请先使用账号密码登录' }, 401);
    if (c.req.path.includes('/tenants')) return c.json({ error: 'gone', message: '租户接口已停用，请使用用户管理' }, 410);
    if (c.req.path.includes('/users')) { await next(); return; }
    if (c.get('isSuperAdmin')) {
      const tenant = await c.env.DB.prepare("SELECT id FROM tenants WHERE id = ? AND status = 'ACTIVE' LIMIT 1").bind(tenantId).first();
      if (!tenant) return c.json({ error: 'tenant_not_found', message: '租户不存在或已停用' }, 404);
      c.set('tenantRole', 'SUPER_ADMIN');
      await next();
      return;
    }
    if (!workspaceId) return c.json({ error: 'workspace_forbidden', message: '无权访问其他用户的数据' }, 403);
    const workspace = await c.env.DB.prepare("SELECT id FROM tenants WHERE id = ? AND status = 'ACTIVE' LIMIT 1").bind(workspaceId).first();
    if (!workspace) return c.json({ error: 'workspace_not_found', message: '用户数据空间不存在或已停用' }, 404);
    c.set('tenantId', workspaceId);
    c.set('tenantRole', 'OWNER');
  }
  await next();
});

function now() { return new Date().toISOString(); }
function newId(prefix: string) { return `${prefix}_${crypto.randomUUID().replaceAll('-', '')}`; }
type TextProtocol = 'OPENAI_CHAT' | 'ANTHROPIC_MESSAGES' | 'GOOGLE_GEMINI';
type ImageProtocol = 'OPENAI_IMAGES' | 'GOOGLE_GEMINI' | 'ALIYUN_DASHSCOPE';
type AiCommonSettings = { thumbnail_width: number; thumbnail_height: number };
type AiKeyLease = { id: string; max_concurrency: number; running_count: number };
type AiRuntime = AiCommonSettings & {
  text_api_url: string;
  text_api_key: string;
  text_protocol: TextProtocol;
  text_model: string;
  image_api_url: string;
  image_api_key: string;
  image_protocol: ImageProtocol;
  image_model: string;
  key_id: string;
};

async function getTenantAiSettings(env: Env, tenantId: string) {
  const settings = await env.DB.prepare('SELECT thumbnail_width, thumbnail_height FROM tenant_ai_settings WHERE tenant_id = ? LIMIT 1')
    .bind(tenantId).first<AiCommonSettings>();
  if (!settings) throw new Error('请先完成当前租户的 AI 公共配置');
  return settings;
}

type AiKeyKind = 'TEXT' | 'IMAGE';
const textKeyReadySql = "kind = 'TEXT' AND text_api_key <> '' AND text_api_url <> '' AND text_model <> '' AND text_protocol <> ''";
const imageKeyReadySql = "kind = 'IMAGE' AND image_api_key <> '' AND image_api_url <> '' AND image_model <> '' AND image_protocol <> ''";

function aiKeyReadySql(kind: AiKeyKind) {
  return kind === 'IMAGE' ? imageKeyReadySql : textKeyReadySql;
}

async function ensureTenantAiReady(env: Env, tenantId: string, kind: AiKeyKind) {
  await getTenantAiSettings(env, tenantId);
  const key = await env.DB.prepare(`SELECT id FROM ai_api_keys WHERE tenant_id = ? AND status = 'ACTIVE' AND ${aiKeyReadySql(kind)} LIMIT 1`)
    .bind(tenantId).first<{ id: string }>();
  if (!key) throw new Error(kind === 'IMAGE' ? '请先添加并启用图片接口' : '请先添加并启用文本接口');
}

function maskApiKey(apiKey: string) {
  const suffix = apiKey.slice(-4);
  const prefix = apiKey.includes('-') ? `${apiKey.split('-')[0]}-` : '';
  return `${prefix}****${suffix}`;
}

function mapStoredAiKey(row: Record<string, unknown>) {
  const kind: AiKeyKind = String(row.kind) === 'IMAGE' ? 'IMAGE' : 'TEXT';
  const protocol = kind === 'IMAGE' ? String(row.image_protocol ?? '') : String(row.text_protocol ?? '');
  const model = kind === 'IMAGE' ? String(row.image_model ?? '') : String(row.text_model ?? '');
  const apiUrl = kind === 'IMAGE' ? String(row.image_api_url ?? '') : String(row.text_api_url ?? '');
  const keyHint = kind === 'IMAGE' ? String(row.image_key_hint ?? '') : String(row.text_key_hint ?? '');
  const maxConcurrency = Number(row.max_concurrency);
  const runningCount = Number(row.running_count);
  return {
    id: String(row.id),
    kind,
    protocol,
    model,
    apiUrl,
    keyHint,
    maxConcurrency,
    runningCount,
    availableConcurrency: Math.max(maxConcurrency - runningCount, 0),
    status: String(row.status),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

async function reserveAiKey(env: Env, tenantId: string, kind: AiKeyKind): Promise<AiKeyLease | null> {
  const candidates = await env.DB.prepare(`SELECT id, max_concurrency, running_count
    FROM ai_api_keys
    WHERE tenant_id = ? AND status = 'ACTIVE' AND ${aiKeyReadySql(kind)} AND running_count < max_concurrency
    ORDER BY (running_count * 1.0 / max_concurrency) ASC,
      CASE WHEN last_assigned_at IS NULL THEN 0 ELSE 1 END ASC,
      last_assigned_at ASC, created_at ASC
    LIMIT 100`).bind(tenantId).all<AiKeyLease>();
  for (const key of candidates.results ?? []) {
    const timestamp = now();
    const claimed = await env.DB.prepare("UPDATE ai_api_keys SET running_count = running_count + 1, last_assigned_at = ?, updated_at = ? WHERE id = ? AND tenant_id = ? AND status = 'ACTIVE' AND running_count < max_concurrency")
      .bind(timestamp, timestamp, key.id, tenantId).run();
    if (Number(claimed.meta.changes ?? 0) > 0) return { ...key, running_count: key.running_count + 1 };
  }
  return null;
}

async function releaseAiKey(env: Env, tenantId: string, keyId: string) {
  await env.DB.prepare('UPDATE ai_api_keys SET running_count = CASE WHEN running_count > 0 THEN running_count - 1 ELSE 0 END, updated_at = ? WHERE id = ? AND tenant_id = ?')
    .bind(now(), keyId, tenantId).run();
}

async function loadAiRuntime(env: Env, tenantId: string, keyId: string): Promise<AiRuntime> {
  const [settings, key] = await Promise.all([
    getTenantAiSettings(env, tenantId),
    env.DB.prepare("SELECT id, text_api_url, text_api_key, text_protocol, text_model, image_api_url, image_api_key, image_protocol, image_model FROM ai_api_keys WHERE id = ? AND tenant_id = ? AND status <> 'DELETED' LIMIT 1")
      .bind(keyId, tenantId).first<{ id: string; text_api_url: string; text_api_key: string; text_protocol: TextProtocol; text_model: string; image_api_url: string; image_api_key: string; image_protocol: ImageProtocol; image_model: string }>(),
  ]);
  if (!key) throw new Error('任务使用的 AI API Key 不存在');
  return { ...settings, ...key, key_id: key.id };
}
type ContentFormat = 'BRIEF' | 'STEPS' | 'PITFALLS' | 'COMPARE' | 'TROUBLESHOOT';
type PromptContext = {
  parentName: string;
  parentPrompt: string | null;
  categoryName: string;
  categoryPrompt: string | null;
  contentFormat: ContentFormat;
};

const telegramSystemPrompt = `你是中文 Telegram 频道编辑，只输出要发布的内容，不要解释过程。

硬性格式：
- 纯文本，不要 Markdown 标题（#）、不要 **加粗**、不要代码围栏
- 第一句必须是结论或可执行干货
- 段与段之间空一行
- 列表只用 1. 2. 3. 或 -
- 不要「大家好」「关注我」「下期见」，不要表情堆砌
- 命令或配置单独成行
- 最多一个完整 URL；链接按钮由系统另附，不要写「点击链接」`;

const titleSystemPrompt = `你是中文 Telegram 频道标题编辑。严格按照用户要求生成标题。
只返回一个合法的 JSON 字符串数组，不要解释、不要 Markdown、不要代码围栏，也不要返回对象。`;

const formatGuides: Record<ContentFormat, string> = {
  BRIEF: '体裁：结论短讯。正文 180-240 字，2-3 段。第一句给判断，后面只留证据和一句行动。',
  STEPS: '体裁：实操步骤。正文 220-320 字。每步一个动作，带控制台路径或命令，不写原理课。',
  PITFALLS: '体裁：避坑清单。正文 200-300 字，3-5 条。每条写清场景、错法、正确做法。',
  COMPARE: '体裁：参数对比。正文 220-320 字。只比 2-3 个关键项，最后给选用结论。',
  TROUBLESHOOT: '体裁：故障排查。正文 240-320 字。按现象、原因、处理顺序写，不写故事开头。',
};

function normalizeContentFormat(value: string | null | undefined): ContentFormat {
  if (value === 'BRIEF' || value === 'STEPS' || value === 'PITFALLS' || value === 'COMPARE' || value === 'TROUBLESHOOT') return value;
  return 'STEPS';
}

function buildGenerationPrompt(ctx: PromptContext, task: string) {
  const parts = [
    `频道线（一级）：${ctx.parentName}`,
    `细分领域（二级）：${ctx.categoryName}。只谈「${ctx.categoryName}」，它属于「${ctx.parentName}」，不要写成泛领域综述。`,
  ];
  if (ctx.parentPrompt) parts.push(`一级内容策略（人设/受众/语气/禁写；禁写不可放宽）：\n${ctx.parentPrompt}`);
  if (ctx.categoryPrompt) parts.push(`二级领域策略（领域/必写/术语/差异化；覆盖一级的领域表述）：\n${ctx.categoryPrompt}`);
  parts.push(formatGuides[ctx.contentFormat]);
  parts.push(task);
  return parts.join('\n\n');
}

async function loadPromptContext(db: Database, categoryId: string, tenantId: string): Promise<PromptContext | null> {
  const category = await db.prepare('SELECT name, parent_id, content_prompt, content_format FROM categories WHERE id = ? AND tenant_id = ? LIMIT 1').bind(categoryId, tenantId).first<{ name: string; parent_id: string | null; content_prompt: string | null; content_format: string | null }>();
  if (!category?.parent_id) return null;
  const parent = await db.prepare('SELECT name, content_prompt FROM categories WHERE id = ? AND tenant_id = ? LIMIT 1').bind(category.parent_id, tenantId).first<{ name: string; content_prompt: string | null }>();
  if (!parent) return null;
  return {
    parentName: parent.name,
    parentPrompt: parent.content_prompt?.trim() || null,
    categoryName: category.name,
    categoryPrompt: category.content_prompt?.trim() || null,
    contentFormat: normalizeContentFormat(category.content_format),
  };
}

function sanitizeTelegramText(text: string) {
  return text
    .replace(/^```(?:\w+)?\s*/g, '')
    .replace(/\s*```$/g, '')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/\*\*(.+?)\*\*/g, '$1')
    .replace(/^[ \t]+/gm, '')
    .trim();
}

function parseTitleList(raw: string, count: number) {
  const cleaned = raw.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim();
  const normalize = (items: unknown[]) => items
    .filter((item): item is string => typeof item === 'string' && Boolean(item.trim()))
    .map((item) => item.trim().replace(/^['"“”]+|['"“”]+$/g, ''))
    .filter(Boolean)
    .slice(0, count);
  const parseJson = (value: string) => {
    try {
      const parsed = JSON.parse(value) as unknown;
      if (Array.isArray(parsed)) return normalize(parsed);
      if (parsed && typeof parsed === 'object' && Array.isArray((parsed as { titles?: unknown }).titles)) {
        return normalize((parsed as { titles: unknown[] }).titles);
      }
      if (typeof parsed === 'string') return normalize([parsed]);
    } catch {
      return [];
    }
    return [];
  };
  const exact = parseJson(cleaned);
  if (exact.length) return exact;
  const arrayStart = cleaned.indexOf('[');
  const arrayEnd = cleaned.lastIndexOf(']');
  if (arrayStart >= 0 && arrayEnd > arrayStart) {
    const embedded = parseJson(cleaned.slice(arrayStart, arrayEnd + 1));
    if (embedded.length) return embedded;
  }
  return normalize(cleaned.split(/\r?\n/).map((line) => line
    .replace(/^\s*(?:[-*•]|\d+[.、)])\s*/, '')
    .trim()).filter(Boolean));
}

const AI_TEXT_TIMEOUT_MS = 2 * 60_000;
const AI_TEXT_LEASE_MS = 4 * 60_000;

function providerErrorMessage(payload: unknown) {
  if (!payload || typeof payload !== 'object') return '';
  const value = payload as {
    error?: { message?: unknown; type?: unknown } | string;
    message?: unknown;
    msg?: unknown;
    code?: unknown;
  };
  if (typeof value.error === 'string') return value.error;
  if (value.error && typeof value.error.message === 'string') return value.error.message;
  if (typeof value.message === 'string') return value.message;
  if (typeof value.msg === 'string') return value.msg;
  if (typeof value.code === 'string') return value.code;
  return '';
}

function textFromProvider(payload: unknown, protocol: TextProtocol) {
  if (!payload || typeof payload !== 'object') return '';
  if (protocol === 'ANTHROPIC_MESSAGES') {
    const content = (payload as { content?: Array<{ type?: string; text?: string }> }).content ?? [];
    return content.filter((part) => part.type === 'text' && part.text).map((part) => part.text).join('\n').trim();
  }
  if (protocol === 'GOOGLE_GEMINI') {
    const parts = (payload as { candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }> }).candidates?.[0]?.content?.parts ?? [];
    return parts.map((part) => part.text ?? '').join('\n').trim();
  }
  const content = (payload as { choices?: Array<{ message?: { content?: string | Array<{ type?: string; text?: string }> } }> }).choices?.[0]?.message?.content;
  if (typeof content === 'string') return content.trim();
  return (content ?? []).map((part) => part.text ?? '').join('\n').trim();
}

async function aiText(runtime: AiRuntime, user: string, system = telegramSystemPrompt) {
  const disableThinking = /^qwen3\.[5-8]-(?:flash|plus|max)(?:-|$)/i.test(runtime.text_model);
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), AI_TEXT_TIMEOUT_MS);
  try {
    const headers: Record<string, string> = { 'content-type': 'application/json' };
    let body: unknown;
    if (runtime.text_protocol === 'ANTHROPIC_MESSAGES') {
      headers['x-api-key'] = runtime.text_api_key;
      headers['anthropic-version'] = '2023-06-01';
      body = { model: runtime.text_model, max_tokens: 4096, system, messages: [{ role: 'user', content: user }] };
    } else if (runtime.text_protocol === 'GOOGLE_GEMINI') {
      headers['x-goog-api-key'] = runtime.text_api_key;
      body = { systemInstruction: { parts: [{ text: system }] }, contents: [{ role: 'user', parts: [{ text: user }] }] };
    } else {
      headers.authorization = `Bearer ${runtime.text_api_key}`;
      body = {
        model: runtime.text_model,
        messages: [{ role: 'system', content: system }, { role: 'user', content: user }],
        stream: false,
        ...(disableThinking ? { enable_thinking: false } : {}),
      };
    }
    const response = await fetchCredentialed(runtime.text_api_url, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    const payload = await response.json().catch(() => ({})) as unknown;
    if (!response.ok) {
      const detail = providerErrorMessage(payload);
      throw new Error(detail ? `文本模型调用失败（${response.status}）：${detail}` : `文本模型调用失败（${response.status}）`);
    }
    const content = textFromProvider(payload, runtime.text_protocol);
    if (!content) throw new Error('文本模型返回了空内容，请检查接口协议和模型名称');
    return content;
  } catch (error) {
    if (controller.signal.aborted) throw new Error('文本模型响应超过 2 分钟，请手动重试');
    throw error;
  } finally {
    clearTimeout(timeoutId);
  }
}

async function generateTitleList(runtime: AiRuntime, ctx: PromptContext, topic: string, count: number, override?: string) {
  const task = [
    `本期选题：${topic}`,
    override ? `本期覆盖（仅此批，不可放宽禁写）：${override}` : '',
    `请生成 ${count} 个不重复的中文标题，每个 18-32 字，带具体对象和结果，禁止「全面解析」「深度思考」和同构句式。只返回 JSON 字符串数组，不要 Markdown。`,
  ].filter(Boolean).join('\n');
  const raw = await aiText(runtime, buildGenerationPrompt(ctx, task), titleSystemPrompt);
  const titles = parseTitleList(raw, count);
  if (!titles.length) {
    const preview = raw.replace(/\s+/g, ' ').trim().slice(0, 160);
    throw new Error(preview ? `文本模型返回的标题格式无法解析：${preview}` : '文本模型没有返回有效标题');
  }
  return titles;
}

async function generateArticleBody(runtime: AiRuntime, ctx: PromptContext, title: string, topic: string, override?: string) {
  const task = [
    `本期选题：${topic}`,
    `标题：${title}`,
    override ? `本期覆盖（仅此批，不可放宽禁写）：${override}` : '',
    '请写一篇可直接发到 Telegram 频道的正文，180-320 字。不要 Markdown。',
  ].filter(Boolean).join('\n');
  const content = sanitizeTelegramText(await aiText(runtime, buildGenerationPrompt(ctx, task)));
  if (!content) throw new Error('文本模型返回了空内容');
  return content;
}

function aliyunImageTaskUrl(imageApiUrl: string, taskId: string) {
  const url = new URL(imageApiUrl);
  const marker = '/api/v1/';
  const markerIndex = url.pathname.indexOf(marker);
  if (markerIndex >= 0) {
    url.pathname = `${url.pathname.slice(0, markerIndex)}${marker}tasks/${encodeURIComponent(taskId)}`;
  } else {
    const path = url.pathname.replace(/\/+$/, '');
    if (path.endsWith('/compatible-mode/v1')) {
      url.pathname = `${path.slice(0, -'/compatible-mode/v1'.length)}/api/v1/tasks/${encodeURIComponent(taskId)}`;
    } else if (path.endsWith('/api/v1')) {
      url.pathname = `${path}/tasks/${encodeURIComponent(taskId)}`;
    } else {
      throw new Error('图片完整接口地址必须包含 /api/v1/，才能查询异步任务状态');
    }
  }
  url.search = '';
  url.hash = '';
  return url.toString();
}

type AliyunImageTask = {
  output?: {
    task_id?: string;
    task_status?: string;
    code?: string;
    message?: string;
    results?: Array<{ url?: string }>;
    choices?: Array<{ message?: { content?: Array<{ image?: string; type?: string }> } }>;
  };
  request_id?: string;
  code?: string;
  message?: string;
};

function aliyunImageUrl(payload: AliyunImageTask) {
  return payload.output?.choices?.flatMap((choice) => choice.message?.content ?? []).find((item) => item.image)?.image
    ?? payload.output?.results?.find((item) => item.url)?.url
    ?? null;
}

async function submitAliyunImageTask(runtime: AiRuntime, prompt: string, width: number, height: number) {
  const qwenImage3 = /^qwen-image-3(?:\.|-|$)/i.test(runtime.image_model);
  const body = qwenImage3
    ? {
        model: runtime.image_model,
        input: { messages: [{ role: 'user', content: [{ text: prompt }] }] },
        parameters: { prompt_extend: true, size: `${width}*${height}`, n: 1, watermark: false },
      }
    : {
        model: runtime.image_model,
        input: { prompt },
        parameters: { size: `${width}*${height}`, n: 1 },
      };
  const response = await fetchCredentialed(runtime.image_api_url, {
    method: 'POST',
    headers: { authorization: `Bearer ${runtime.image_api_key}`, 'content-type': 'application/json', 'x-dashscope-async': 'enable' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(30_000),
  });
  const payload = await response.json().catch(() => ({})) as AliyunImageTask;
  if (!response.ok) {
    const detail = payload.output?.message || payload.message || payload.output?.code || payload.code;
    throw new Error(detail ? `阿里云图片模型调用失败（${response.status}）：${detail}` : `阿里云图片模型调用失败（${response.status}）`);
  }
  const taskId = payload.output?.task_id?.trim();
  if (!taskId) throw new Error('阿里云图片模型没有返回 task_id');
  return { taskId, requestId: payload.request_id?.trim() || null, status: payload.output?.task_status ?? 'PENDING' };
}

async function queryAliyunImageTask(runtime: AiRuntime, taskId: string) {
  const response = await fetchCredentialed(aliyunImageTaskUrl(runtime.image_api_url, taskId), {
    headers: { authorization: `Bearer ${runtime.image_api_key}` },
    signal: AbortSignal.timeout(30_000),
  });
  const payload = await response.json().catch(() => ({})) as AliyunImageTask;
  if (!response.ok) {
    const detail = payload.output?.message || payload.message || payload.output?.code || payload.code;
    throw new Error(detail ? `查询阿里云图片任务失败（${response.status}）：${detail}` : `查询阿里云图片任务失败（${response.status}）`);
  }
  return {
    status: payload.output?.task_status ?? 'UNKNOWN',
    imageUrl: aliyunImageUrl(payload),
    requestId: payload.request_id?.trim() || null,
    error: payload.output?.message || payload.message || payload.output?.code || payload.code || null,
  };
}

type GeneratedImage = { buffer: ArrayBuffer; contentType: string };

function decodeBase64Image(value: string, contentType = 'image/png'): GeneratedImage {
  const binary = atob(value.replace(/\s+/g, ''));
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return { buffer: bytes.buffer, contentType };
}

function decodeImageDataUrl(value: string): GeneratedImage | null {
  const match = value.match(/^data:(image\/[\w+.-]+);base64,(.+)$/is);
  return match ? decodeBase64Image(match[2], match[1]) : null;
}

async function downloadGeneratedImage(url: string): Promise<GeneratedImage> {
  const embedded = decodeImageDataUrl(url);
  if (embedded) return embedded;
  const response = await fetchPublic(url, { signal: AbortSignal.timeout(60_000) });
  if (!response.ok) throw new Error(`下载生成图片失败（${response.status}）`);
  const contentType = response.headers.get('content-type')?.split(';')[0] || 'image/png';
  return { buffer: await response.arrayBuffer(), contentType: contentType.startsWith('image/') ? contentType : 'image/png' };
}

function synchronousImageSize(model: string, imageApiUrl: string, width: number, height: number) {
  const ratio = width / height;
  const isTencentSeedream = /seedream-image-v5/i.test(model) || /tencentcloudmaas\.com\/v1\/wand\/si-image\/generation/i.test(imageApiUrl);
  if (isTencentSeedream) {
    const isLite = /seedream-image-v5\.0-lite/i.test(model);
    if (ratio > 1.2) return isLite ? '2560x1440' : '1280x720';
    if (ratio < 0.83) return isLite ? '1440x2560' : '720x1280';
    return isLite ? '2048x2048' : '1024x1024';
  }
  if (/dall-e-2/i.test(model)) return '1024x1024';
  if (/dall-e-3/i.test(model)) {
    if (ratio > 1.2) return '1792x1024';
    if (ratio < 0.83) return '1024x1792';
    return '1024x1024';
  }
  if (ratio > 1.2) return '1536x1024';
  if (ratio < 0.83) return '1024x1536';
  return '1024x1024';
}

async function generateOpenAiImage(runtime: AiRuntime, prompt: string, width: number, height: number): Promise<GeneratedImage> {
  const response = await fetchCredentialed(runtime.image_api_url, {
    method: 'POST',
    headers: { authorization: `Bearer ${runtime.image_api_key}`, 'content-type': 'application/json' },
    body: JSON.stringify({ model: runtime.image_model, prompt, n: 1, size: synchronousImageSize(runtime.image_model, runtime.image_api_url, width, height) }),
    signal: AbortSignal.timeout(10 * 60_000),
  });
  const payload = await response.json().catch(() => ({})) as {
    data?: Array<{ b64_json?: string; url?: string; output_format?: string }>;
    output?: { data?: Array<{ b64_json?: string; url?: string; output_format?: string }> };
  };
  if (!response.ok) {
    const detail = providerErrorMessage(payload);
    throw new Error(detail ? `同步图片接口调用失败（${response.status}）：${detail}` : `同步图片接口调用失败（${response.status}）`);
  }
  const item = payload.data?.[0] ?? payload.output?.data?.[0];
  if (item?.b64_json) {
    const contentType = item.output_format ? `image/${item.output_format.toLowerCase().replace('jpg', 'jpeg')}` : 'image/png';
    return decodeBase64Image(item.b64_json, contentType);
  }
  if (item?.url) return downloadGeneratedImage(item.url);
  throw new Error('同步图片接口没有返回 data[0].url 或 data[0].b64_json，请检查接口协议与模型文档');
}

async function generateGeminiImage(runtime: AiRuntime, prompt: string, width: number, height: number): Promise<GeneratedImage> {
  const ratio = width / height;
  const aspectRatio = ratio > 1.2 ? '16:9' : ratio < 0.83 ? '9:16' : '1:1';
  const response = await fetchCredentialed(runtime.image_api_url, {
    method: 'POST',
    headers: { 'x-goog-api-key': runtime.image_api_key, 'content-type': 'application/json' },
    body: JSON.stringify({
      contents: [{ role: 'user', parts: [{ text: prompt }] }],
      generationConfig: { responseModalities: ['IMAGE'], imageConfig: { aspectRatio } },
    }),
    signal: AbortSignal.timeout(10 * 60_000),
  });
  const payload = await response.json().catch(() => ({})) as {
    candidates?: Array<{ content?: { parts?: Array<{ inlineData?: { data?: string; mimeType?: string }; inline_data?: { data?: string; mime_type?: string } }> } }>;
  };
  if (!response.ok) {
    const detail = providerErrorMessage(payload);
    throw new Error(detail ? `Gemini 图片接口调用失败（${response.status}）：${detail}` : `Gemini 图片接口调用失败（${response.status}）`);
  }
  const parts = payload.candidates?.[0]?.content?.parts ?? [];
  for (const part of parts) {
    const data = part.inlineData?.data ?? part.inline_data?.data;
    const contentType = part.inlineData?.mimeType ?? part.inline_data?.mime_type ?? 'image/png';
    if (data) return decodeBase64Image(data, contentType);
  }
  throw new Error('Gemini 图片接口没有返回 inlineData 图片，请检查模型是否支持图片生成');
}

async function generateSynchronousImage(runtime: AiRuntime, prompt: string, width: number, height: number) {
  if (runtime.image_protocol === 'OPENAI_IMAGES') return generateOpenAiImage(runtime, prompt, width, height);
  if (runtime.image_protocol === 'GOOGLE_GEMINI') return generateGeminiImage(runtime, prompt, width, height);
  throw new Error(`不支持的同步图片接口协议：${runtime.image_protocol}`);
}

async function saveGeneratedImage(env: Env, tenantId: string, thumbnailId: string, image: GeneratedImage) {
  if (env.ASSETS) {
    await env.ASSETS.put(`thumbnails/${tenantId}/${thumbnailId}.png`, image.buffer, { httpMetadata: { contentType: image.contentType, cacheControl: 'private, max-age=3600' } });
    return `/api/assets/${encodeURIComponent(tenantId)}/${encodeURIComponent(thumbnailId)}.png`;
  }
  return `data:${image.contentType};base64,${base64FromBuffer(image.buffer)}`;
}

type ThumbnailJob = { type: 'thumbnail'; tenantId: string; thumbnailId: string };
type ThumbnailPollJob = { type: 'thumbnail-poll'; tenantId: string; thumbnailId: string };
type TitleJob = { type: 'title'; tenantId: string; categoryId: string; titleId: string };
type LegacyTitlesJob = { type: 'titles'; tenantId: string; categoryId: string; titleIds: string[] };
type ArticleJob = { type: 'article'; tenantId: string; articleId: string };
export type ProductionJob = ThumbnailJob | ThumbnailPollJob | TitleJob | LegacyTitlesJob | ArticleJob;
export type JobResult = 'done' | 'busy';
type AiTaskTable = 'ai_titles' | 'ai_articles' | 'ai_thumbnails';

const IMAGE_POLL_INTERVAL_SECONDS = 15;
const IMAGE_POLL_LEASE_MS = 60_000;
const IMAGE_SUBMIT_LEASE_MS = 15 * 60_000;
const IMAGE_TASK_TIMEOUT_MS = 20 * 60_000;
const IMAGE_MAX_POLLS = Math.ceil(IMAGE_TASK_TIMEOUT_MS / (IMAGE_POLL_INTERVAL_SECONDS * 1000));
const errorText = (error: unknown, fallback: string) => (error instanceof Error ? error.message : String(error || fallback)).slice(0, 500);
const futureIso = (milliseconds: number) => new Date(Date.now() + milliseconds).toISOString();

async function claimQueued(env: Env, table: AiTaskTable, id: string, tenantId: string, keyId: string) {
  const timestamp = now();
  const result = await env.DB.prepare(`UPDATE ${table} SET status = 'RUNNING', ai_key_id = ?, attempt_count = attempt_count + 1, error_message = NULL, started_at = ?, finished_at = NULL, updated_at = ? WHERE id = ? AND tenant_id = ? AND status = 'QUEUED'`)
    .bind(keyId, timestamp, timestamp, id, tenantId).run();
  return Number(result.meta.changes ?? 0) > 0;
}

async function productionRowQueued(env: Env, table: AiTaskTable, id: string, tenantId: string) {
  const row = await env.DB.prepare(`SELECT status FROM ${table} WHERE id = ? AND tenant_id = ? LIMIT 1`).bind(id, tenantId).first<{ status: string }>();
  return row?.status === 'QUEUED';
}

async function finishAiTask(env: Env, table: AiTaskTable, id: string, tenantId: string, keyId: string, setClause: string, values: unknown[]) {
  const timestamp = now();
  const [release, updated] = await env.DB.batch([
    env.DB.prepare(`UPDATE ai_api_keys SET running_count = CASE WHEN running_count > 0 THEN running_count - 1 ELSE 0 END, updated_at = ?
      WHERE id = ? AND tenant_id = ? AND EXISTS (
        SELECT 1 FROM ${table} WHERE id = ? AND tenant_id = ? AND status = 'RUNNING' AND ai_key_id = ?
      )`).bind(timestamp, keyId, tenantId, id, tenantId, keyId),
    env.DB.prepare(`UPDATE ${table} SET ${setClause}, updated_at = ? WHERE id = ? AND tenant_id = ? AND status = 'RUNNING' AND ai_key_id = ?`)
      .bind(...values, timestamp, id, tenantId, keyId),
  ]);
  return Number(release.meta.changes ?? 0) > 0 && Number(updated.meta.changes ?? 0) > 0;
}

async function createArticleJobs(env: Env, tenantId: string, categoryId: string, titles: Array<{ id: string; title: string }>, autoThumbnail: boolean) {
  if (!titles.length) return [] as ArticleJob[];
  const titleIds = titles.map((item) => item.id);
  const placeholders = titleIds.map(() => '?').join(',');
  const existing = await env.DB.prepare(`SELECT title_id FROM ai_articles WHERE title_id IN (${placeholders}) AND tenant_id = ?`).bind(...titleIds, tenantId).all<{ title_id: string }>();
  const existingIds = new Set((existing.results ?? []).map((row) => row.title_id));
  const timestamp = now();
  const statements: PreparedStatement[] = [];
  const jobs: ArticleJob[] = [];
  for (const title of titles) {
    if (existingIds.has(title.id)) continue;
    const id = newId('article');
    statements.push(env.DB.prepare("INSERT INTO ai_articles (id, tenant_id, category_id, title_id, title, content, status, auto_thumbnail, created_at, updated_at) VALUES (?, ?, ?, ?, ?, '', 'QUEUED', ?, ?, ?)")
      .bind(id, tenantId, categoryId, title.id, title.title, autoThumbnail ? 1 : 0, timestamp, timestamp));
    jobs.push({ type: 'article', tenantId, articleId: id });
  }
  if (statements.length) await env.DB.batch(statements);
  await enqueueProductionJobs(env, undefined, jobs);
  return jobs;
}

async function createThumbnailJobs(env: Env, tenantId: string, categoryId: string, articles: Array<{ id: string; title: string }>) {
  if (!articles.length) return [] as ThumbnailJob[];
  const articleIds = articles.map((item) => item.id);
  const placeholders = articleIds.map(() => '?').join(',');
  const existing = await env.DB.prepare(`SELECT article_id FROM ai_thumbnails WHERE article_id IN (${placeholders}) AND tenant_id = ?`).bind(...articleIds, tenantId).all<{ article_id: string }>();
  const existingIds = new Set((existing.results ?? []).map((row) => row.article_id));
  const timestamp = now();
  const statements: PreparedStatement[] = [];
  const jobs: ThumbnailJob[] = [];
  for (const article of articles) {
    if (existingIds.has(article.id)) continue;
    const id = newId('thumb');
    const prompt = `为文章《${article.title}》生成 Telegram 频道封面缩略图`;
    statements.push(env.DB.prepare("INSERT INTO ai_thumbnails (id, tenant_id, category_id, article_id, article_title, prompt, asset_url, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, '', 'QUEUED', ?, ?)")
      .bind(id, tenantId, categoryId, article.id, article.title, prompt, timestamp, timestamp));
    jobs.push({ type: 'thumbnail', tenantId, thumbnailId: id });
  }
  if (statements.length) await env.DB.batch(statements);
  await enqueueProductionJobs(env, undefined, jobs);
  return jobs;
}

async function processThumbnailJob(env: Env, tenantId: string, thumbnailId: string): Promise<JobResult> {
  const lease = await reserveAiKey(env, tenantId, 'IMAGE');
  if (!lease) return (await productionRowQueued(env, 'ai_thumbnails', thumbnailId, tenantId)) ? 'busy' : 'done';
  const claimed = await claimQueued(env, 'ai_thumbnails', thumbnailId, tenantId, lease.id);
  if (!claimed) {
    await releaseAiKey(env, tenantId, lease.id);
    return 'done';
  }
  const row = await env.DB.prepare(`
    SELECT t.id, t.category_id, t.article_title,
      c.name AS category_name, p.name AS parent_name
    FROM ai_thumbnails t
    INNER JOIN categories c ON c.id = t.category_id AND c.tenant_id = t.tenant_id
    LEFT JOIN categories p ON p.id = c.parent_id AND p.tenant_id = t.tenant_id
    WHERE t.id = ? AND t.tenant_id = ?
    LIMIT 1
  `).bind(thumbnailId, tenantId).first<{ id: string; category_id: string; article_title: string; category_name: string | null; parent_name: string | null }>();
  if (!row) {
    await finishAiTask(env, 'ai_thumbnails', thumbnailId, tenantId, lease.id, "status = 'FAILED', error_message = ?, finished_at = ?, next_poll_at = NULL", ['任务关联的分类不存在，请检查后手动重试', now()]);
    return 'done';
  }
  try {
    const runtime = await loadAiRuntime(env, tenantId, lease.id);
    const domain = [row.parent_name, row.category_name].filter(Boolean).join(' / ');
    const prompt = `Telegram 频道封面图，扁平、现代、少字。${domain ? `领域：${domain}。` : ''}文章标题：${row.article_title}。不要海报大字，不要水印。尺寸 ${runtime.thumbnail_width}x${runtime.thumbnail_height}`;
    if (runtime.image_protocol !== 'ALIYUN_DASHSCOPE') {
      const startedAt = now();
      await env.DB.prepare("UPDATE ai_thumbnails SET prompt = ?, provider_status = 'SYNC_RUNNING', provider_submitted_at = ?, provider_base_url = ?, provider_model = ?, provider_protocol = ?, updated_at = ? WHERE id = ? AND tenant_id = ? AND status = 'RUNNING'")
        .bind(prompt, startedAt, runtime.image_api_url, runtime.image_model, runtime.image_protocol, startedAt, row.id, tenantId).run();
      const image = await generateSynchronousImage(runtime, prompt, runtime.thumbnail_width, runtime.thumbnail_height);
      const assetUrl = await saveGeneratedImage(env, tenantId, row.id, image);
      const completedAt = now();
      const updated = await finishAiTask(env, 'ai_thumbnails', row.id, tenantId, lease.id, "status = 'COMPLETED', asset_url = ?, provider_status = 'SUCCEEDED', error_message = NULL, finished_at = ?, next_poll_at = NULL", [assetUrl, completedAt]);
      if (updated) await writeGenerationLog(env.DB, tenantId, row.category_id, 'THUMBNAIL', 'SUCCESS', row.article_title, '图片生成成功并已保存');
      return 'done';
    }
    const task = await submitAliyunImageTask(runtime, prompt, runtime.thumbnail_width, runtime.thumbnail_height);
    const timestamp = now();
    const nextPollAt = futureIso(IMAGE_POLL_INTERVAL_SECONDS * 1000);
    await env.DB.prepare("UPDATE ai_thumbnails SET prompt = ?, provider_task_id = ?, provider_request_id = ?, provider_status = ?, provider_submitted_at = ?, provider_base_url = ?, provider_model = ?, provider_protocol = ?, poll_count = 0, next_poll_at = ?, updated_at = ? WHERE id = ? AND tenant_id = ? AND status = 'RUNNING'")
      .bind(prompt, task.taskId, task.requestId, task.status, timestamp, runtime.image_api_url, runtime.image_model, runtime.image_protocol, nextPollAt, timestamp, row.id, tenantId).run();
    if (!(await dispatchProductionJob(env, { type: 'thumbnail-poll', tenantId, thumbnailId: row.id }, IMAGE_POLL_INTERVAL_SECONDS))) {
      throw new Error('图片状态查询队列不可用');
    }
  } catch (error) {
    const message = errorText(error, '缩略图任务提交失败');
    const timestamp = now();
    const updated = await finishAiTask(env, 'ai_thumbnails', row.id, tenantId, lease.id, "status = 'FAILED', error_message = ?, finished_at = ?, next_poll_at = NULL", [message, timestamp]);
    if (updated) await writeGenerationLog(env.DB, tenantId, row.category_id, 'THUMBNAIL', 'FAILED', row.article_title, message);
  }
  return 'done';
}

async function processThumbnailPollJob(env: Env, tenantId: string, thumbnailId: string): Promise<JobResult> {
  const timestamp = now();
  const claimed = await env.DB.prepare("UPDATE ai_thumbnails SET next_poll_at = ?, updated_at = ? WHERE id = ? AND tenant_id = ? AND status = 'RUNNING' AND provider_task_id IS NOT NULL AND (next_poll_at IS NULL OR next_poll_at <= ?)")
    .bind(futureIso(IMAGE_POLL_LEASE_MS), timestamp, thumbnailId, tenantId, timestamp).run();
  if (!Number(claimed.meta.changes ?? 0)) return 'done';
  const row = await env.DB.prepare("SELECT id, category_id, article_title, ai_key_id, provider_task_id, provider_submitted_at, provider_base_url, provider_model, provider_protocol, poll_count FROM ai_thumbnails WHERE id = ? AND tenant_id = ? AND status = 'RUNNING' LIMIT 1")
    .bind(thumbnailId, tenantId).first<{ id: string; category_id: string; article_title: string; ai_key_id: string | null; provider_task_id: string; provider_submitted_at: string | null; provider_base_url: string | null; provider_model: string | null; provider_protocol: string | null; poll_count: number }>();
  if (!row?.provider_task_id || !row.ai_key_id) return 'done';
  try {
    const currentRuntime = await loadAiRuntime(env, tenantId, row.ai_key_id);
    const runtime = { ...currentRuntime, image_api_url: row.provider_base_url || currentRuntime.image_api_url, image_model: row.provider_model || currentRuntime.image_model, image_protocol: (row.provider_protocol || 'ALIYUN_DASHSCOPE') as ImageProtocol };
    if (runtime.image_protocol !== 'ALIYUN_DASHSCOPE') throw new Error('该图片任务不是阿里云异步协议，无法执行轮询');
    const submittedAt = Date.parse(row.provider_submitted_at ?? '');
    if ((Number.isFinite(submittedAt) && Date.now() - submittedAt > IMAGE_TASK_TIMEOUT_MS) || row.poll_count >= IMAGE_MAX_POLLS) {
      throw new Error('阿里云图片任务超过 20 分钟仍未完成');
    }
    const result = await queryAliyunImageTask(runtime, row.provider_task_id);
    const requestId = result.requestId || null;
    if (result.status === 'PENDING' || result.status === 'RUNNING') {
      const nextPollAt = futureIso(IMAGE_POLL_INTERVAL_SECONDS * 1000);
      await env.DB.prepare("UPDATE ai_thumbnails SET provider_status = ?, provider_request_id = COALESCE(?, provider_request_id), poll_count = poll_count + 1, next_poll_at = ?, updated_at = ? WHERE id = ? AND tenant_id = ? AND status = 'RUNNING'")
        .bind(result.status, requestId, nextPollAt, now(), row.id, tenantId).run();
      if (!(await dispatchProductionJob(env, { type: 'thumbnail-poll', tenantId, thumbnailId: row.id }, IMAGE_POLL_INTERVAL_SECONDS))) {
        throw new Error('图片状态查询队列不可用');
      }
      return 'done';
    }
    if (result.status !== 'SUCCEEDED') throw new Error(result.error || `阿里云图片任务状态：${result.status}`);
    if (!result.imageUrl) throw new Error('阿里云图片任务成功但没有返回图片地址');
    const image = await downloadGeneratedImage(result.imageUrl);
    const assetUrl = await saveGeneratedImage(env, tenantId, row.id, image);
    const completedAt = now();
    const updated = await finishAiTask(env, 'ai_thumbnails', row.id, tenantId, row.ai_key_id, "status = 'COMPLETED', asset_url = ?, provider_status = 'SUCCEEDED', provider_request_id = COALESCE(?, provider_request_id), poll_count = poll_count + 1, error_message = NULL, finished_at = ?, next_poll_at = NULL", [assetUrl, requestId, completedAt]);
    if (updated) await writeGenerationLog(env.DB, tenantId, row.category_id, 'THUMBNAIL', 'SUCCESS', row.article_title, '阿里云图片任务完成并已保存');
  } catch (error) {
    const message = errorText(error, '缩略图状态查询失败');
    const failedAt = now();
    const updated = await finishAiTask(env, 'ai_thumbnails', row.id, tenantId, row.ai_key_id, "status = 'FAILED', error_message = ?, finished_at = ?, next_poll_at = NULL", [message, failedAt]);
    if (updated) await writeGenerationLog(env.DB, tenantId, row.category_id, 'THUMBNAIL', 'FAILED', row.article_title, message);
  }
  return 'done';
}

async function processTitleJob(env: Env, tenantId: string, categoryId: string, titleId: string): Promise<JobResult> {
  const lease = await reserveAiKey(env, tenantId, 'TEXT');
  if (!lease) return (await productionRowQueued(env, 'ai_titles', titleId, tenantId)) ? 'busy' : 'done';
  const claimed = await claimQueued(env, 'ai_titles', titleId, tenantId, lease.id);
  if (!claimed) {
    await releaseAiKey(env, tenantId, lease.id);
    return 'done';
  }
  const row = await env.DB.prepare('SELECT id, topic, instruction, auto_pipeline FROM ai_titles WHERE id = ? AND tenant_id = ? AND category_id = ? LIMIT 1')
    .bind(titleId, tenantId, categoryId).first<{ id: string; topic: string; instruction: string | null; auto_pipeline: number }>();
  if (!row) {
    await finishAiTask(env, 'ai_titles', titleId, tenantId, lease.id, "status = 'FAILED', error_message = ?, finished_at = ?", ['任务关联的分类不存在，请检查后手动重试', now()]);
    return 'done';
  }
  const ctx = await loadPromptContext(env.DB, categoryId, tenantId);
  if (!ctx) {
    const message = '一级分类不存在或无权访问';
    const failedAt = now();
    const updated = await finishAiTask(env, 'ai_titles', row.id, tenantId, lease.id, "status = 'FAILED', error_message = ?, finished_at = ?", [message, failedAt]);
    if (updated) await writeGenerationLog(env.DB, tenantId, categoryId, 'TITLE', 'FAILED', row.topic, message);
    return 'done';
  }
  try {
    const runtime = await loadAiRuntime(env, tenantId, lease.id);
    const override = row.instruction?.trim() || undefined;
    const generated = await generateTitleList(runtime, ctx, row.topic, 1, override);
    const title = generated?.[0];
    if (!title) throw new Error('文本模型没有返回有效标题');
    const completedAt = now();
    const updated = await finishAiTask(env, 'ai_titles', row.id, tenantId, lease.id, "title = ?, status = 'COMPLETED', error_message = NULL, finished_at = ?", [title, completedAt]);
    if (updated) {
      await writeGenerationLog(env.DB, tenantId, categoryId, 'TITLE', 'SUCCESS', title, '标题生成成功');
      if (row.auto_pipeline === 1) {
        await createArticleJobs(env, tenantId, categoryId, [{ id: row.id, title }], true).catch(async (error) => {
          const message = `后续正文任务创建失败：${errorText(error, '队列不可用')}`;
          await writeGenerationLog(env.DB, tenantId, categoryId, 'ARTICLE', 'FAILED', title, message);
          console.error(JSON.stringify({ event: 'ai_pipeline_dispatch_failed', stage: 'ARTICLE', tenantId, categoryId, message }));
        });
      }
    }
  } catch (error) {
    const message = errorText(error, '标题生成失败');
    const failedAt = now();
    const updated = await finishAiTask(env, 'ai_titles', row.id, tenantId, lease.id, "status = 'FAILED', error_message = ?, finished_at = ?", [message, failedAt]);
    if (updated) await writeGenerationLog(env.DB, tenantId, categoryId, 'TITLE', 'FAILED', row.topic, message);
  }
  return 'done';
}

async function processLegacyTitlesJob(env: Env, tenantId: string, categoryId: string, titleIds: string[]): Promise<JobResult> {
  const jobs = titleIds.map((titleId): TitleJob => ({ type: 'title', tenantId, categoryId, titleId }));
  if (jobs.length) await dispatchProductionJobs(env, jobs);
  return 'done';
}

async function processArticleJob(env: Env, tenantId: string, articleId: string): Promise<JobResult> {
  const lease = await reserveAiKey(env, tenantId, 'TEXT');
  if (!lease) return (await productionRowQueued(env, 'ai_articles', articleId, tenantId)) ? 'busy' : 'done';
  const claimed = await claimQueued(env, 'ai_articles', articleId, tenantId, lease.id);
  if (!claimed) {
    await releaseAiKey(env, tenantId, lease.id);
    return 'done';
  }
  const row = await env.DB.prepare(`
    SELECT a.id, a.category_id, a.title, a.auto_thumbnail, t.topic, t.instruction
    FROM ai_articles a
    INNER JOIN ai_titles t ON t.id = a.title_id AND t.tenant_id = a.tenant_id
    WHERE a.id = ? AND a.tenant_id = ?
    LIMIT 1
  `).bind(articleId, tenantId).first<{ id: string; category_id: string; title: string; auto_thumbnail: number; topic: string; instruction: string | null }>();
  if (!row) {
    await finishAiTask(env, 'ai_articles', articleId, tenantId, lease.id, "status = 'FAILED', error_message = ?, finished_at = ?", ['任务关联的标题不存在，请检查后手动重试', now()]);
    return 'done';
  }
  const ctx = await loadPromptContext(env.DB, row.category_id, tenantId);
  const timestamp = now();
  if (!ctx) {
    const message = '一级分类不存在或无权访问';
    const updated = await finishAiTask(env, 'ai_articles', row.id, tenantId, lease.id, "status = 'FAILED', error_message = ?, finished_at = ?", [message, timestamp]);
    if (updated) await writeGenerationLog(env.DB, tenantId, row.category_id, 'ARTICLE', 'FAILED', row.title, message);
    return 'done';
  }
  try {
    const runtime = await loadAiRuntime(env, tenantId, lease.id);
    const override = row.instruction?.trim() || undefined;
    const content = await generateArticleBody(runtime, ctx, row.title, row.topic, override);
    const completedAt = now();
    const updated = await finishAiTask(env, 'ai_articles', row.id, tenantId, lease.id, "content = ?, status = 'COMPLETED', error_message = NULL, finished_at = ?", [content, completedAt]);
    if (updated) await writeGenerationLog(env.DB, tenantId, row.category_id, 'ARTICLE', 'SUCCESS', row.title, '文章生成成功');
    if (updated && row.auto_thumbnail === 1) {
      await createThumbnailJobs(env, tenantId, row.category_id, [{ id: row.id, title: row.title }]).catch(async (error) => {
        const message = `后续配图任务创建失败：${errorText(error, '队列不可用')}`;
        await writeGenerationLog(env.DB, tenantId, row.category_id, 'THUMBNAIL', 'FAILED', row.title, message);
        console.error(JSON.stringify({ event: 'ai_pipeline_dispatch_failed', stage: 'THUMBNAIL', tenantId, categoryId: row.category_id, message }));
      });
    }
  } catch (error) {
    const message = errorText(error, '文章生成失败');
    const failedAt = now();
    const updated = await finishAiTask(env, 'ai_articles', row.id, tenantId, lease.id, "status = 'FAILED', error_message = ?, finished_at = ?", [message, failedAt]);
    if (updated) await writeGenerationLog(env.DB, tenantId, row.category_id, 'ARTICLE', 'FAILED', row.title, message);
  }
  return 'done';
}

async function runProductionJob(env: Env, job: ProductionJob): Promise<JobResult> {
  if (job.type === 'title' && job.tenantId && job.categoryId && job.titleId) {
    return processTitleJob(env, job.tenantId, job.categoryId, job.titleId);
  }
  if (job.type === 'titles' && job.tenantId && job.categoryId && job.titleIds?.length) {
    return processLegacyTitlesJob(env, job.tenantId, job.categoryId, job.titleIds);
  }
  if (job.type === 'article' && job.tenantId && job.articleId) {
    return processArticleJob(env, job.tenantId, job.articleId);
  }
  if (job.type === 'thumbnail' && job.tenantId && job.thumbnailId) {
    return processThumbnailJob(env, job.tenantId, job.thumbnailId);
  }
  if (job.type === 'thumbnail-poll' && job.tenantId && job.thumbnailId) {
    return processThumbnailPollJob(env, job.tenantId, job.thumbnailId);
  }
  return 'done';
}

async function dispatchProductionJob(env: Env, job: ProductionJob, delaySeconds = 0) {
  if (!env.DELIVERY_QUEUE) return false;
  await env.DELIVERY_QUEUE.send(job, delaySeconds > 0 ? { delaySeconds } : undefined);
  return true;
}

async function dispatchProductionJobs(env: Env, jobs: ProductionJob[]) {
  if (!jobs.length || !env.DELIVERY_QUEUE) return false;
  await Promise.all(jobs.map((job) => dispatchProductionJob(env, job)));
  return true;
}

async function enqueueProductionJobs(env: Env, _ctx: { waitUntil(promise: Promise<unknown>): void } | undefined, jobs: ProductionJob[]) {
  if (!jobs.length) return;
  try {
    if (await dispatchProductionJobs(env, jobs)) return;
    throw new Error('AI 任务队列不可用');
  } catch (error) {
    await Promise.all(jobs.map((job) => markUnexpectedJobFailure(env, job, error)));
    throw error;
  }
}

async function retryFailedAiTasks(env: Env, executionCtx: { waitUntil(promise: Promise<unknown>): void } | undefined, tenantId: string, tasks: AiTaskReference[]) {
  type RetryRow = { id: string; category_id: string; topic: string | null };
  const timestamp = now();
  const lookups = tasks.map((task) => {
    if (task.stage === 'TITLE') return env.DB.prepare("SELECT id, category_id, topic FROM ai_titles WHERE id = ? AND tenant_id = ? AND status = 'FAILED' LIMIT 1").bind(task.id, tenantId);
    if (task.stage === 'ARTICLE') return env.DB.prepare("SELECT id, category_id, NULL AS topic FROM ai_articles WHERE id = ? AND tenant_id = ? AND status = 'FAILED' LIMIT 1").bind(task.id, tenantId);
    return env.DB.prepare("SELECT id, category_id, NULL AS topic FROM ai_thumbnails WHERE id = ? AND tenant_id = ? AND status = 'FAILED' LIMIT 1").bind(task.id, tenantId);
  });
  const lookupResults = await env.DB.batch<RetryRow>(lookups);
  const candidates: Array<{ task: AiTaskReference; update: PreparedStatement; job: ProductionJob }> = [];
  for (let index = 0; index < tasks.length; index += 1) {
    const task = tasks[index]!;
    const row = lookupResults[index]?.results?.[0];
    if (!row) continue;
    if (task.stage === 'TITLE') {
      candidates.push({
        task,
        update: env.DB.prepare("UPDATE ai_titles SET title = ?, status = 'QUEUED', ai_key_id = NULL, error_message = NULL, started_at = NULL, finished_at = NULL, updated_at = ? WHERE id = ? AND tenant_id = ? AND status = 'FAILED'")
          .bind(`排队中 · ${row.topic ?? ''}`, timestamp, task.id, tenantId),
        job: { type: 'title', tenantId, categoryId: row.category_id, titleId: task.id },
      });
    } else if (task.stage === 'ARTICLE') {
      candidates.push({
        task,
        update: env.DB.prepare("UPDATE ai_articles SET content = '', status = 'QUEUED', ai_key_id = NULL, error_message = NULL, started_at = NULL, finished_at = NULL, updated_at = ? WHERE id = ? AND tenant_id = ? AND status = 'FAILED'")
          .bind(timestamp, task.id, tenantId),
        job: { type: 'article', tenantId, articleId: task.id },
      });
    } else {
      candidates.push({
        task,
        update: env.DB.prepare("UPDATE ai_thumbnails SET asset_url = '', status = 'QUEUED', ai_key_id = NULL, error_message = NULL, started_at = NULL, finished_at = NULL, provider_task_id = NULL, provider_request_id = NULL, provider_status = NULL, provider_submitted_at = NULL, provider_base_url = NULL, provider_model = NULL, provider_protocol = NULL, poll_count = 0, next_poll_at = NULL, updated_at = ? WHERE id = ? AND tenant_id = ? AND status = 'FAILED'")
          .bind(timestamp, task.id, tenantId),
        job: { type: 'thumbnail', tenantId, thumbnailId: task.id },
      });
    }
  }
  if (!candidates.length) return { retried: 0, skipped: tasks.length, tasks: [] as AiTaskReference[] };
  const updateResults = await env.DB.batch(candidates.map((candidate) => candidate.update));
  const retriedCandidates = candidates.filter((_, index) => Number(updateResults[index]?.meta.changes ?? 0) > 0);
  if (!retriedCandidates.length) return { retried: 0, skipped: tasks.length, tasks: [] as AiTaskReference[] };
  await env.DB.batch(retriedCandidates.map(({ task }) => env.DB.prepare('DELETE FROM ai_task_log_hidden WHERE tenant_id = ? AND stage = ? AND task_id = ?').bind(tenantId, task.stage, task.id)));
  await enqueueProductionJobs(env, executionCtx, retriedCandidates.map((candidate) => candidate.job));
  return { retried: retriedCandidates.length, skipped: tasks.length - retriedCandidates.length, tasks: retriedCandidates.map((candidate) => candidate.task) };
}

async function failUnexpectedTask(env: Env, table: AiTaskTable, id: string, tenantId: string, message: string, clearPoll = false) {
  const row = await env.DB.prepare(`SELECT status, ai_key_id FROM ${table} WHERE id = ? AND tenant_id = ? LIMIT 1`)
    .bind(id, tenantId).first<{ status: string; ai_key_id: string | null }>();
  const timestamp = now();
  if (row?.status === 'RUNNING' && row.ai_key_id) {
    const pollClause = clearPoll ? ', next_poll_at = NULL' : '';
    await finishAiTask(env, table, id, tenantId, row.ai_key_id, `status = 'FAILED', error_message = ?, finished_at = ?${pollClause}`, [message, timestamp]);
    return;
  }
  if (row?.status === 'QUEUED') {
    const pollClause = clearPoll ? ', next_poll_at = NULL' : '';
    await env.DB.prepare(`UPDATE ${table} SET status = 'FAILED', error_message = ?, finished_at = ?, updated_at = ?${pollClause} WHERE id = ? AND tenant_id = ? AND status = 'QUEUED'`)
      .bind(message, timestamp, timestamp, id, tenantId).run();
  }
}

async function markUnexpectedJobFailure(env: Env, job: ProductionJob, error: unknown) {
  const message = errorText(error, '后台任务执行失败');
  const timestamp = now();
  if (job.type === 'titles') {
    const placeholders = job.titleIds.map(() => '?').join(',');
    if (placeholders) await env.DB.prepare(`UPDATE ai_titles SET status = 'FAILED', error_message = ?, finished_at = ?, updated_at = ? WHERE id IN (${placeholders}) AND tenant_id = ? AND status = 'QUEUED'`).bind(message, timestamp, timestamp, ...job.titleIds, job.tenantId).run();
  } else if (job.type === 'title') {
    await failUnexpectedTask(env, 'ai_titles', job.titleId, job.tenantId, message);
  } else if (job.type === 'article') {
    await failUnexpectedTask(env, 'ai_articles', job.articleId, job.tenantId, message);
  } else {
    await failUnexpectedTask(env, 'ai_thumbnails', job.thumbnailId, job.tenantId, message, true);
  }
  console.error(JSON.stringify({ event: 'ai_job_failed', type: job.type, tenantId: job.tenantId, message }));
}

async function recoverStaleTextJobs(env: Env) {
  const staleBefore = new Date(Date.now() - AI_TEXT_LEASE_MS).toISOString();
  const message = 'AI 任务执行超时或 Worker 中断，请手动重试';
  const [titles, articles] = await Promise.all([
    env.DB.prepare("SELECT id, tenant_id, category_id, topic, title, ai_key_id FROM ai_titles WHERE status = 'RUNNING' AND (started_at IS NULL OR started_at <= ?) ORDER BY created_at ASC LIMIT 100")
      .bind(staleBefore).all<{ id: string; tenant_id: string; category_id: string; topic: string; title: string; ai_key_id: string | null }>(),
    env.DB.prepare("SELECT id, tenant_id, category_id, title, ai_key_id FROM ai_articles WHERE status = 'RUNNING' AND (started_at IS NULL OR started_at <= ?) ORDER BY created_at ASC LIMIT 100")
      .bind(staleBefore).all<{ id: string; tenant_id: string; category_id: string; title: string; ai_key_id: string | null }>(),
  ]);
  for (const row of titles.results ?? []) {
    const timestamp = now();
    const statements = [] as PreparedStatement[];
    if (row.ai_key_id) statements.push(env.DB.prepare("UPDATE ai_api_keys SET running_count = CASE WHEN running_count > 0 THEN running_count - 1 ELSE 0 END, updated_at = ? WHERE id = ? AND tenant_id = ? AND EXISTS (SELECT 1 FROM ai_titles WHERE id = ? AND tenant_id = ? AND status = 'RUNNING' AND ai_key_id = ? AND (started_at IS NULL OR started_at <= ?))")
      .bind(timestamp, row.ai_key_id, row.tenant_id, row.id, row.tenant_id, row.ai_key_id, staleBefore));
    statements.push(env.DB.prepare("UPDATE ai_titles SET status = 'FAILED', error_message = ?, finished_at = ?, updated_at = ? WHERE id = ? AND tenant_id = ? AND status = 'RUNNING' AND (started_at IS NULL OR started_at <= ?)")
      .bind(message, timestamp, timestamp, row.id, row.tenant_id, staleBefore));
    const results = await env.DB.batch(statements);
    const updated = results.at(-1)!;
    if (Number(updated.meta.changes ?? 0) > 0) {
      await writeGenerationLog(env.DB, row.tenant_id, row.category_id, 'TITLE', 'FAILED', row.title || row.topic, message);
      console.warn(JSON.stringify({ event: 'ai_stale_job_recovered', type: 'titles', tenantId: row.tenant_id, id: row.id }));
    }
  }
  for (const row of articles.results ?? []) {
    const timestamp = now();
    const statements = [] as PreparedStatement[];
    if (row.ai_key_id) statements.push(env.DB.prepare("UPDATE ai_api_keys SET running_count = CASE WHEN running_count > 0 THEN running_count - 1 ELSE 0 END, updated_at = ? WHERE id = ? AND tenant_id = ? AND EXISTS (SELECT 1 FROM ai_articles WHERE id = ? AND tenant_id = ? AND status = 'RUNNING' AND ai_key_id = ? AND (started_at IS NULL OR started_at <= ?))")
      .bind(timestamp, row.ai_key_id, row.tenant_id, row.id, row.tenant_id, row.ai_key_id, staleBefore));
    statements.push(env.DB.prepare("UPDATE ai_articles SET status = 'FAILED', error_message = ?, finished_at = ?, updated_at = ? WHERE id = ? AND tenant_id = ? AND status = 'RUNNING' AND (started_at IS NULL OR started_at <= ?)")
      .bind(message, timestamp, timestamp, row.id, row.tenant_id, staleBefore));
    const results = await env.DB.batch(statements);
    const updated = results.at(-1)!;
    if (Number(updated.meta.changes ?? 0) > 0) {
      await writeGenerationLog(env.DB, row.tenant_id, row.category_id, 'ARTICLE', 'FAILED', row.title, message);
      console.warn(JSON.stringify({ event: 'ai_stale_job_recovered', type: 'article', tenantId: row.tenant_id, id: row.id }));
    }
  }
}

async function recoverPendingThumbnailPolls(env: Env) {
  const staleBefore = new Date(Date.now() - IMAGE_SUBMIT_LEASE_MS).toISOString();
  const stale = await env.DB.prepare("SELECT id, tenant_id, category_id, article_title, ai_key_id FROM ai_thumbnails WHERE status = 'RUNNING' AND provider_task_id IS NULL AND started_at IS NOT NULL AND started_at <= ? LIMIT 50")
    .bind(staleBefore).all<{ id: string; tenant_id: string; category_id: string; article_title: string; ai_key_id: string | null }>();
  for (const row of stale.results ?? []) {
    const timestamp = now();
    const message = '图片任务提交中断，请手动重试';
    const statements = [] as PreparedStatement[];
    if (row.ai_key_id) statements.push(env.DB.prepare("UPDATE ai_api_keys SET running_count = CASE WHEN running_count > 0 THEN running_count - 1 ELSE 0 END, updated_at = ? WHERE id = ? AND tenant_id = ? AND EXISTS (SELECT 1 FROM ai_thumbnails WHERE id = ? AND tenant_id = ? AND status = 'RUNNING' AND ai_key_id = ? AND provider_task_id IS NULL)")
      .bind(timestamp, row.ai_key_id, row.tenant_id, row.id, row.tenant_id, row.ai_key_id));
    statements.push(env.DB.prepare("UPDATE ai_thumbnails SET status = 'FAILED', error_message = ?, finished_at = ?, next_poll_at = NULL, updated_at = ? WHERE id = ? AND tenant_id = ? AND status = 'RUNNING' AND provider_task_id IS NULL")
      .bind(message, timestamp, timestamp, row.id, row.tenant_id));
    const results = await env.DB.batch(statements);
    const updated = results.at(-1)!;
    if (Number(updated.meta.changes ?? 0) > 0) {
      await writeGenerationLog(env.DB, row.tenant_id, row.category_id, 'THUMBNAIL', 'FAILED', row.article_title, message);
    }
  }
  const result = await env.DB.prepare("SELECT id, tenant_id FROM ai_thumbnails WHERE status = 'RUNNING' AND provider_task_id IS NOT NULL AND (next_poll_at IS NULL OR next_poll_at <= ?) LIMIT 50")
    .bind(now()).all<{ id: string; tenant_id: string }>();
  const rows = result.results ?? [];
  for (let offset = 0; offset < rows.length; offset += 5) {
    await Promise.all(rows.slice(offset, offset + 5).map(async (row) => {
      try {
        await processThumbnailPollJob(env, row.tenant_id, row.id);
      } catch (error) {
        await markUnexpectedJobFailure(env, { type: 'thumbnail-poll', tenantId: row.tenant_id, thumbnailId: row.id }, error);
      }
    }));
  }
}

async function redispatchQueuedAiJobs(env: Env) {
  const [titles, articles, thumbnails] = await Promise.all([
    env.DB.prepare("SELECT task.id, task.tenant_id, task.category_id FROM ai_titles task WHERE task.status = 'QUEUED' AND EXISTS (SELECT 1 FROM ai_api_keys candidate_key WHERE candidate_key.tenant_id = task.tenant_id AND candidate_key.status = 'ACTIVE' AND candidate_key.kind = 'TEXT' AND candidate_key.text_api_key <> '' AND candidate_key.text_api_url <> '' AND candidate_key.text_model <> '' AND candidate_key.text_protocol <> '') ORDER BY task.created_at ASC LIMIT 100").all<{ id: string; tenant_id: string; category_id: string }>(),
    env.DB.prepare("SELECT task.id, task.tenant_id FROM ai_articles task WHERE task.status = 'QUEUED' AND EXISTS (SELECT 1 FROM ai_api_keys candidate_key WHERE candidate_key.tenant_id = task.tenant_id AND candidate_key.status = 'ACTIVE' AND candidate_key.kind = 'TEXT' AND candidate_key.text_api_key <> '' AND candidate_key.text_api_url <> '' AND candidate_key.text_model <> '' AND candidate_key.text_protocol <> '') ORDER BY task.created_at ASC LIMIT 100").all<{ id: string; tenant_id: string }>(),
    env.DB.prepare("SELECT task.id, task.tenant_id FROM ai_thumbnails task WHERE task.status = 'QUEUED' AND EXISTS (SELECT 1 FROM ai_api_keys candidate_key WHERE candidate_key.tenant_id = task.tenant_id AND candidate_key.status = 'ACTIVE' AND candidate_key.kind = 'IMAGE' AND candidate_key.image_api_key <> '' AND candidate_key.image_api_url <> '' AND candidate_key.image_model <> '' AND candidate_key.image_protocol <> '') ORDER BY task.created_at ASC LIMIT 100").all<{ id: string; tenant_id: string }>(),
  ]);
  const jobs: ProductionJob[] = [
    ...(titles.results ?? []).map((row): TitleJob => ({ type: 'title', tenantId: row.tenant_id, categoryId: row.category_id, titleId: row.id })),
    ...(articles.results ?? []).map((row): ArticleJob => ({ type: 'article', tenantId: row.tenant_id, articleId: row.id })),
    ...(thumbnails.results ?? []).map((row): ThumbnailJob => ({ type: 'thumbnail', tenantId: row.tenant_id, thumbnailId: row.id })),
  ];
  if (jobs.length) await dispatchProductionJobs(env, jobs);
}

export async function executeProductionJob(env: Env, job: ProductionJob): Promise<JobResult> {
  return runProductionJob(env, job);
}

export async function failProductionJob(env: Env, job: ProductionJob, error: unknown) {
  await markUnexpectedJobFailure(env, job, error);
}
function base64FromBuffer(buffer: ArrayBuffer) {
  const bytes = new Uint8Array(buffer); let binary = '';
  for (let index = 0; index < bytes.length; index += 0x8000) binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
  return btoa(binary);
}
function mapAiJobState(row: Record<string, unknown>) {
  return {
    status: String(row.status),
    attemptCount: Number(row.attempt_count ?? 0),
    errorMessage: row.error_message ? String(row.error_message) : null,
    aiKeyId: row.ai_key_id ? String(row.ai_key_id) : null,
    startedAt: row.started_at ? String(row.started_at) : null,
    finishedAt: row.finished_at ? String(row.finished_at) : null,
    updatedAt: row.updated_at ? String(row.updated_at) : String(row.created_at),
    createdAt: String(row.created_at),
  };
}
function mapAiTitle(row: Record<string, unknown>) {
  return {
    id: String(row.id),
    categoryId: String(row.category_id),
    topic: String(row.topic),
    title: String(row.title),
    articleId: row.article_id ? String(row.article_id) : null,
    articleStatus: row.article_status ? String(row.article_status) : null,
    articleErrorMessage: row.article_error_message ? String(row.article_error_message) : null,
    ...mapAiJobState(row),
  };
}
function mapAiArticle(row: Record<string, unknown>) {
  return {
    id: String(row.id),
    categoryId: String(row.category_id),
    titleId: String(row.title_id),
    title: String(row.title),
    content: String(row.content),
    thumbnailId: row.thumbnail_id ? String(row.thumbnail_id) : null,
    thumbnailStatus: row.thumbnail_status ? String(row.thumbnail_status) : null,
    thumbnailErrorMessage: row.thumbnail_error_message ? String(row.thumbnail_error_message) : null,
    thumbnailAssetUrl: row.thumbnail_asset_url ? String(row.thumbnail_asset_url) : null,
    ...mapAiJobState(row),
  };
}
function mapAiThumbnail(row: Record<string, unknown>) { return { id: String(row.id), categoryId: String(row.category_id), articleId: String(row.article_id), articleTitle: String(row.article_title), prompt: String(row.prompt), assetUrl: String(row.asset_url), providerStatus: row.provider_status ? String(row.provider_status) : null, ...mapAiJobState(row) }; }
function toCategory(row: Record<string, unknown>, resources: Record<string, unknown[]>) {
  return { id: String(row.id), parentId: row.parent_id ? String(row.parent_id) : null, name: String(row.name), description: row.description ? String(row.description) : null, color: String(row.color), status: String(row.status), contentPrompt: row.content_prompt ? String(row.content_prompt) : null, contentFormat: row.content_format ? String(row.content_format) : null, publishIntervalHours: Number(row.publish_interval_hours ?? 0), updatedAt: String(row.updated_at), bots: resources.bots ?? [], buttons: resources.buttons ?? [], channels: resources.channels ?? [], buttonTemplates: resources['button-templates'] ?? [] };
}
function mapResource(type: ResourceType, row: Record<string, unknown>) {
  const base = { id: String(row.id), categoryId: String(row.category_id), name: String(row.name), status: String(row.status), updatedAt: String(row.updated_at) };
  if (type === 'bots') return { ...base, username: row.username ? String(row.username) : null, tokenHint: row.token_hint ? String(row.token_hint) : null };
  if (type === 'buttons') return { ...base, label: String(row.label), url: String(row.url), sortOrder: Number(row.sort_order ?? 0) };
  if (type === 'channels') return { ...base, username: row.username ? String(row.username) : null, chatId: String(row.chat_id), accountKey: row.account_key ? String(row.account_key) : null, isCollected: Number(row.is_collected ?? 0) === 1, adCleanupEnabled: Number(row.ad_cleanup_enabled ?? 0) === 1, replacePreviousPush: Number(row.replace_previous_push ?? 0) === 1, pushTtlMinutes: row.push_ttl_minutes === null || row.push_ttl_minutes === undefined || row.push_ttl_minutes === '' ? null : Number(row.push_ttl_minutes) };
  const buttons = Array.isArray(row.buttons) ? row.buttons : [];
  return { ...base, description: row.description ? String(row.description) : null, silent: Number(row.silent ?? 0) === 1, buttons };
}

function sqliteFlag(value: unknown) {
  return value === true || value === 1 || value === '1' ? 1 : 0;
}

async function getCategoryBoundary(db: Database, id: string, tenantId: string) {
  return db.prepare('SELECT id, parent_id FROM categories WHERE id = ? AND tenant_id = ? LIMIT 1').bind(id, tenantId).first<{ id: string; parent_id: string | null }>();
}

function isChannelUniqueError(error: unknown) {
  const text = error instanceof Error ? `${error.message} ${error.cause ?? ''}` : String(error);
  return /unique constraint|duplicate key/i.test(text);
}

function isUniqueConstraintError(error: unknown) {
  const text = error instanceof Error ? `${error.message} ${error.cause ?? ''}` : String(error);
  return /unique constraint|duplicate key/i.test(text);
}

function channelBoundMessage(categoryName: string) {
  return `已绑定在「${categoryName}」`;
}

async function findBoundChannel(db: Database, tenantId: string, chatId: string, exceptId?: string) {
  const row = await db.prepare(
    `SELECT channels.id, categories.name AS category_name
     FROM channels INNER JOIN categories ON categories.id = channels.category_id AND categories.tenant_id = channels.tenant_id
     WHERE channels.tenant_id = ? AND channels.chat_id = ? LIMIT 1`,
  ).bind(tenantId, chatId).first<{ id: string; category_name: string }>();
  if (!row || row.id === exceptId) return null;
  return row;
}

async function listResources(db: Database, categoryId: string, tenantId: string, type: ResourceType) {
  const table = resourceTable[type];
  const order = type === 'buttons' ? 'sort_order ASC, updated_at DESC' : 'updated_at DESC';
  const result = await db.prepare(`SELECT * FROM ${table} WHERE category_id = ? AND tenant_id = ? ORDER BY ${order} LIMIT 200`).bind(categoryId, tenantId).all<Record<string, unknown>>();
  if (type !== 'button-templates') return (result.results ?? []).map((row) => mapResource(type, row));
  return Promise.all((result.results ?? []).map(async (row) => {
    const details = await db.prepare('SELECT label, url, sort_order FROM template_buttons WHERE template_id = ? AND category_id = ? AND tenant_id = ? ORDER BY sort_order ASC').bind(String(row.id), categoryId, tenantId).all<Record<string, unknown>>();
    return mapResource(type, { ...row, buttons: (details.results ?? []).map((item) => ({ label: String(item.label), url: String(item.url), sortOrder: Number(item.sort_order) })) });
  }));
}

async function listCategory(db: Database, categoryId: string, tenantId: string) {
  const category = await db.prepare('SELECT * FROM categories WHERE id = ? AND tenant_id = ? LIMIT 1').bind(categoryId, tenantId).first<Record<string, unknown>>();
  if (!category) return null;
  const [bots, buttons, channels, templates] = await Promise.all([
    listResources(db, categoryId, tenantId, 'bots'), listResources(db, categoryId, tenantId, 'buttons'), listResources(db, categoryId, tenantId, 'channels'), listResources(db, categoryId, tenantId, 'button-templates'),
  ]);
  return toCategory(category, { bots, buttons, channels, 'button-templates': templates });
}

async function deleteWorkspaceObjects(bucket: ObjectStorage | undefined, workspaceId: string) {
  if (!bucket) return;
  let cursor: string | undefined;
  do {
    const page = await bucket.list({ prefix: `thumbnails/${workspaceId}/`, cursor });
    if (page.objects.length) await bucket.delete(page.objects.map((object) => object.key));
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
}

async function writeGenerationLog(db: Database, tenantId: string, categoryId: string, stage: 'TITLE' | 'ARTICLE' | 'THUMBNAIL', status: 'SUCCESS' | 'FAILED', itemName: string | null, message: string) {
  await db.prepare('INSERT INTO generation_logs (id, tenant_id, category_id, stage, status, item_name, message, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').bind(newId('log'), tenantId, categoryId, stage, status, itemName, message.slice(0, 500), now()).run();
}

function normalizeTelegramChatReference(value: string) {
  const trimmed = value.trim();
  const publicLink = trimmed.match(/^(?:https?:\/\/)?t\.me\/([a-zA-Z0-9_]+)\/?$/i);
  if (publicLink) return `@${publicLink[1]}`;
  if (/^[a-zA-Z][a-zA-Z0-9_]{3,}$/.test(trimmed)) return `@${trimmed}`;
  return trimmed;
}

async function verifyTelegramBot(token: string) {
  const response = await telegramFetch(`https://api.telegram.org/bot${token}/getMe`);
  const result = await response.json() as { ok: boolean; result?: { id: number; username?: string; first_name?: string }; description?: string };
  if (!response.ok || !result.ok || !result.result) {
    throw new Error(result.description || 'Bot Token 无效或 Telegram 无法访问');
  }
  return {
    id: result.result.id,
    username: result.result.username ?? null,
    displayName: result.result.first_name ?? null,
  };
}

async function verifyBotChannelAdmin(token: string, chatId: string, username?: string | null) {
  const me = await verifyTelegramBot(token);
  const candidates = [...new Set([username ? normalizeTelegramChatReference(username) : '', normalizeTelegramChatReference(chatId)].filter(Boolean))];
  for (const candidate of candidates) {
    const chatResponse = await telegramFetch(`https://api.telegram.org/bot${token}/getChat?chat_id=${encodeURIComponent(candidate)}`);
    const chat = await chatResponse.json() as { ok: boolean; result?: { id: number; username?: string }; description?: string };
    if (!chatResponse.ok || !chat.ok || !chat.result) continue;
    const memberResponse = await telegramFetch(`https://api.telegram.org/bot${token}/getChatMember?chat_id=${chat.result.id}&user_id=${me.id}`);
    const member = await memberResponse.json() as { ok: boolean; result?: { status?: string }; description?: string };
    if (!memberResponse.ok || !member.ok) throw new Error(member.description || '无法读取频道管理员信息');
    if (!['administrator', 'creator'].includes(member.result?.status ?? '')) throw new Error('机器人已找到频道，但不是频道管理员');
    return { chatId: String(chat.result.id), username: chat.result.username ?? username?.replace(/^@/, '') ?? null };
  }
  throw new Error('找不到频道。公开频道请填写 @用户名 或 t.me/用户名；私有频道请填写以 -100 开头的 Chat ID，并先把机器人加入频道');
}

type TelegramChatMember = { status?: string } & Partial<Record<(typeof channelAdminPermissionFields)[number][1], boolean>>;

async function getTelegramChatMember(token: string, chatId: string, userId: number) {
  const response = await telegramFetch(`https://api.telegram.org/bot${token}/getChatMember?chat_id=${encodeURIComponent(chatId)}&user_id=${userId}`);
  const result = await response.json() as { ok: boolean; result?: TelegramChatMember; description?: string };
  return { response, result };
}

async function promoteTelegramChannelAdmin(token: string, chatId: string, userId: number, permissions: ChannelAdminPermissions) {
  const me = await verifyTelegramBot(token);
  if (me.id === userId) throw new Error('机器人已经是频道管理员，不能将自身重复添加为管理员');

  const botMember = await getTelegramChatMember(token, chatId, me.id);
  if (!botMember.response.ok || !botMember.result.ok || !botMember.result.result) throw new Error(botMember.result.description || '无法读取机器人的频道权限');
  const botRights = botMember.result.result;
  if (!['administrator', 'creator'].includes(botRights.status ?? '')) throw new Error('机器人不是该频道的管理员');
  if (botRights.status !== 'creator' && botRights.can_promote_members !== true) throw new Error('机器人没有“添加管理员”权限，请先在 Telegram 中授予');

  if (botRights.status !== 'creator') {
    const missingRights = channelAdminPermissionFields
      .filter(([key, telegramKey]) => permissions[key] && botRights[telegramKey] !== true)
      .map(([, , label]) => label);
    if (missingRights.length) throw new Error(`机器人自身缺少以下权限，无法转授：${missingRights.join('、')}`);
  }

  const targetMember = await getTelegramChatMember(token, chatId, userId);
  if (targetMember.response.ok && targetMember.result.ok && ['administrator', 'creator'].includes(targetMember.result.result?.status ?? '')) {
    throw new Error('该用户已经是频道管理员');
  }

  const payload: Record<string, string | number | boolean> = {
    chat_id: chatId,
    user_id: userId,
    is_anonymous: permissions.isAnonymous,
    can_manage_chat: true,
    can_pin_messages: false,
    can_manage_topics: false,
    can_manage_tags: false,
  };
  for (const [key, telegramKey] of channelAdminPermissionFields) payload[telegramKey] = permissions[key];
  await telegramCall(token, 'promoteChatMember', JSON.stringify(payload), true);
}

function clipTelegramText(value: string, max: number) {
  if (value.length <= max) return { text: value, truncated: false };
  return { text: `${value.slice(0, Math.max(0, max - 1))}…`, truncated: true };
}

function telegramPostText(title: string, content: string) {
  return `${title.trim()}\n\n${content.trim()}`.trim();
}

function telegramReplyMarkup(buttons: Array<{ label: string; url: string }>) {
  const items = buttons
    .filter((button) => /^https?:\/\//i.test(button.url) && button.label.trim())
    .slice(0, 12)
    .map((button) => ({ text: button.label.trim(), url: button.url }));
  const rows: Array<Array<{ text: string; url: string }>> = [];
  for (let index = 0; index < items.length; index += 2) rows.push(items.slice(index, index + 2));
  return rows.length ? { inline_keyboard: rows } : undefined;
}

function decodeDataImage(url: string) {
  const match = url.match(/^data:image\/[\w+.-]+;base64,(.+)$/i);
  if (!match) return null;
  const binary = atob(match[1]);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

function thumbnailObjectKey(assetUrl: string, tenantId: string) {
  const match = assetUrl.match(/\/assets\/([^/]+)\/([^/.]+)\.png(?:\?.*)?$/);
  if (!match) return null;
  if (decodeURIComponent(match[1]) !== tenantId) return null;
  return `thumbnails/${tenantId}/${match[2]}.png`;
}

async function loadThumbnailBytes(env: Env, tenantId: string, assetUrl: string | null) {
  if (!assetUrl) return null;
  const embedded = decodeDataImage(assetUrl);
  if (embedded) return embedded.buffer.slice(embedded.byteOffset, embedded.byteOffset + embedded.byteLength) as ArrayBuffer;
  const key = thumbnailObjectKey(assetUrl, tenantId);
  if (!key || !env.ASSETS) return null;
  const object = await env.ASSETS.get(key);
  if (!object) return null;
  return object.arrayBuffer();
}

function fetchErrorDetail(error: unknown) {
  const fallback = error instanceof Error ? error.message : '未知网络错误';
  const cause = error instanceof Error ? (error as Error & { cause?: unknown }).cause : null;
  if (!cause || typeof cause !== 'object') return fallback;
  const detail = cause as { code?: unknown; message?: unknown };
  const code = typeof detail.code === 'string' ? detail.code : '';
  const message = typeof detail.message === 'string' ? detail.message : '';
  if (code && message && !message.includes(code)) return `${code}: ${message}`;
  return message || code || fallback;
}

async function telegramFetch(url: string, init?: RequestInit) {
  try {
    return await fetch(url, { ...init, signal: init?.signal ?? AbortSignal.timeout(30_000) });
  } catch (error) {
    throw new Error(`Telegram 网络请求失败：${fetchErrorDetail(error)}`);
  }
}

async function telegramCall(token: string, method: string, body: BodyInit, json = false) {
  const response = await telegramFetch(`https://api.telegram.org/bot${token}/${method}`, {
    method: 'POST',
    headers: json ? { 'content-type': 'application/json' } : undefined,
    body,
    signal: AbortSignal.timeout(30_000),
  });
  let result: { ok: boolean; description?: string };
  try {
    result = await response.json() as { ok: boolean; description?: string };
  } catch {
    throw new Error(`Telegram 返回内容无法解析（HTTP ${response.status}）`);
  }
  if (!response.ok || !result.ok) throw new Error(result.description || 'Telegram 发送失败');
  return (result as { result?: { message_id?: number } }).result ?? {};
}

async function fetchRemoteImage(url: string) {
  let response: Response;
  try {
    response = await fetchPublic(url, { method: 'GET', signal: AbortSignal.timeout(20_000) });
  } catch (error) {
    if (error instanceof RestrictedUrlError) return null;
    throw error;
  }
  if (!response.ok) return null;
  const length = Number(response.headers.get('content-length') ?? 0);
  if (length > 10 * 1024 * 1024) return null;
  const buffer = await response.arrayBuffer();
  if (buffer.byteLength > 10 * 1024 * 1024) return null;
  const contentType = response.headers.get('content-type') || 'image/jpeg';
  return { buffer, contentType: contentType.startsWith('image/') ? contentType : 'image/jpeg' };
}

function telegramEntityField(photo: ArrayBuffer | string | null, entities?: TelegramCustomEmoji[]) {
  if (!entities?.length) return {};
  return photo ? { caption_entities: entities } : { entities };
}

async function sendTelegramPost(token: string, chatId: string, text: string, photo: ArrayBuffer | string | null, markup: unknown, silent = false, photoType = 'image/png', entities?: TelegramCustomEmoji[]) {
  if (typeof photo === 'string' && /^https?:\/\//i.test(photo)) {
    try {
      return sentMessageId(await telegramCall(token, 'sendPhoto', JSON.stringify({
        chat_id: chatId,
        photo,
        caption: text,
        disable_notification: silent || undefined,
        reply_markup: markup,
        ...telegramEntityField(photo, entities),
      }), true));
    } catch (error) {
      if (error instanceof Error && error.message === 'Telegram 没有返回消息编号，已中止发送') throw error;
      const fetched = await fetchRemoteImage(photo);
      if (!fetched) throw new Error('图片地址无法下载，请换成可公开访问的 https 图片');
      return sendTelegramPost(token, chatId, text, fetched.buffer, markup, silent, photoType, entities);
    }
  }
  if (photo && typeof photo !== 'string') {
    const form = new FormData();
    form.set('chat_id', chatId);
    form.set('caption', text);
    const extension = photoType === 'image/jpeg' ? 'jpg' : photoType === 'image/webp' ? 'webp' : photoType === 'image/gif' ? 'gif' : 'png';
    form.append('photo', new Blob([photo], { type: photoType }), `cover.${extension}`);
    if (markup) form.set('reply_markup', JSON.stringify(markup));
    const captionEntities = telegramEntityField(photo, entities).caption_entities;
    if (captionEntities) form.set('caption_entities', JSON.stringify(captionEntities));
    if (silent) form.set('disable_notification', 'true');
    return sentMessageId(await telegramCall(token, 'sendPhoto', form));
  }
  return sentMessageId(await telegramCall(token, 'sendMessage', JSON.stringify({ chat_id: chatId, text, disable_web_page_preview: true, disable_notification: silent || undefined, reply_markup: markup, ...telegramEntityField(null, entities) }), true));
}

function sentMessageId(sent: { message_id?: number }) {
  if (!sent.message_id) throw new Error('Telegram 没有返回消息编号，已中止发送');
  return sent.message_id;
}

async function sendRememberedChannelPost(env: Env, tenantId: string, token: string, chatId: string, text: string, photo: ArrayBuffer | string | null, markup: unknown, silent: boolean, source: 'AD' | 'POST', photoType = 'image/png', entities?: TelegramCustomEmoji[], captionReady = false, deleteAt: string | null = null) {
  const outgoing = captionReady ? text : textWithOwnedMarker(text, photo ? 1024 : 4096);
  const messageId = await sendTelegramPost(token, chatId, outgoing, photo, markup, silent, photoType, captionReady ? entities : undefined);
  try {
    await recordOutboundMessage(env, tenantId, chatId, messageId, source, deleteAt);
  } catch (error) {
    console.error(JSON.stringify({ event: 'outbound_record_failed', chatId, messageId, message: error instanceof Error ? error.message : String(error) }));
  }
  return messageId;
}

async function deleteTelegramMessage(token: string, chatId: string, messageId: number) {
  try {
    await telegramCall(token, 'deleteMessage', JSON.stringify({ chat_id: chatId, message_id: messageId }), true);
    return true;
  } catch (error) {
    const message = error instanceof Error ? error.message : '';
    return /message to delete not found/i.test(message);
  }
}

async function deletePreviousCollectedPush(env: Env, tenantId: string, token: string, chatId: string) {
  const previous = await env.DB.prepare(`SELECT message_id FROM outbound_channel_messages
    WHERE tenant_id = ? AND chat_id = ? AND source = 'AD'
    ORDER BY created_at DESC, message_id DESC LIMIT 1`).bind(tenantId, chatId).first<{ message_id: number | string }>();
  const messageId = Number(previous?.message_id);
  if (!Number.isSafeInteger(messageId)) return;
  const removed = await deleteTelegramMessage(token, chatId, messageId);
  if (!removed) return;
  await env.DB.prepare('UPDATE outbound_channel_messages SET delete_at = NULL WHERE tenant_id = ? AND chat_id = ? AND message_id = ?')
    .bind(tenantId, chatId, messageId).run();
}

function pushDeleteAt(minutes: number | null | undefined) {
  const ttl = Number(minutes ?? 0);
  if (!Number.isInteger(ttl) || ttl < 1 || ttl > 1440) return null;
  return new Date(Date.now() + ttl * 60_000).toISOString();
}

function adNameFromContent(content: string, name?: string) {
  const trimmed = name?.trim();
  if (trimmed) return trimmed.slice(0, 80);
  const plain = compileTelegramCustomEmoji(content).text.trim().split(/\n/)[0] ?? '';
  return plain.slice(0, 80) || '广告帖';
}

function parseAdButtons(raw: unknown): Array<{ label: string; url: string }> {
  if (Array.isArray(raw)) {
    return raw.filter((item): item is { label: string; url: string } => item && typeof item.label === 'string' && typeof item.url === 'string').map((item) => ({ label: item.label.trim(), url: item.url.trim() }));
  }
  if (typeof raw !== 'string') return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    return parseAdButtons(parsed);
  } catch {
    return [];
  }
}

function mapAdPost(row: Record<string, unknown>) {
  return {
    id: String(row.id),
    categoryId: String(row.category_id),
    name: String(row.name),
    content: String(row.content),
    imageUrl: String(row.image_url),
    buttons: parseAdButtons(row.buttons),
    status: String(row.status) === 'INACTIVE' ? 'INACTIVE' : 'ACTIVE',
    lastPublishedAt: row.last_published_at ? String(row.last_published_at) : null,
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

const adImageName = /^adimg_[a-z0-9]+\.(jpg|png|webp|gif)$/i;
const adImageLimit = 10 * 1024 * 1024;

function adImagePath(imageUrl: string) {
  const trimmed = imageUrl.trim();
  if (trimmed.startsWith('/')) return trimmed.split(/[?#]/)[0] ?? '';
  try {
    return new URL(trimmed).pathname;
  } catch {
    return '';
  }
}

function adImageObjectKey(imageUrl: string, tenantId: string) {
  const match = adImagePath(imageUrl).match(/^(?:\/api)?(?:\/[^/]+)*\/(?:ads|ad-images)\/([^/]+)\/(adimg_[a-z0-9]+)\.(jpg|png|webp|gif)$/i);
  if (!match) return null;
  let owner = match[1] ?? '';
  try {
    owner = decodeURIComponent(owner);
  } catch {
    return null;
  }
  if (owner !== tenantId) return null;
  return `ads/${tenantId}/${match[2]}.${match[3]!.toLowerCase()}`;
}

function looksLikeStoredAdImage(imageUrl: string) {
  return /\/(?:ads|ad-images)\/[^/]+\/adimg_[a-z0-9]+\.(jpg|png|webp|gif)$/i.test(adImagePath(imageUrl));
}

function sniffAdImage(bytes: Uint8Array) {
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return { ext: 'jpg', contentType: 'image/jpeg' };
  if (bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return { ext: 'png', contentType: 'image/png' };
  if (bytes.length >= 6 && bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x38) return { ext: 'gif', contentType: 'image/gif' };
  if (bytes.length >= 12 && bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50) return { ext: 'webp', contentType: 'image/webp' };
  return null;
}

function adImageContentType(filename: string) {
  const ext = filename.split('.').pop()?.toLowerCase();
  if (ext === 'jpg' || ext === 'jpeg') return 'image/jpeg';
  if (ext === 'webp') return 'image/webp';
  if (ext === 'gif') return 'image/gif';
  return 'image/png';
}

async function mediaLibraryPublicBase(db: Database) {
  try {
    const row = await db.prepare("SELECT enabled, public_base_url FROM app_media_settings WHERE id = 'default' LIMIT 1").first<{ enabled: number | string; public_base_url: string }>();
    if (!row || Number(row.enabled) !== 1) return '';
    return String(row.public_base_url ?? '').trim().replace(/\/+$/, '');
  } catch {
    return '';
  }
}

function storedAdImageUrl(env: Env, tenantId: string, filename: string, publicBase: string) {
  if (publicBase) return `${publicBase}/ads/${tenantId}/${filename}`;
  const path = `/api/ad-images/${encodeURIComponent(tenantId)}/${filename}`;
  return env.publicBaseUrl ? `${env.publicBaseUrl.replace(/\/+$/, '')}${path}` : path;
}

async function assertAdImageUrl(env: Env, tenantId: string, imageUrl: string) {
  if (adImageObjectKey(imageUrl, tenantId)) return null;
  if (looksLikeStoredAdImage(imageUrl)) return '图片不属于当前用户的图库';
  return publicUrlError(imageUrl, false);
}

async function readStoredAdImage(env: Env, tenantId: string, imageUrl: string) {
  const key = adImageObjectKey(imageUrl, tenantId);
  if (!key) return null;
  if (!env.ASSETS) return 'missing' as const;
  const object = await env.ASSETS.get(key);
  if (!object) return 'missing' as const;
  return { buffer: await object.arrayBuffer(), contentType: object.httpMetadata?.contentType || adImageContentType(key) };
}

async function deleteStoredAdImage(env: Env, tenantId: string, imageUrl: string) {
  const key = adImageObjectKey(imageUrl, tenantId);
  if (!key || !env.ASSETS) return;
  await env.ASSETS.delete(key);
}

const adImageUrlSchema = z.string().trim().max(1000).refine((value) => {
  if (value.startsWith('/api/ad-images/') && adImageName.test(value.split('/').pop() ?? '')) return true;
  try {
    const url = new URL(value);
    return url.protocol === 'http:' || url.protocol === 'https:';
  } catch {
    return false;
  }
}, '请上传图片，或填写可访问的图片 URL');

const adPostSchema = z.object({
  name: z.string().trim().max(80).optional(),
  content: z.string().trim().min(1).max(4096),
  imageUrl: adImageUrlSchema,
  buttons: z.array(z.object({ label: z.string().trim().min(1).max(80), url: z.string().url().max(500) })).max(12).optional(),
  status: z.enum(['ACTIVE', 'INACTIVE']).optional(),
});

async function collectedAdTargets(db: Database, tenantId: string, primaryId: string) {
  return db.prepare(`SELECT channels.id, channels.name, channels.username, channels.chat_id, channels.replace_previous_push, channels.push_ttl_minutes
    FROM channels
    INNER JOIN categories child ON child.id = channels.category_id AND child.tenant_id = channels.tenant_id
    WHERE channels.tenant_id = ? AND child.parent_id = ? AND channels.is_collected = 1 AND channels.status = 'ACTIVE'
    ORDER BY child.created_at ASC, channels.updated_at DESC`).bind(tenantId, primaryId).all<{ id: string; name: string; username: string | null; chat_id: string; replace_previous_push: number | null; push_ttl_minutes: number | null }>();
}

async function publishAdPost(env: Env, tenantId: string, categoryId: string, adId: string): Promise<PublishAttempt> {
  const empty: PublishAttempt = { ok: false, sent: [], failed: [], truncated: false, publishedAt: null };
  const boundary = await getCategoryBoundary(env.DB, categoryId, tenantId);
  if (!boundary) return { ...empty, error: '分类不存在或无权访问' };
  if (boundary.parent_id) return { ...empty, error: '广告发布属于一级分类' };
  const ad = await env.DB.prepare('SELECT * FROM ad_posts WHERE id = ? AND category_id = ? AND tenant_id = ? LIMIT 1').bind(adId, categoryId, tenantId).first<Record<string, unknown>>();
  if (!ad) return { ...empty, error: '广告帖不存在或无权访问' };
  const bot = await env.DB.prepare("SELECT token_ciphertext FROM bots WHERE category_id = ? AND tenant_id = ? AND token_ciphertext IS NOT NULL AND token_ciphertext <> '' ORDER BY status = 'ACTIVE' DESC, updated_at DESC LIMIT 1").bind(categoryId, tenantId).first<{ token_ciphertext: string }>();
  if (!bot) return { ...empty, error: '请先在一级分类添加带有效 Token 的机器人' };
  const channels = await collectedAdTargets(env.DB, tenantId, categoryId);
  const targets = channels.results ?? [];
  if (!targets.length) return { ...empty, error: '还没有已收录且启用的频道，无法发布' };
  const markup = telegramReplyMarkup(parseAdButtons(ad.buttons));
  const clipped = prepareTelegramCaption(String(ad.content), 1024, ownedPostMarker);
  const imageUrl = String(ad.image_url);
  let stored: Awaited<ReturnType<typeof readStoredAdImage>>;
  try {
    stored = await readStoredAdImage(env, tenantId, imageUrl);
  } catch {
    return { ...empty, error: '读取图库图片失败' };
  }
  if (stored === 'missing') return { ...empty, error: '图库中的广告图片不存在' };
  const photo = stored ? stored.buffer : imageUrl;
  const photoType = stored?.contentType ?? 'image/jpeg';
  const sent: Array<{ name: string; chatId: string }> = [];
  const failedList: Array<{ name: string; chatId: string; message: string }> = [];
  for (const row of targets) {
    try {
      if (Number(row.replace_previous_push) === 1) await deletePreviousCollectedPush(env, tenantId, bot.token_ciphertext, row.chat_id);
      await sendRememberedChannelPost(env, tenantId, bot.token_ciphertext, row.chat_id, clipped.text, photo, markup, false, 'AD', photoType, clipped.entities, true, pushDeleteAt(row.push_ttl_minutes));
      sent.push({ name: row.name, chatId: row.chat_id });
    } catch (error) {
      failedList.push({ name: row.name, chatId: row.chat_id, message: error instanceof Error ? error.message : '发送失败' });
    }
  }
  const publishedAt = sent.length ? now() : (ad.last_published_at ? String(ad.last_published_at) : null);
  if (sent.length) {
    await env.DB.prepare('UPDATE ad_posts SET last_published_at = ?, updated_at = ? WHERE id = ? AND tenant_id = ?').bind(publishedAt, now(), adId, tenantId).run();
  }
  if (!sent.length) {
    const detail = failedList.length === 1 ? `${failedList[0].name} 发送失败：${failedList[0].message}` : `发送失败：${failedList.map((item) => `${item.name}（${item.message}）`).join('；')}`;
    return { ok: false, error: detail, sent, failed: failedList, truncated: clipped.truncated, publishedAt };
  }
  return { ok: true, sent, failed: failedList, truncated: clipped.truncated, publishedAt };
}

async function drainDueAdPublishes(env: Env) {
  const categories = await env.DB.prepare("SELECT id, tenant_id, ad_interval_hours, ad_last_published_at, ad_rotation_created_at, ad_rotation_id FROM categories WHERE parent_id IS NULL AND status = 'RUNNING' AND ad_pool_enabled = 1 AND ad_interval_hours > 0").all<{ id: string; tenant_id: string; ad_interval_hours: number; ad_last_published_at: string | null; ad_rotation_created_at: string | null; ad_rotation_id: string | null }>();
  for (const category of categories.results ?? []) {
    const intervalHours = Number(category.ad_interval_hours ?? 0);
    if (intervalHours <= 0) continue;
    if (category.ad_last_published_at && Date.now() - Date.parse(category.ad_last_published_at) < intervalHours * 60 * 60 * 1000) continue;
    // Keep the cursor's ordering key even if its advertisement is later deleted.
    let ad = category.ad_rotation_created_at && category.ad_rotation_id
      ? await env.DB.prepare("SELECT id, name, created_at FROM ad_posts WHERE category_id = ? AND tenant_id = ? AND status = 'ACTIVE' AND (created_at > ? OR (created_at = ? AND id > ?)) ORDER BY created_at ASC, id ASC LIMIT 1")
        .bind(category.id, category.tenant_id, category.ad_rotation_created_at, category.ad_rotation_created_at, category.ad_rotation_id).first<{ id: string; name: string; created_at: string }>()
      : null;
    if (!ad) ad = await env.DB.prepare("SELECT id, name, created_at FROM ad_posts WHERE category_id = ? AND tenant_id = ? AND status = 'ACTIVE' ORDER BY created_at ASC, id ASC LIMIT 1")
      .bind(category.id, category.tenant_id).first<{ id: string; name: string; created_at: string }>();
    if (!ad) continue;
    const result = await publishAdPost(env, category.tenant_id, category.id, ad.id);
    if (result.ok && result.publishedAt) {
      await env.DB.prepare('UPDATE categories SET ad_last_published_at = ?, ad_rotation_created_at = ?, ad_rotation_id = ?, updated_at = ? WHERE id = ? AND tenant_id = ?').bind(result.publishedAt, ad.created_at, ad.id, now(), category.id, category.tenant_id).run();
    }
    await writeGenerationLog(env.DB, category.tenant_id, category.id, 'ARTICLE', result.ok ? 'SUCCESS' : 'FAILED', ad.name, result.ok ? '广告池自动推送成功' : `广告池自动推送失败：${result.error ?? '未知错误'}`).catch(() => undefined);
  }
}

async function drainDuePushDeletions(env: Env) {
  const due = await env.DB.prepare(`SELECT messages.tenant_id, messages.chat_id, messages.message_id, bots.token_ciphertext
    FROM outbound_channel_messages messages
    INNER JOIN channels ON channels.tenant_id = messages.tenant_id AND channels.chat_id = messages.chat_id
    INNER JOIN categories child ON child.id = channels.category_id AND child.tenant_id = channels.tenant_id
    INNER JOIN bots ON bots.id = (
      SELECT id FROM bots
      WHERE category_id = child.parent_id AND tenant_id = messages.tenant_id
        AND status = 'ACTIVE' AND token_ciphertext IS NOT NULL AND token_ciphertext <> ''
      ORDER BY updated_at DESC
      LIMIT 1
    )
    WHERE messages.source = 'AD' AND messages.delete_at IS NOT NULL AND messages.delete_at <= ?
    ORDER BY messages.delete_at ASC
    LIMIT 50`).bind(now()).all<{ tenant_id: string; chat_id: string; message_id: number | string; token_ciphertext: string }>();
  for (const row of due.results ?? []) {
    const messageId = Number(row.message_id);
    if (!Number.isSafeInteger(messageId)) continue;
    const removed = await deleteTelegramMessage(row.token_ciphertext, row.chat_id, messageId);
    if (!removed) continue;
    await env.DB.prepare('UPDATE outbound_channel_messages SET delete_at = NULL WHERE tenant_id = ? AND chat_id = ? AND message_id = ?')
      .bind(row.tenant_id, row.chat_id, messageId).run();
  }
}

const completePostExists = `EXISTS (SELECT 1 FROM ai_thumbnails thumbnail WHERE thumbnail.article_id = article.id AND thumbnail.tenant_id = article.tenant_id AND thumbnail.status = 'COMPLETED')`;

function nextPublishAt(lastPublishedAt: string | null, intervalHours: number) {
  if (intervalHours <= 0) return null;
  if (!lastPublishedAt) return now();
  return new Date(Date.parse(lastPublishedAt) + intervalHours * 60 * 60 * 1000).toISOString();
}

type PublishAttempt = {
  ok: boolean;
  error?: string;
  sent: Array<{ name: string; chatId: string }>;
  failed: Array<{ name: string; chatId: string; message: string }>;
  truncated: boolean;
  publishedAt: string | null;
};

type PostChannel = { id: string; name: string; chatId: string };

async function reservePostChannelSlot(env: Env, tenantId: string, categoryId: string) {
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const row = await env.DB.prepare('SELECT post_channel_cursor FROM categories WHERE id = ? AND tenant_id = ? LIMIT 1')
      .bind(categoryId, tenantId).first<{ post_channel_cursor: number }>();
    if (!row) return null;
    const cursor = Number(row.post_channel_cursor ?? 0);
    const updated = await env.DB.prepare('UPDATE categories SET post_channel_cursor = post_channel_cursor + 1 WHERE id = ? AND tenant_id = ? AND post_channel_cursor = ?')
      .bind(categoryId, tenantId, cursor).run();
    if (Number(updated.meta.changes ?? 0) > 0) return cursor;
  }
  throw new Error('频道轮转分配正忙，请稍后重试');
}

async function assignPostChannel(env: Env, tenantId: string, categoryId: string, article: { id: string; assigned_channel_id: string | null }): Promise<PostChannel | null> {
  if (article.assigned_channel_id) {
    const assigned = await env.DB.prepare("SELECT id, name, chat_id FROM channels WHERE id = ? AND category_id = ? AND tenant_id = ? AND is_collected = 0 AND status = 'ACTIVE' LIMIT 1")
      .bind(article.assigned_channel_id, categoryId, tenantId).first<{ id: string; name: string; chat_id: string }>();
    if (assigned) return { id: assigned.id, name: assigned.name, chatId: assigned.chat_id };
  }
  const channels = await env.DB.prepare("SELECT id, name, chat_id FROM channels WHERE category_id = ? AND tenant_id = ? AND is_collected = 0 AND status = 'ACTIVE' ORDER BY created_at ASC, id ASC")
    .bind(categoryId, tenantId).all<{ id: string; name: string; chat_id: string }>();
  const targets = channels.results ?? [];
  if (!targets.length) return null;
  const slot = await reservePostChannelSlot(env, tenantId, categoryId);
  if (slot === null) return null;
  const selected = targets[((slot % targets.length) + targets.length) % targets.length]!;
  await env.DB.prepare("UPDATE ai_articles SET assigned_channel_id = ?, assigned_channel_name = ?, assigned_channel_chat_id = ? WHERE id = ? AND tenant_id = ? AND published_at IS NULL AND publish_status = 'SENDING'")
    .bind(selected.id, selected.name, selected.chat_id, article.id, tenantId).run();
  return { id: selected.id, name: selected.name, chatId: selected.chat_id };
}

async function publishCompletedArticle(env: Env, tenantId: string, categoryId: string, postId: string): Promise<PublishAttempt> {
  const empty: PublishAttempt = { ok: false, sent: [], failed: [], truncated: false, publishedAt: null };
  const boundary = await getCategoryBoundary(env.DB, categoryId, tenantId);
  if (!boundary?.parent_id) return { ...empty, error: '帖子发布只属于二级分类' };
  const article = await env.DB.prepare("SELECT id, title, content, published_at, publish_status, assigned_channel_id FROM ai_articles WHERE id = ? AND category_id = ? AND tenant_id = ? AND status = 'COMPLETED' LIMIT 1")
    .bind(postId, categoryId, tenantId).first<{ id: string; title: string; content: string; published_at: string | null; publish_status: string; assigned_channel_id: string | null }>();
  if (!article) return { ...empty, error: '帖子不存在或无权访问' };
  if (article.published_at || article.publish_status === 'SENT') return { ...empty, error: '该帖已经发送过，不能重复发送' };
  if (article.publish_status === 'SENDING') return { ...empty, error: '该帖正在发送，请勿重复操作' };
  const thumb = await env.DB.prepare("SELECT asset_url FROM ai_thumbnails WHERE article_id = ? AND tenant_id = ? AND status = 'COMPLETED' ORDER BY created_at DESC LIMIT 1").bind(article.id, tenantId).first<{ asset_url: string }>();
  if (!thumb) return { ...empty, error: '完整帖子需要已完成的配图' };
  const bot = await env.DB.prepare("SELECT token_ciphertext FROM bots WHERE category_id = ? AND tenant_id = ? AND status = 'ACTIVE' AND token_ciphertext IS NOT NULL AND token_ciphertext <> '' ORDER BY updated_at DESC LIMIT 1").bind(boundary.parent_id, tenantId).first<{ token_ciphertext: string }>();
  if (!bot) return { ...empty, error: '请先在一级分类添加带有效 Token 的机器人' };
  const templates = await env.DB.prepare("SELECT details.label, details.url, templates.silent FROM template_buttons details INNER JOIN button_templates templates ON templates.id = details.template_id WHERE templates.category_id = ? AND templates.tenant_id = ? AND templates.status = 'ACTIVE' ORDER BY templates.updated_at DESC, details.sort_order ASC")
    .bind(boundary.parent_id, tenantId).all<Record<string, unknown>>();
  const attemptedAt = now();
  const claimed = await env.DB.prepare("UPDATE ai_articles SET publish_status = 'SENDING', publish_error = NULL, publish_attempt_count = publish_attempt_count + 1, publish_attempted_at = ? WHERE id = ? AND tenant_id = ? AND published_at IS NULL AND publish_status IN ('UNSENT', 'FAILED')")
    .bind(attemptedAt, article.id, tenantId).run();
  if (!Number(claimed.meta.changes ?? 0)) return { ...empty, error: '该帖正在发送或已经发送，请刷新后重试' };
  const markup = telegramReplyMarkup((templates.results ?? []).map((item) => ({ label: String(item.label), url: String(item.url) })));
  const silent = (templates.results ?? []).some((item) => Number(item.silent) === 1);
  let target: PostChannel | null = null;
  let clipped = { text: '', truncated: false };
  try {
    target = await assignPostChannel(env, tenantId, categoryId, article);
    if (!target) throw new Error('还没有未收录且启用的频道，无法发布普通帖子');
    const photo = await loadThumbnailBytes(env, tenantId, thumb.asset_url);
    clipped = clipTelegramText(telegramPostText(article.title, article.content), photo ? 1024 : 4096);
    const eligible = await env.DB.prepare("SELECT id FROM channels WHERE id = ? AND category_id = ? AND tenant_id = ? AND is_collected = 0 AND status = 'ACTIVE' LIMIT 1")
      .bind(target.id, categoryId, tenantId).first();
    if (!eligible) throw new Error('目标频道已收录或已停用，请刷新后重新分配');
    try {
      await sendRememberedChannelPost(env, tenantId, bot.token_ciphertext, target.chatId, clipped.text, photo, markup, silent, 'POST');
    } catch (error) {
      throw new Error(error instanceof Error ? error.message : '发送失败');
    }
    const publishedAt = now();
    await env.DB.prepare("UPDATE ai_articles SET publish_status = 'SENT', published_at = ?, publish_error = NULL WHERE id = ? AND tenant_id = ? AND publish_status = 'SENDING'")
      .bind(publishedAt, article.id, tenantId).run();
    return { ok: true, sent: [{ name: target.name, chatId: target.chatId }], failed: [], truncated: clipped.truncated, publishedAt };
  } catch (error) {
    const message = error instanceof Error ? error.message : '发送失败';
    await env.DB.prepare("UPDATE ai_articles SET publish_status = 'FAILED', publish_error = ? WHERE id = ? AND tenant_id = ? AND publish_status = 'SENDING'")
      .bind(message.slice(0, 500), article.id, tenantId).run();
    return {
      ok: false,
      error: target ? `${target.name} 发送失败：${message}` : message,
      sent: [],
      failed: target ? [{ name: target.name, chatId: target.chatId, message }] : [],
      truncated: clipped.truncated,
      publishedAt: null,
    };
  }
}

async function drainDuePublishes(env: Env) {
  const categories = await env.DB.prepare("SELECT id, tenant_id, parent_id, publish_interval_hours, post_last_cycle_at FROM categories WHERE parent_id IS NOT NULL AND status = 'RUNNING' AND publish_interval_hours > 0").all<{ id: string; tenant_id: string; parent_id: string; publish_interval_hours: number; post_last_cycle_at: string | null }>();
  for (const category of categories.results ?? []) {
    const intervalHours = Number(category.publish_interval_hours ?? 0);
    if (intervalHours <= 0) continue;
    const intervalMs = intervalHours * 60 * 60 * 1000;
    if (category.post_last_cycle_at && Date.now() - Date.parse(category.post_last_cycle_at) < intervalMs) continue;

    const [channels, bot] = await Promise.all([
      env.DB.prepare("SELECT id, name, chat_id FROM channels WHERE category_id = ? AND tenant_id = ? AND is_collected = 0 AND status = 'ACTIVE' ORDER BY created_at ASC, id ASC")
        .bind(category.id, category.tenant_id).all<{ id: string; name: string; chat_id: string }>(),
      env.DB.prepare("SELECT id FROM bots WHERE category_id = ? AND tenant_id = ? AND status = 'ACTIVE' AND token_ciphertext IS NOT NULL AND token_ciphertext <> '' LIMIT 1")
        .bind(category.parent_id, category.tenant_id).first<{ id: string }>(),
    ]);
    const targets = channels.results ?? [];
    if (!targets.length || !bot) continue;

    const [assignedPosts, unassignedPosts] = await Promise.all([
      env.DB.prepare(`WITH ranked AS (
        SELECT article.id, article.title, article.assigned_channel_id,
          ROW_NUMBER() OVER (
            PARTITION BY article.assigned_channel_id
            ORDER BY CASE article.publish_status WHEN 'FAILED' THEN 0 ELSE 1 END, article.created_at ASC, article.id ASC
          ) AS channel_rank
        FROM ai_articles article
        INNER JOIN channels channel ON channel.id = article.assigned_channel_id
          AND channel.category_id = article.category_id
          AND channel.tenant_id = article.tenant_id
          AND channel.status = 'ACTIVE'
          AND channel.is_collected = 0
        WHERE article.category_id = ? AND article.tenant_id = ?
          AND article.status = 'COMPLETED' AND article.published_at IS NULL
          AND article.publish_status IN ('UNSENT', 'FAILED') AND ${completePostExists}
      ) SELECT id, title, assigned_channel_id FROM ranked WHERE channel_rank = 1`)
        .bind(category.id, category.tenant_id).all<{ id: string; title: string; assigned_channel_id: string }>(),
      env.DB.prepare(`SELECT article.id, article.title FROM ai_articles article
        WHERE article.category_id = ? AND article.tenant_id = ?
          AND article.status = 'COMPLETED' AND article.published_at IS NULL
          AND article.publish_status IN ('UNSENT', 'FAILED') AND ${completePostExists}
          AND NOT EXISTS (
            SELECT 1 FROM channels channel
            WHERE channel.id = article.assigned_channel_id
              AND channel.category_id = article.category_id
              AND channel.tenant_id = article.tenant_id
              AND channel.status = 'ACTIVE'
              AND channel.is_collected = 0
          )
        ORDER BY CASE article.publish_status WHEN 'FAILED' THEN 0 ELSE 1 END, article.created_at ASC, article.id ASC
        LIMIT ?`)
        .bind(category.id, category.tenant_id, targets.length).all<{ id: string; title: string }>(),
    ]);
    const assignedByChannel = new Map((assignedPosts.results ?? []).map((post) => [post.assigned_channel_id, post]));
    const available = [...(unassignedPosts.results ?? [])];
    const batch = targets.flatMap((channel) => {
      const post = assignedByChannel.get(channel.id) ?? available.shift();
      return post ? [{ post, channel }] : [];
    });
    if (!batch.length) continue;

    const cycleStartedAt = now();
    const dueBefore = new Date(Date.now() - intervalMs).toISOString();
    const claimed = await env.DB.prepare("UPDATE categories SET post_last_cycle_at = ?, updated_at = ? WHERE id = ? AND tenant_id = ? AND status = 'RUNNING' AND publish_interval_hours > 0 AND (post_last_cycle_at IS NULL OR post_last_cycle_at <= ?)")
      .bind(cycleStartedAt, cycleStartedAt, category.id, category.tenant_id, dueBefore).run();
    if (!Number(claimed.meta.changes ?? 0)) continue;

    const assignments = await env.DB.batch(batch.map(({ post, channel }) => env.DB.prepare("UPDATE ai_articles SET assigned_channel_id = ?, assigned_channel_name = ?, assigned_channel_chat_id = ? WHERE id = ? AND category_id = ? AND tenant_id = ? AND published_at IS NULL AND publish_status IN ('UNSENT', 'FAILED')")
      .bind(channel.id, channel.name, channel.chat_id, post.id, category.id, category.tenant_id)));
    for (let index = 0; index < batch.length; index += 1) {
      if (!Number(assignments[index]?.meta.changes ?? 0)) continue;
      const { post, channel } = batch[index]!;
      const result = await publishCompletedArticle(env, category.tenant_id, category.id, post.id);
      await writeGenerationLog(env.DB, category.tenant_id, category.id, 'ARTICLE', result.ok ? 'SUCCESS' : 'FAILED', post.title, result.ok ? `自动发布成功：${channel.name}` : `自动发布失败：${result.error ?? '未知错误'}`).catch(() => undefined);
    }
    console.log(JSON.stringify({ event: 'category_publish_cycle', tenantId: category.tenant_id, categoryId: category.id, channelCount: targets.length, scheduledCount: batch.length, cycleStartedAt }));
  }
}

async function canManageTenant(db: Database, tenantId: string, userId: string, isSuperAdmin: boolean) {
  if (isSuperAdmin) return true;
  const member = await db.prepare("SELECT role FROM tenant_members WHERE tenant_id = ? AND user_id = ? AND status = 'ACTIVE' LIMIT 1").bind(tenantId, userId).first<{ role: TenantRole }>();
  return Boolean(member && ['OWNER', 'ADMIN'].includes(member.role));
}

type MediaSettingsRow = {
  enabled: number | string;
  endpoint: string;
  region: string;
  bucket: string;
  access_key_id: string;
  access_key_hint: string;
  secret_access_key: string;
  secret_hint: string;
  public_base_url: string;
  force_path_style: number | string;
  updated_at: string;
};

const mediaSettingsSchema = z.object({
  enabled: z.boolean(),
  endpoint: z.string().trim().min(1).max(500),
  region: z.string().trim().min(1).max(40).regex(/^[A-Za-z0-9-]+$/, '区域格式不正确').default('auto'),
  bucket: z.string().trim().regex(/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/, '存储桶名称需为 3 到 63 位小写字母、数字或连字符'),
  accessKeyId: z.string().trim().max(200).default(''),
  secretAccessKey: z.string().trim().max(200).default(''),
  publicBaseUrl: z.string().trim().max(500).default(''),
  forcePathStyle: z.boolean().default(false),
});

const mediaSettingsSelect = `SELECT enabled, endpoint, region, bucket, access_key_id, access_key_hint, secret_access_key, secret_hint, public_base_url, force_path_style, updated_at FROM app_media_settings WHERE id = 'default' LIMIT 1`;

function mediaIssue(error: z.ZodError) {
  const message = error.issues[0]?.message ?? '';
  if (!message || /invalid|expected|required/i.test(message)) return '图库配置格式不正确';
  return message;
}

function normalizeMediaEndpoint(value: string) {
  const trimmed = value.trim().replace(/\/+$/, '');
  if (/^[a-f0-9]{32}$/i.test(trimmed)) return `https://${trimmed.toLowerCase()}.r2.cloudflarestorage.com`;
  return trimmed;
}

function isCloudflareR2Endpoint(url: URL) {
  return url.protocol === 'https:' && /^[a-f0-9]{32}\.r2\.cloudflarestorage\.com$/i.test(url.hostname) && url.pathname === '/' && !url.search && !url.hash && !url.username && !url.password;
}

async function checkedMediaEndpoint(value: string): Promise<{ endpoint: string } | { error: string }> {
  let url: URL;
  try {
    url = new URL(normalizeMediaEndpoint(value));
  } catch {
    return { error: 'R2 接口地址不正确' };
  }
  if (url.username || url.password) return { error: 'R2 接口地址不能包含账号信息' };
  if (url.protocol !== 'https:') return { error: 'R2 接口地址必须使用 https' };
  if (url.pathname !== '/' || url.search || url.hash) return { error: 'R2 接口地址不能包含路径' };
  if (isCloudflareR2Endpoint(url)) return { endpoint: url.origin };
  const error = await publicUrlError(url.origin, true);
  if (error) return { error };
  return { endpoint: url.origin };
}

function usableCredential(value: string) {
  return value.length >= 16 && value.length <= 200 && /^[A-Za-z0-9+/=_-]+$/.test(value);
}

function presentMediaSettings(row: MediaSettingsRow | null) {
  if (!row) {
    return {
      configured: false,
      enabled: false,
      endpoint: '',
      region: 'auto',
      bucket: '',
      accessKeyHint: '',
      secretHint: '',
      publicBaseUrl: '',
      forcePathStyle: false,
      updatedAt: null as string | null,
    };
  }
  return {
    configured: true,
    enabled: Number(row.enabled) === 1,
    endpoint: row.endpoint,
    region: row.region || 'auto',
    bucket: row.bucket,
    accessKeyHint: row.access_key_hint,
    secretHint: row.secret_hint,
    publicBaseUrl: row.public_base_url,
    forcePathStyle: Number(row.force_path_style) === 1,
    updatedAt: row.updated_at,
  };
}

async function resolveMediaSettings(db: Database, input: z.infer<typeof mediaSettingsSchema>) {
  const current = await db.prepare(mediaSettingsSelect).first<MediaSettingsRow>();
  const endpoint = await checkedMediaEndpoint(input.endpoint);
  if ('error' in endpoint) return { error: endpoint.error };
  const publicBaseUrl = input.publicBaseUrl.replace(/\/+$/, '');
  if (publicBaseUrl) {
    const error = await publicUrlError(publicBaseUrl, true);
    if (error) return { error };
  }
  const accessKeyId = input.accessKeyId || current?.access_key_id || '';
  const secretAccessKey = input.secretAccessKey || current?.secret_access_key || '';
  if (!usableCredential(accessKeyId) || !usableCredential(secretAccessKey)) return { error: '请填写 Access Key 和 Secret' };
  return {
    value: {
      enabled: input.enabled,
      endpoint: endpoint.endpoint,
      region: input.region,
      bucket: input.bucket,
      accessKeyId,
      accessKeyHint: input.accessKeyId ? maskApiKey(accessKeyId) : (current?.access_key_hint || maskApiKey(accessKeyId)),
      secretAccessKey,
      secretHint: input.secretAccessKey ? maskApiKey(secretAccessKey) : (current?.secret_hint || maskApiKey(secretAccessKey)),
      publicBaseUrl,
      forcePathStyle: input.forcePathStyle,
    },
  };
}

function mediaProbeInput(value: { endpoint: string; region: string; bucket: string; accessKeyId: string; secretAccessKey: string; forcePathStyle: boolean }): MediaStoreProbe {
  return {
    endpoint: value.endpoint,
    region: value.region,
    bucket: value.bucket,
    accessKeyId: value.accessKeyId,
    secretAccessKey: value.secretAccessKey,
    forcePathStyle: value.forcePathStyle,
  };
}

function registerApi(prefix: string) {
  app.get(`${prefix}/auth/status`, async (c) => {
    const account = await c.env.DB.prepare("SELECT id FROM user_accounts WHERE status = 'ACTIVE' LIMIT 1").first();
    return c.json({ data: { needsSetup: !account } });
  });

  app.post(`${prefix}/auth/setup`, async (c) => {
    const existing = await c.env.DB.prepare('SELECT id FROM user_accounts LIMIT 1').first();
    if (existing) return c.json({ error: 'setup_completed', message: '系统已经完成初始化' }, 409);
    const parsed = credentialsSchema.extend({ displayName: z.string().trim().min(1).max(80) }).safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: 'invalid_request', message: '账号、名称或密码格式不正确' }, 400);
    const id = newId('user'); const timestamp = now(); const password = await createPasswordRecord(parsed.data.password);
    try {
      await c.env.DB.batch([
        c.env.DB.prepare(`INSERT INTO user_accounts (id, username, display_name, password_hash, password_salt, password_iterations, status, created_at, updated_at, workspace_id) VALUES (?, ?, ?, ?, ?, ?, 'ACTIVE', ?, ?, 'default')`).bind(id, parsed.data.username, parsed.data.displayName, password.passwordHash, password.passwordSalt, password.passwordIterations, timestamp, timestamp),
        c.env.DB.prepare(`INSERT INTO platform_admins (user_id, status, created_at) VALUES (?, 'ACTIVE', ?)`).bind(id, timestamp),
      ]);
    } catch { return c.json({ error: 'setup_failed', message: '系统初始化失败，请重试' }, 409); }
    return c.json({ data: { ready: true } }, 201);
  });

  app.post(`${prefix}/auth/login`, async (c) => {
    const parsed = credentialsSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: 'invalid_credentials', message: '账号或密码错误' }, 401);
    const source = clientSource(c.req.header('x-forwarded-for'), c.req.header('x-real-ip'));
    const subjects = [`user:${parsed.data.username}`, ...(source === 'local' ? [] : [`ip:${source}`])];
    const nowMs = Date.now();
    if (await loginGuardsLocked(c.env, subjects, nowMs)) {
      await writeLoginLog(c.env, parsed.data.username, source, 'LOCKED');
      return c.json({ error: 'login_locked', message: '尝试次数过多，请 15 分钟后再试' }, 429);
    }
    const account = await c.env.DB.prepare(`SELECT id, username, display_name, password_hash, password_salt, password_iterations FROM user_accounts WHERE username = ? AND status = 'ACTIVE' LIMIT 1`).bind(parsed.data.username).first<{ id: string; username: string; display_name: string; password_hash: string; password_salt: string; password_iterations: number }>();
    if (!account || !(await verifyPassword(parsed.data.password, account.password_hash, account.password_salt, account.password_iterations))) {
      const locked = await recordLoginFailures(c.env, subjects, nowMs);
      await writeLoginLog(c.env, parsed.data.username, source, locked ? 'LOCKED' : 'FAILED');
      return locked
        ? c.json({ error: 'login_locked', message: '尝试次数过多，请 15 分钟后再试' }, 429)
        : c.json({ error: 'invalid_credentials', message: '账号或密码错误' }, 401);
    }
    const token = randomToken(); const tokenHash = await sha256(token); const timestamp = now(); const expiresAt = new Date(Date.now() + sessionMaxAge * 1000).toISOString();
    const guardDeletes = subjects.map((subject) => c.env.DB.prepare('DELETE FROM auth_login_guards WHERE subject = ?').bind(subject));
    await c.env.DB.batch([
      c.env.DB.prepare('DELETE FROM auth_sessions WHERE user_id = ?').bind(account.id),
      c.env.DB.prepare('INSERT INTO auth_sessions (token_hash, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)').bind(tokenHash, account.id, expiresAt, timestamp),
      ...guardDeletes,
      c.env.DB.prepare('INSERT INTO auth_login_logs (id, username, source, result, created_at) VALUES (?, ?, ?, ?, ?)').bind(newId('login'), parsed.data.username, source, 'SUCCESS', timestamp),
      c.env.DB.prepare('DELETE FROM auth_login_logs WHERE created_at < ?').bind(new Date(nowMs - 30 * 24 * 60 * 60 * 1000).toISOString()),
    ]);
    setCookie(c, sessionCookie, token, { httpOnly: true, secure: c.env.ENVIRONMENT === 'production', sameSite: 'Lax', path: '/', maxAge: sessionMaxAge });
    return c.json({ data: { loggedIn: true } });
  });

  app.post(`${prefix}/auth/logout`, async (c) => {
    const token = getCookie(c, sessionCookie);
    if (token) await c.env.DB.prepare('DELETE FROM auth_sessions WHERE token_hash = ?').bind(await sha256(token)).run();
    deleteCookie(c, sessionCookie, { path: '/', secure: c.env.ENVIRONMENT === 'production' });
    return c.json({ data: { loggedOut: true } });
  });

  app.get(`${prefix}/auth/me`, (c) => {
    const userId = c.get('userId');
    if (!userId) return c.json({ error: 'unauthorized', message: '请先使用账号密码登录' }, 401);
    return c.json({
      data: {
        id: userId,
        username: c.get('username'),
        displayName: c.get('displayName'),
        source: 'password',
        isSuperAdmin: c.get('isSuperAdmin'),
        workspaceId: c.get('workspaceId'),
      },
    });
  });

  app.get(`${prefix}/ai-settings`, async (c) => {
    const tenantId = c.get('tenantId');
    const [settings, keys, counts] = await Promise.all([
      c.env.DB.prepare('SELECT thumbnail_width, thumbnail_height, updated_at FROM tenant_ai_settings WHERE tenant_id = ? LIMIT 1')
        .bind(tenantId).first<Record<string, unknown>>(),
      c.env.DB.prepare("SELECT id, kind, text_protocol, text_model, text_api_url, text_key_hint, image_protocol, image_model, image_api_url, image_key_hint, max_concurrency, running_count, status, created_at, updated_at FROM ai_api_keys WHERE tenant_id = ? AND status <> 'DELETED' ORDER BY created_at ASC")
        .bind(tenantId).all<Record<string, unknown>>(),
      c.env.DB.prepare(`SELECT
        (SELECT COUNT(*) FROM ai_titles WHERE tenant_id = ? AND status = 'QUEUED') +
        (SELECT COUNT(*) FROM ai_articles WHERE tenant_id = ? AND status = 'QUEUED') +
        (SELECT COUNT(*) FROM ai_thumbnails WHERE tenant_id = ? AND status = 'QUEUED') AS queued_count,
        (SELECT COUNT(*) FROM ai_titles WHERE tenant_id = ? AND status = 'RUNNING') +
        (SELECT COUNT(*) FROM ai_articles WHERE tenant_id = ? AND status = 'RUNNING') +
        (SELECT COUNT(*) FROM ai_thumbnails WHERE tenant_id = ? AND status = 'RUNNING') AS running_count`)
        .bind(tenantId, tenantId, tenantId, tenantId, tenantId, tenantId).first<{ queued_count: number; running_count: number }>(),
    ]);
    const mappedKeys = (keys.results ?? []).map(mapStoredAiKey);
    const activeKeys = mappedKeys.filter((key) => key.status === 'ACTIVE');
    const activeTextKeys = activeKeys.filter((key) => key.kind === 'TEXT');
    const activeImageKeys = activeKeys.filter((key) => key.kind === 'IMAGE');
    return c.json({ data: {
      thumbnailWidth: settings ? Number(settings.thumbnail_width) : 1200,
      thumbnailHeight: settings ? Number(settings.thumbnail_height) : 675,
      hasApiKey: activeKeys.length > 0,
      hasTextKey: activeTextKeys.length > 0,
      hasImageKey: activeImageKeys.length > 0,
      updatedAt: settings?.updated_at ? String(settings.updated_at) : undefined,
      keys: mappedKeys,
      summary: {
        totalKeys: mappedKeys.length,
        activeKeys: activeKeys.length,
        totalConcurrency: activeKeys.reduce((total, key) => total + key.maxConcurrency, 0),
        runningCount: Number(counts?.running_count ?? 0),
        queuedCount: Number(counts?.queued_count ?? 0),
      },
    } });
  });

  app.put(`${prefix}/ai-settings`, async (c) => {
    if (!['SUPER_ADMIN', 'OWNER', 'ADMIN'].includes(c.get('tenantRole') ?? '')) return c.json({ error: 'forbidden', message: '无权修改当前租户的 AI 配置' }, 403);
    const parsed = z.object({ thumbnailWidth: z.number().int().min(256).max(4096), thumbnailHeight: z.number().int().min(256).max(4096) }).safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: 'invalid_request', message: 'AI 配置格式不正确' }, 400);
    const timestamp = now();
    await c.env.DB.prepare(`INSERT INTO tenant_ai_settings (tenant_id, provider, base_url, text_model, image_model, thumbnail_width, thumbnail_height, created_at, updated_at)
      VALUES (?, 'ALIYUN', ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(tenant_id) DO UPDATE SET thumbnail_width = excluded.thumbnail_width, thumbnail_height = excluded.thumbnail_height, updated_at = excluded.updated_at`)
      .bind(c.get('tenantId'), '', '', '', parsed.data.thumbnailWidth, parsed.data.thumbnailHeight, timestamp, timestamp).run();
    return c.json({ data: { saved: true } });
  });

  const aiKeyCreateSchema = z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('TEXT'), protocol: z.enum(['OPENAI_CHAT', 'ANTHROPIC_MESSAGES', 'GOOGLE_GEMINI']), model: z.string().trim().min(1).max(150), apiUrl: z.string().url().startsWith('https://').max(500), apiKey: z.string().trim().min(10).max(500), maxConcurrency: z.number().int().min(1).max(100), status: z.enum(['ACTIVE', 'INACTIVE']).optional().default('ACTIVE') }),
    z.object({ kind: z.literal('IMAGE'), protocol: z.enum(['OPENAI_IMAGES', 'GOOGLE_GEMINI', 'ALIYUN_DASHSCOPE']), model: z.string().trim().min(1).max(150), apiUrl: z.string().url().startsWith('https://').max(500), apiKey: z.string().trim().min(10).max(500), maxConcurrency: z.number().int().min(1).max(100), status: z.enum(['ACTIVE', 'INACTIVE']).optional().default('ACTIVE') }),
  ]);

  app.post(`${prefix}/ai-keys`, async (c) => {
    if (!['SUPER_ADMIN', 'OWNER', 'ADMIN'].includes(c.get('tenantRole') ?? '')) return c.json({ error: 'forbidden', message: '无权管理当前租户的 API Key' }, 403);
    const parsed = aiKeyCreateSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: 'invalid_request', message: '接口协议、完整地址、API Key 或并发数格式不正确' }, 400);
    const urlError = await publicUrlError(parsed.data.apiUrl, true);
    if (urlError) return c.json({ error: 'invalid_request', message: urlError }, 400);
    const tenantId = c.get('tenantId');
    const count = await c.env.DB.prepare("SELECT COUNT(*) AS total FROM ai_api_keys WHERE tenant_id = ? AND status <> 'DELETED'").bind(tenantId).first<{ total: number }>();
    if (Number(count?.total ?? 0) >= 100) return c.json({ error: 'key_limit', message: '每个租户最多添加 100 个 API Key' }, 409);
    const { kind, protocol, model, apiUrl, apiKey, maxConcurrency, status } = parsed.data;
    const duplicate = await c.env.DB.prepare("SELECT id FROM ai_api_keys WHERE tenant_id = ? AND status <> 'DELETED' AND kind = ? AND ((kind = 'TEXT' AND text_api_key = ?) OR (kind = 'IMAGE' AND image_api_key = ?)) LIMIT 1")
      .bind(tenantId, kind, apiKey, apiKey).first();
    if (duplicate) return c.json({ error: 'duplicate_key', message: '该 API Key 已存在' }, 409);
    const id = newId('aikey'); const timestamp = now(); const keyHint = maskApiKey(apiKey);
    if (kind === 'TEXT') {
      await c.env.DB.prepare("INSERT INTO ai_api_keys (id, tenant_id, base_url, text_base_url, image_base_url, api_key, key_hint, text_protocol, text_model, text_api_url, text_api_key, text_key_hint, image_protocol, image_model, image_api_url, image_api_key, image_key_hint, max_concurrency, running_count, status, created_at, updated_at, kind) VALUES (?, ?, ?, ?, '', ?, ?, ?, ?, ?, ?, ?, 'ALIYUN_DASHSCOPE', '', '', '', '', ?, 0, ?, ?, ?, 'TEXT')")
        .bind(id, tenantId, apiUrl, apiUrl, apiKey, keyHint, protocol, model, apiUrl, apiKey, keyHint, maxConcurrency, status, timestamp, timestamp).run();
    } else {
      await c.env.DB.prepare("INSERT INTO ai_api_keys (id, tenant_id, base_url, text_base_url, image_base_url, api_key, key_hint, text_protocol, text_model, text_api_url, text_api_key, text_key_hint, image_protocol, image_model, image_api_url, image_api_key, image_key_hint, max_concurrency, running_count, status, created_at, updated_at, kind) VALUES (?, ?, '', ?, ?, ?, ?, 'OPENAI_CHAT', '', '', '', '', ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, 'IMAGE')")
        .bind(id, tenantId, apiUrl, apiUrl, apiKey, keyHint, protocol, model, apiUrl, apiKey, keyHint, maxConcurrency, status, timestamp, timestamp).run();
    }
    return c.json({ data: { id, kind, protocol, model, apiUrl, keyHint, maxConcurrency, runningCount: 0, availableConcurrency: maxConcurrency, status, createdAt: timestamp, updatedAt: timestamp } }, 201);
  });

  app.patch(`${prefix}/ai-keys/:keyId`, async (c) => {
    if (!['SUPER_ADMIN', 'OWNER', 'ADMIN'].includes(c.get('tenantRole') ?? '')) return c.json({ error: 'forbidden', message: '无权管理当前租户的 API Key' }, 403);
    const parsed = z.object({ protocol: z.string().trim().min(1).max(40).optional(), model: z.string().trim().min(1).max(150).optional(), apiUrl: z.string().url().startsWith('https://').max(500).optional(), apiKey: z.string().trim().min(10).max(500).optional(), maxConcurrency: z.number().int().min(1).max(100).optional(), status: z.enum(['ACTIVE', 'INACTIVE']).optional() }).refine((input) => Object.keys(input).length > 0).safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: 'invalid_request', message: 'API Key 更新内容不正确' }, 400);
    if (parsed.data.apiUrl) {
      const urlError = await publicUrlError(parsed.data.apiUrl, true);
      if (urlError) return c.json({ error: 'invalid_request', message: urlError }, 400);
    }
    const tenantId = c.get('tenantId'); const keyId = c.req.param('keyId');
    const current = await c.env.DB.prepare("SELECT id, kind, text_protocol, text_model, text_api_url, text_api_key, text_key_hint, image_protocol, image_model, image_api_url, image_api_key, image_key_hint, max_concurrency, running_count, status, created_at, updated_at FROM ai_api_keys WHERE id = ? AND tenant_id = ? AND status <> 'DELETED' LIMIT 1")
      .bind(keyId, tenantId).first<Record<string, unknown>>();
    if (!current) return c.json({ error: 'not_found', message: 'API Key 不存在' }, 404);
    const kind: AiKeyKind = String(current.kind) === 'IMAGE' ? 'IMAGE' : 'TEXT';
    const allowedProtocols = kind === 'IMAGE' ? ['OPENAI_IMAGES', 'GOOGLE_GEMINI', 'ALIYUN_DASHSCOPE'] : ['OPENAI_CHAT', 'ANTHROPIC_MESSAGES', 'GOOGLE_GEMINI'];
    if (parsed.data.protocol && !allowedProtocols.includes(parsed.data.protocol)) return c.json({ error: 'invalid_request', message: '接口协议与当前接口类型不匹配' }, 400);
    if ((parsed.data.apiKey || parsed.data.apiUrl || parsed.data.model || parsed.data.protocol) && Number(current.running_count) > 0) return c.json({ error: 'key_in_use', message: '该配置仍有运行中的任务，暂时不能更换协议、模型、密钥或接口地址' }, 409);
    if (parsed.data.maxConcurrency !== undefined && parsed.data.maxConcurrency < Number(current.running_count)) {
      return c.json({ error: 'concurrency_in_use', message: `并发上限不能低于当前运行数 ${Number(current.running_count)}` }, 409);
    }
    if (parsed.data.apiKey) {
      const duplicate = await c.env.DB.prepare("SELECT id FROM ai_api_keys WHERE tenant_id = ? AND id <> ? AND status <> 'DELETED' AND kind = ? AND ((kind = 'TEXT' AND text_api_key = ?) OR (kind = 'IMAGE' AND image_api_key = ?)) LIMIT 1")
        .bind(tenantId, keyId, kind, parsed.data.apiKey, parsed.data.apiKey).first();
      if (duplicate) return c.json({ error: 'duplicate_key', message: '该 API Key 已存在' }, 409);
    }
    const timestamp = now();
    const maxConcurrency = parsed.data.maxConcurrency ?? Number(current.max_concurrency);
    const status = parsed.data.status ?? String(current.status);
    const next = { ...current, max_concurrency: maxConcurrency, status, updated_at: timestamp };
    if (kind === 'TEXT') {
      const protocol = parsed.data.protocol ?? String(current.text_protocol);
      const model = parsed.data.model ?? String(current.text_model);
      const apiUrl = parsed.data.apiUrl ?? String(current.text_api_url);
      const apiKey = parsed.data.apiKey ?? String(current.text_api_key);
      const keyHint = parsed.data.apiKey ? maskApiKey(parsed.data.apiKey) : String(current.text_key_hint);
      await c.env.DB.prepare('UPDATE ai_api_keys SET base_url = ?, text_base_url = ?, api_key = ?, key_hint = ?, text_protocol = ?, text_model = ?, text_api_url = ?, text_api_key = ?, text_key_hint = ?, max_concurrency = ?, status = ?, updated_at = ? WHERE id = ? AND tenant_id = ?')
        .bind(apiUrl, apiUrl, apiKey, keyHint, protocol, model, apiUrl, apiKey, keyHint, maxConcurrency, status, timestamp, keyId, tenantId).run();
      Object.assign(next, { text_protocol: protocol, text_model: model, text_api_url: apiUrl, text_api_key: apiKey, text_key_hint: keyHint });
    } else {
      const protocol = parsed.data.protocol ?? String(current.image_protocol);
      const model = parsed.data.model ?? String(current.image_model);
      const apiUrl = parsed.data.apiUrl ?? String(current.image_api_url);
      const apiKey = parsed.data.apiKey ?? String(current.image_api_key);
      const keyHint = parsed.data.apiKey ? maskApiKey(parsed.data.apiKey) : String(current.image_key_hint);
      await c.env.DB.prepare('UPDATE ai_api_keys SET base_url = ?, image_base_url = ?, api_key = ?, key_hint = ?, image_protocol = ?, image_model = ?, image_api_url = ?, image_api_key = ?, image_key_hint = ?, max_concurrency = ?, status = ?, updated_at = ? WHERE id = ? AND tenant_id = ?')
        .bind(apiUrl, apiUrl, apiKey, keyHint, protocol, model, apiUrl, apiKey, keyHint, maxConcurrency, status, timestamp, keyId, tenantId).run();
      Object.assign(next, { image_protocol: protocol, image_model: model, image_api_url: apiUrl, image_api_key: apiKey, image_key_hint: keyHint });
    }
    return c.json({ data: mapStoredAiKey(next) });
  });

  app.delete(`${prefix}/ai-keys/:keyId`, async (c) => {
    if (!['SUPER_ADMIN', 'OWNER', 'ADMIN'].includes(c.get('tenantRole') ?? '')) return c.json({ error: 'forbidden', message: '无权管理当前租户的 API Key' }, 403);
    const tenantId = c.get('tenantId'); const keyId = c.req.param('keyId');
    const key = await c.env.DB.prepare("SELECT running_count FROM ai_api_keys WHERE id = ? AND tenant_id = ? AND status <> 'DELETED' LIMIT 1").bind(keyId, tenantId).first<{ running_count: number }>();
    if (!key) return c.json({ error: 'not_found', message: 'API Key 不存在' }, 404);
    const activeTasks = await c.env.DB.prepare(`SELECT
      (SELECT COUNT(*) FROM ai_titles WHERE tenant_id = ? AND ai_key_id = ? AND status = 'RUNNING') +
      (SELECT COUNT(*) FROM ai_articles WHERE tenant_id = ? AND ai_key_id = ? AND status = 'RUNNING') +
      (SELECT COUNT(*) FROM ai_thumbnails WHERE tenant_id = ? AND ai_key_id = ? AND status = 'RUNNING') AS total`)
      .bind(tenantId, keyId, tenantId, keyId, tenantId, keyId).first<{ total: number }>();
    if (Number(key.running_count) > 0 || Number(activeTasks?.total ?? 0) > 0) return c.json({ error: 'key_in_use', message: '该 API Key 仍有运行中的任务，暂时不能删除' }, 409);
    await c.env.DB.prepare("UPDATE ai_api_keys SET base_url = '', text_base_url = '', image_base_url = '', api_key = '', text_api_url = '', text_api_key = '', text_key_hint = '', text_model = '', image_api_url = '', image_api_key = '', image_key_hint = '', image_model = '', running_count = 0, status = 'DELETED', updated_at = ? WHERE id = ? AND tenant_id = ?")
      .bind(now(), keyId, tenantId).run();
    return c.json({ data: { id: keyId, deleted: true } });
  });

  const uiThemeSchema = z.object({
    sidebarBg: z.string().regex(/^#[0-9a-fA-F]{6}$/),
    sidebarText: z.string().regex(/^#[0-9a-fA-F]{6}$/),
    sidebarAccent: z.string().regex(/^#[0-9a-fA-F]{6}$/),
  });
  const defaultUiTheme = { sidebarBg: '#ffffff', sidebarText: '#596579', sidebarAccent: '#246bfe' };

  app.get(`${prefix}/ui-settings`, async (c) => {
    const settings = await c.env.DB.prepare("SELECT sidebar_bg, sidebar_text, sidebar_accent FROM app_ui_settings WHERE id = 'default' LIMIT 1").first<{ sidebar_bg: string; sidebar_text: string; sidebar_accent: string }>();
    return c.json({ data: settings ? { sidebarBg: settings.sidebar_bg, sidebarText: settings.sidebar_text, sidebarAccent: settings.sidebar_accent } : defaultUiTheme });
  });

  app.put(`${prefix}/ui-settings`, async (c) => {
    if (!c.get('isSuperAdmin')) return c.json({ error: 'forbidden', message: '只有总控账号可以修改系统外观' }, 403);
    const parsed = uiThemeSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: 'invalid_request', message: '侧栏颜色格式不正确' }, 400);
    const { sidebarBg, sidebarText, sidebarAccent } = parsed.data;
    await c.env.DB.prepare(`INSERT INTO app_ui_settings (id, sidebar_bg, sidebar_text, sidebar_accent, updated_at)
      VALUES ('default', ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET sidebar_bg = excluded.sidebar_bg, sidebar_text = excluded.sidebar_text, sidebar_accent = excluded.sidebar_accent, updated_at = excluded.updated_at`)
      .bind(sidebarBg.toLowerCase(), sidebarText.toLowerCase(), sidebarAccent.toLowerCase(), now()).run();
    return c.json({ data: { sidebarBg: sidebarBg.toLowerCase(), sidebarText: sidebarText.toLowerCase(), sidebarAccent: sidebarAccent.toLowerCase() } });
  });

  app.get(`${prefix}/media-settings`, async (c) => {
    const row = await c.env.DB.prepare(mediaSettingsSelect).first<MediaSettingsRow>();
    return c.json({ data: presentMediaSettings(row) });
  });

  app.put(`${prefix}/media-settings`, async (c) => {
    if (!c.get('isSuperAdmin')) return c.json({ error: 'forbidden', message: '只有总控账号可以修改图库配置' }, 403);
    const parsed = mediaSettingsSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: 'invalid_request', message: mediaIssue(parsed.error) }, 400);
    const resolved = await resolveMediaSettings(c.env.DB, parsed.data);
    if ('error' in resolved) return c.json({ error: 'invalid_request', message: resolved.error }, 400);
    if (resolved.value.enabled && c.env.probeMediaStore) {
      try {
        await c.env.probeMediaStore(mediaProbeInput(resolved.value));
      } catch (error) {
        return c.json({ error: 'media_unreachable', message: error instanceof Error ? error.message : '无法连接图库' }, 400);
      }
    }
    const timestamp = now();
    const saved = resolved.value;
    await c.env.DB.prepare(`INSERT INTO app_media_settings (
        id, enabled, endpoint, region, bucket, access_key_id, access_key_hint, secret_access_key, secret_hint, public_base_url, force_path_style, updated_at
      ) VALUES ('default', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        enabled = excluded.enabled,
        endpoint = excluded.endpoint,
        region = excluded.region,
        bucket = excluded.bucket,
        access_key_id = excluded.access_key_id,
        access_key_hint = excluded.access_key_hint,
        secret_access_key = excluded.secret_access_key,
        secret_hint = excluded.secret_hint,
        public_base_url = excluded.public_base_url,
        force_path_style = excluded.force_path_style,
        updated_at = excluded.updated_at`)
      .bind(saved.enabled ? 1 : 0, saved.endpoint, saved.region, saved.bucket, saved.accessKeyId, saved.accessKeyHint, saved.secretAccessKey, saved.secretHint, saved.publicBaseUrl, saved.forcePathStyle ? 1 : 0, timestamp)
      .run();
    const row = await c.env.DB.prepare(mediaSettingsSelect).first<MediaSettingsRow>();
    return c.json({ data: presentMediaSettings(row) });
  });

  app.post(`${prefix}/media-settings/test`, async (c) => {
    if (!c.get('isSuperAdmin')) return c.json({ error: 'forbidden', message: '只有总控账号可以测试图库配置' }, 403);
    if (!c.env.probeMediaStore) return c.json({ error: 'media_probe_unavailable', message: '当前服务不能测试图库连接' }, 400);
    const parsed = mediaSettingsSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: 'invalid_request', message: mediaIssue(parsed.error) }, 400);
    const resolved = await resolveMediaSettings(c.env.DB, parsed.data);
    if ('error' in resolved) return c.json({ error: 'invalid_request', message: resolved.error }, 400);
    try {
      await c.env.probeMediaStore(mediaProbeInput(resolved.value));
    } catch (error) {
      return c.json({ error: 'media_unreachable', message: error instanceof Error ? error.message : '无法连接图库' }, 400);
    }
    return c.json({ data: { ok: true } });
  });

  app.get(`${prefix}/users`, async (c) => {
    const isSuperAdmin = c.get('isSuperAdmin');
    const result = isSuperAdmin
      ? await c.env.DB.prepare(`SELECT ua.id, ua.username, ua.display_name, ua.workspace_id, ua.status, ua.created_at,
          CASE WHEN pa.status = 'ACTIVE' THEN 1 ELSE 0 END AS is_super_admin
          FROM user_accounts ua LEFT JOIN platform_admins pa ON pa.user_id = ua.id
          WHERE ua.status = 'ACTIVE' ORDER BY is_super_admin DESC, ua.created_at ASC`).all<Record<string, unknown>>()
      : await c.env.DB.prepare(`SELECT id, username, display_name, workspace_id, status, created_at, 0 AS is_super_admin
          FROM user_accounts WHERE id = ? AND status = 'ACTIVE'`).bind(c.get('userId')).all<Record<string, unknown>>();
    return c.json({ data: (result.results ?? []).map((row) => ({ id: String(row.id), username: String(row.username), displayName: String(row.display_name), workspaceId: String(row.workspace_id), status: String(row.status), isSuperAdmin: Boolean(row.is_super_admin), createdAt: String(row.created_at) })) });
  });

  app.post(`${prefix}/users`, async (c) => {
    if (!c.get('isSuperAdmin')) return c.json({ error: 'forbidden', message: '只有总控账号可以新建用户' }, 403);
    const parsed = credentialsSchema.extend({ displayName: z.string().trim().min(1).max(80) }).safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: 'invalid_request', message: '账号、名称或密码格式不正确' }, 400);
    const id = newId('user'); const workspaceId = `workspace_${id}`; const timestamp = now(); const password = await createPasswordRecord(parsed.data.password);
    try {
      await c.env.DB.batch([
        c.env.DB.prepare("INSERT INTO tenants (id, name, slug, status, created_at) VALUES (?, ?, ?, 'ACTIVE', ?)").bind(workspaceId, `${parsed.data.displayName}的数据空间`, `user-${id.replaceAll('_', '-').toLowerCase()}`, timestamp),
        c.env.DB.prepare(`INSERT INTO user_accounts (id, username, display_name, password_hash, password_salt, password_iterations, status, created_at, updated_at, workspace_id) VALUES (?, ?, ?, ?, ?, ?, 'ACTIVE', ?, ?, ?)`).bind(id, parsed.data.username, parsed.data.displayName, password.passwordHash, password.passwordSalt, password.passwordIterations, timestamp, timestamp, workspaceId),
        c.env.DB.prepare("INSERT INTO tenant_members (tenant_id, user_id, role, status, created_at) VALUES (?, ?, 'OWNER', 'ACTIVE', ?)").bind(workspaceId, id, timestamp),
      ]);
    } catch (error) { return c.json({ error: 'user_create_failed', message: isUniqueConstraintError(error) ? '登录账号已存在' : '用户创建失败' }, 409); }
    return c.json({ data: { id, username: parsed.data.username, displayName: parsed.data.displayName, workspaceId, status: 'ACTIVE', isSuperAdmin: false, createdAt: timestamp } }, 201);
  });

  app.patch(`${prefix}/users/:userId`, async (c) => {
    if (!c.get('isSuperAdmin')) return c.json({ error: 'forbidden', message: '只有总控账号可以编辑用户' }, 403);
    const userId = c.req.param('userId');
    const parsed = z.object({
      username: z.string().trim().toLowerCase().regex(/^[a-z0-9_.-]{3,40}$/).optional(),
      displayName: z.string().trim().min(1).max(80).optional(),
      password: z.string().min(8).max(128).optional(),
    }).safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: 'invalid_request', message: '账号、名称或密码格式不正确' }, 400);
    if (!parsed.data.username && !parsed.data.displayName && !parsed.data.password) return c.json({ error: 'invalid_request', message: '没有要更新的字段' }, 400);
    const existing = await c.env.DB.prepare(`SELECT ua.id, ua.username, ua.display_name, ua.workspace_id, ua.status, ua.created_at,
      CASE WHEN pa.status = 'ACTIVE' THEN 1 ELSE 0 END AS is_super_admin
      FROM user_accounts ua LEFT JOIN platform_admins pa ON pa.user_id = ua.id
      WHERE ua.id = ? AND ua.status = 'ACTIVE' LIMIT 1`).bind(userId).first<{ id: string; username: string; display_name: string; workspace_id: string; status: string; created_at: string; is_super_admin: number }>();
    if (!existing) return c.json({ error: 'not_found', message: '用户不存在或已删除' }, 404);
    const updates: string[] = [];
    const values: unknown[] = [];
    if (parsed.data.username) { updates.push('username = ?'); values.push(parsed.data.username); }
    if (parsed.data.displayName) { updates.push('display_name = ?'); values.push(parsed.data.displayName); }
    if (parsed.data.password) {
      const password = await createPasswordRecord(parsed.data.password);
      updates.push('password_hash = ?', 'password_salt = ?', 'password_iterations = ?');
      values.push(password.passwordHash, password.passwordSalt, password.passwordIterations);
    }
    updates.push('updated_at = ?');
    values.push(now(), userId);
    try {
      await c.env.DB.prepare(`UPDATE user_accounts SET ${updates.join(', ')} WHERE id = ?`).bind(...values).run();
    } catch (error) {
      return c.json({ error: 'user_update_failed', message: isUniqueConstraintError(error) ? '登录账号已存在' : '用户更新失败' }, 409);
    }
    if (parsed.data.password) {
      const token = getCookie(c, sessionCookie);
      if (userId === c.get('userId') && token) {
        await c.env.DB.prepare('DELETE FROM auth_sessions WHERE user_id = ? AND token_hash != ?').bind(userId, await sha256(token)).run();
      } else {
        await c.env.DB.prepare('DELETE FROM auth_sessions WHERE user_id = ?').bind(userId).run();
      }
    }
    return c.json({
      data: {
        id: existing.id,
        username: parsed.data.username ?? existing.username,
        displayName: parsed.data.displayName ?? existing.display_name,
        workspaceId: existing.workspace_id,
        status: existing.status,
        isSuperAdmin: Boolean(existing.is_super_admin),
        createdAt: existing.created_at,
      },
    });
  });

  app.delete(`${prefix}/users/:userId`, async (c) => {
    if (!c.get('isSuperAdmin')) return c.json({ error: 'forbidden', message: '只有总控账号可以删除用户' }, 403);
    const userId = c.req.param('userId');
    if (userId === c.get('userId')) return c.json({ error: 'cannot_delete_self', message: '不能删除当前登录的总控账号' }, 400);
    const account = await c.env.DB.prepare(`SELECT ua.workspace_id,
      CASE WHEN pa.status = 'ACTIVE' THEN 1 ELSE 0 END AS is_super_admin
      FROM user_accounts ua LEFT JOIN platform_admins pa ON pa.user_id = ua.id
      WHERE ua.id = ? AND ua.status = 'ACTIVE' LIMIT 1`).bind(userId).first<{ workspace_id: string; is_super_admin: number }>();
    if (!account) return c.json({ error: 'not_found', message: '用户不存在或已删除' }, 404);
    if (account.is_super_admin) return c.json({ error: 'cannot_delete_admin', message: '不能删除总控账号' }, 400);
    await deleteWorkspaceObjects(c.env.ASSETS, account.workspace_id);
    await c.env.DB.batch([
      c.env.DB.prepare('DELETE FROM ad_posts WHERE tenant_id = ?').bind(account.workspace_id),
      c.env.DB.prepare('DELETE FROM ai_thumbnails WHERE tenant_id = ?').bind(account.workspace_id),
      c.env.DB.prepare('DELETE FROM ai_articles WHERE tenant_id = ?').bind(account.workspace_id),
      c.env.DB.prepare('DELETE FROM ai_titles WHERE tenant_id = ?').bind(account.workspace_id),
      c.env.DB.prepare('DELETE FROM generation_logs WHERE tenant_id = ?').bind(account.workspace_id),
      c.env.DB.prepare('DELETE FROM template_buttons WHERE tenant_id = ?').bind(account.workspace_id),
      c.env.DB.prepare('DELETE FROM button_templates WHERE tenant_id = ?').bind(account.workspace_id),
      c.env.DB.prepare('DELETE FROM buttons WHERE tenant_id = ?').bind(account.workspace_id),
      c.env.DB.prepare('DELETE FROM channels WHERE tenant_id = ?').bind(account.workspace_id),
      c.env.DB.prepare('DELETE FROM bots WHERE tenant_id = ?').bind(account.workspace_id),
      c.env.DB.prepare('DELETE FROM categories WHERE tenant_id = ?').bind(account.workspace_id),
      c.env.DB.prepare('DELETE FROM auth_sessions WHERE user_id = ?').bind(userId),
      c.env.DB.prepare('DELETE FROM tenant_members WHERE user_id = ? OR tenant_id = ?').bind(userId, account.workspace_id),
      c.env.DB.prepare('DELETE FROM user_accounts WHERE id = ?').bind(userId),
      c.env.DB.prepare('DELETE FROM tenants WHERE id = ?').bind(account.workspace_id),
    ]);
    return c.json({ data: { id: userId, deleted: true, recoverable: false } });
  });

  app.get(`${prefix}/tenants`, async (c) => {
    const userId = c.get('userId');
    const isSuperAdmin = c.get('isSuperAdmin');
    const result = isSuperAdmin
      ? await c.env.DB.prepare(`
          SELECT t.id, t.name, t.slug, 'SUPER_ADMIN' AS role,
            (SELECT COUNT(*) FROM tenant_members tm WHERE tm.tenant_id = t.id AND tm.status = 'ACTIVE') AS member_count
          FROM tenants t WHERE t.status = 'ACTIVE' ORDER BY t.created_at ASC
        `).all<Record<string, unknown>>()
      : await c.env.DB.prepare(`
          SELECT t.id, t.name, t.slug, tm.role,
            (SELECT COUNT(*) FROM tenant_members members WHERE members.tenant_id = t.id AND members.status = 'ACTIVE') AS member_count
          FROM tenants t INNER JOIN tenant_members tm ON tm.tenant_id = t.id
          WHERE tm.user_id = ? AND tm.status = 'ACTIVE' AND t.status = 'ACTIVE'
          ORDER BY t.created_at ASC
        `).bind(userId).all<Record<string, unknown>>();
    return c.json({ data: (result.results ?? []).map((row) => ({ id: String(row.id), name: String(row.name), slug: String(row.slug), role: String(row.role), memberCount: Number(row.member_count ?? 0) })) });
  });

  app.post(`${prefix}/tenants`, async (c) => {
    const userId = c.get('userId');
    if (!userId) return c.json({ error: 'unauthorized', message: '需要登录身份' }, 401);
    const parsed = z.object({ name: z.string().trim().min(2).max(80), slug: z.string().trim().regex(/^[a-z0-9][a-z0-9-]{1,49}$/).transform((value) => value.toLowerCase()) }).safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: 'invalid_request', message: '租户名称或 slug 格式不正确', details: parsed.error.flatten() }, 400);
    const tenantId = newId('tenant'); const timestamp = now();
    try {
      await c.env.DB.batch([
        c.env.DB.prepare('INSERT INTO tenants (id, name, slug, status, created_at) VALUES (?, ?, ?, \'ACTIVE\', ?)').bind(tenantId, parsed.data.name, parsed.data.slug, timestamp),
        c.env.DB.prepare('INSERT INTO tenant_members (tenant_id, user_id, role, status, created_at) VALUES (?, ?, \'OWNER\', \'ACTIVE\', ?)').bind(tenantId, userId, timestamp),
      ]);
    } catch (error) {
      return c.json({ error: 'tenant_create_failed', message: isUniqueConstraintError(error) ? 'slug 已被占用' : '租户创建失败' }, 409);
    }
    return c.json({ data: { id: tenantId, name: parsed.data.name, slug: parsed.data.slug, role: 'OWNER' } }, 201);
  });

  app.delete(`${prefix}/tenants/:tenantId`, async (c) => {
    const tenantId = c.req.param('tenantId');
    if (!c.get('isSuperAdmin') && c.get('tenantRole') !== 'OWNER') return c.json({ error: 'forbidden', message: '只有总控或租户所有者可以删除租户' }, 403);
    const result = await c.env.DB.prepare("UPDATE tenants SET status = 'SUSPENDED' WHERE id = ? AND status = 'ACTIVE'").bind(tenantId).run();
    return result.meta.changes
      ? c.json({ data: { id: tenantId, status: 'SUSPENDED', recoverable: true } })
      : c.json({ error: 'not_found', message: '租户不存在或已删除' }, 404);
  });

  app.get(`${prefix}/tenants/:tenantId/members`, async (c) => {
    const tenantId = c.req.param('tenantId'); const userId = c.get('userId');
    if (!(await canManageTenant(c.env.DB, tenantId, userId, c.get('isSuperAdmin')))) return c.json({ error: 'forbidden', message: '只有总控、租户所有者或管理员可以查看成员' }, 403);
    const result = await c.env.DB.prepare(`SELECT tm.tenant_id, tm.user_id, COALESCE(ua.username, tm.user_id) AS username, COALESCE(ua.display_name, tm.user_id) AS display_name, tm.role, tm.status, tm.created_at FROM tenant_members tm LEFT JOIN user_accounts ua ON ua.id = tm.user_id WHERE tm.tenant_id = ? ORDER BY tm.status = 'ACTIVE' DESC, tm.created_at ASC`).bind(tenantId).all<Record<string, unknown>>();
    return c.json({ data: (result.results ?? []).map((row) => ({ tenantId: String(row.tenant_id), userId: String(row.user_id), username: String(row.username), displayName: String(row.display_name), role: String(row.role), status: String(row.status), createdAt: String(row.created_at) })) });
  });

  app.post(`${prefix}/tenants/:tenantId/members`, async (c) => {
    const tenantId = c.req.param('tenantId'); const userId = c.get('userId'); const isSuperAdmin = c.get('isSuperAdmin');
    if (!(await canManageTenant(c.env.DB, tenantId, userId, isSuperAdmin))) return c.json({ error: 'forbidden', message: '只有总控、租户所有者或管理员可以添加成员' }, 403);
    const parsed = z.object({ username: z.string().trim().toLowerCase().regex(/^[a-z0-9_.-]{3,40}$/), displayName: z.string().trim().min(1).max(80).optional(), password: z.string().min(8).max(128).optional(), role: z.enum(['OWNER', 'ADMIN', 'EDITOR', 'VIEWER']).default('VIEWER') }).safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: 'invalid_request', message: '成员身份或角色格式不正确', details: parsed.error.flatten() }, 400);
    if (parsed.data.role === 'OWNER' && !isSuperAdmin) return c.json({ error: 'forbidden', message: '只有总控可以设置租户所有者' }, 403);
    let account = await c.env.DB.prepare('SELECT id, display_name FROM user_accounts WHERE username = ? LIMIT 1').bind(parsed.data.username).first<{ id: string; display_name: string }>();
    if (!account) {
      if (!parsed.data.password || !parsed.data.displayName) return c.json({ error: 'account_not_found', message: '新账号必须填写显示名称和初始密码' }, 400);
      const accountId = newId('user'); const timestamp = now(); const password = await createPasswordRecord(parsed.data.password);
      await c.env.DB.prepare(`INSERT INTO user_accounts (id, username, display_name, password_hash, password_salt, password_iterations, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 'ACTIVE', ?, ?)`).bind(accountId, parsed.data.username, parsed.data.displayName, password.passwordHash, password.passwordSalt, password.passwordIterations, timestamp, timestamp).run();
      account = { id: accountId, display_name: parsed.data.displayName };
    } else if (parsed.data.password) {
      if (!isSuperAdmin) return c.json({ error: 'forbidden', message: '只有总控可以重置已有账号密码' }, 403);
      const password = await createPasswordRecord(parsed.data.password);
      await c.env.DB.prepare('UPDATE user_accounts SET password_hash = ?, password_salt = ?, password_iterations = ?, display_name = COALESCE(?, display_name), updated_at = ? WHERE id = ?').bind(password.passwordHash, password.passwordSalt, password.passwordIterations, parsed.data.displayName ?? null, now(), account.id).run();
    }
    await c.env.DB.prepare(`INSERT INTO tenant_members (tenant_id, user_id, role, status, created_at) VALUES (?, ?, ?, 'ACTIVE', ?) ON CONFLICT(tenant_id, user_id) DO UPDATE SET role = excluded.role, status = 'ACTIVE'`).bind(tenantId, account.id, parsed.data.role, now()).run();
    return c.json({ data: { tenantId, userId: account.id, username: parsed.data.username, displayName: parsed.data.displayName ?? account.display_name, role: parsed.data.role, status: 'ACTIVE' } }, 201);
  });

  app.get(`${prefix}/categories`, async (c) => {
    const tenantId = c.get('tenantId');
    const result = await c.env.DB.prepare('SELECT * FROM categories WHERE tenant_id = ? ORDER BY updated_at DESC LIMIT 100').bind(tenantId).all<Record<string, unknown>>();
    const data = [];
    for (const row of result.results ?? []) {
      const category = await listCategory(c.env.DB, String(row.id), tenantId);
      if (category) data.push(category);
    }
    return c.json({ data });
  });

  app.get(`${prefix}/generation-logs`, async (c) => {
    const tenantId = c.get('tenantId');
    const parsed = z.object({ page: z.coerce.number().int().min(1).default(1), pageSize: z.coerce.number().int().min(1).max(100).default(20) }).safeParse(c.req.query());
    if (!parsed.success) return c.json({ error: 'invalid_request', message: '分页参数不正确' }, 400);
    const { page, pageSize } = parsed.data; const offset = (page - 1) * pageSize;
    const [rows, total] = await Promise.all([
      c.env.DB.prepare(`SELECT logs.id, logs.category_id, categories.name AS category_name, logs.stage, logs.status, logs.item_name, logs.message, logs.created_at FROM generation_logs logs INNER JOIN categories ON categories.id = logs.category_id AND categories.tenant_id = logs.tenant_id WHERE logs.tenant_id = ? ORDER BY logs.created_at DESC LIMIT ? OFFSET ?`).bind(tenantId, pageSize, offset).all<Record<string, unknown>>(),
      c.env.DB.prepare('SELECT COUNT(*) AS total FROM generation_logs WHERE tenant_id = ?').bind(tenantId).first<{ total: number }>(),
    ]);
    return c.json({ data: (rows.results ?? []).map((row) => ({ id: String(row.id), categoryId: String(row.category_id), categoryName: String(row.category_name), stage: String(row.stage), status: String(row.status), itemName: row.item_name ? String(row.item_name) : null, message: String(row.message), createdAt: String(row.created_at) })), pagination: { page, pageSize, total: Number(total?.total ?? 0) } });
  });

  app.get(`${prefix}/ai-tasks`, async (c) => {
    const tenantId = c.get('tenantId');
    const parsed = z.object({
      view: z.enum(['queue', 'success', 'failed']).default('queue'),
      page: z.coerce.number().int().min(1).default(1),
      pageSize: z.coerce.number().int().min(1).max(100).default(20),
    }).safeParse(c.req.query());
    if (!parsed.success) return c.json({ error: 'invalid_request', message: '任务筛选或分页参数不正确' }, 400);
    const { view, page, pageSize } = parsed.data;
    const offset = (page - 1) * pageSize;
    const taskSource = `
      SELECT task.id, task.category_id, category.name AS category_name, 'TITLE' AS stage,
        task.status,
        CASE WHEN task.status IN ('QUEUED', 'RUNNING') OR task.title LIKE '排队中 · %' THEN task.topic ELSE task.title END AS item_name,
        task.error_message, task.ai_key_id, key.text_key_hint AS ai_key_hint, task.attempt_count,
        task.created_at, task.started_at, task.finished_at, task.updated_at
      FROM ai_titles task
      INNER JOIN categories category ON category.id = task.category_id AND category.tenant_id = task.tenant_id
      LEFT JOIN ai_api_keys key ON key.id = task.ai_key_id AND key.tenant_id = task.tenant_id
      LEFT JOIN ai_task_log_hidden hidden ON hidden.tenant_id = task.tenant_id AND hidden.stage = 'TITLE' AND hidden.task_id = task.id
      WHERE task.tenant_id = ? AND (hidden.hidden_at IS NULL OR hidden.hidden_at < COALESCE(task.updated_at, task.created_at))
      UNION ALL
      SELECT task.id, task.category_id, category.name AS category_name, 'ARTICLE' AS stage,
        task.status, task.title AS item_name,
        task.error_message, task.ai_key_id, key.text_key_hint AS ai_key_hint, task.attempt_count,
        task.created_at, task.started_at, task.finished_at, task.updated_at
      FROM ai_articles task
      INNER JOIN categories category ON category.id = task.category_id AND category.tenant_id = task.tenant_id
      LEFT JOIN ai_api_keys key ON key.id = task.ai_key_id AND key.tenant_id = task.tenant_id
      LEFT JOIN ai_task_log_hidden hidden ON hidden.tenant_id = task.tenant_id AND hidden.stage = 'ARTICLE' AND hidden.task_id = task.id
      WHERE task.tenant_id = ? AND (hidden.hidden_at IS NULL OR hidden.hidden_at < COALESCE(task.updated_at, task.created_at))
      UNION ALL
      SELECT task.id, task.category_id, category.name AS category_name, 'THUMBNAIL' AS stage,
        task.status, task.article_title AS item_name,
        task.error_message, task.ai_key_id, key.image_key_hint AS ai_key_hint, task.attempt_count,
        task.created_at, task.started_at, task.finished_at, task.updated_at
      FROM ai_thumbnails task
      INNER JOIN categories category ON category.id = task.category_id AND category.tenant_id = task.tenant_id
      LEFT JOIN ai_api_keys key ON key.id = task.ai_key_id AND key.tenant_id = task.tenant_id
      LEFT JOIN ai_task_log_hidden hidden ON hidden.tenant_id = task.tenant_id AND hidden.stage = 'THUMBNAIL' AND hidden.task_id = task.id
      WHERE task.tenant_id = ? AND (hidden.hidden_at IS NULL OR hidden.hidden_at < COALESCE(task.updated_at, task.created_at))`;
    const statusFilter = view === 'queue'
      ? "status IN ('QUEUED', 'RUNNING')"
      : view === 'success' ? "status = 'COMPLETED'" : "status = 'FAILED'";
    const orderBy = view === 'queue'
      ? "CASE status WHEN 'RUNNING' THEN 0 ELSE 1 END ASC, created_at ASC, id ASC"
      : 'COALESCE(finished_at, updated_at, created_at) DESC, id DESC';
    const [rows, counts] = await Promise.all([
      c.env.DB.prepare(`SELECT * FROM (${taskSource}) WHERE ${statusFilter} ORDER BY ${orderBy} LIMIT ? OFFSET ?`)
        .bind(tenantId, tenantId, tenantId, pageSize, offset).all<Record<string, unknown>>(),
      c.env.DB.prepare(`SELECT
        SUM(CASE WHEN status = 'QUEUED' THEN 1 ELSE 0 END) AS queued,
        SUM(CASE WHEN status = 'RUNNING' THEN 1 ELSE 0 END) AS running,
        SUM(CASE WHEN status = 'COMPLETED' THEN 1 ELSE 0 END) AS completed,
        SUM(CASE WHEN status = 'FAILED' THEN 1 ELSE 0 END) AS failed
        FROM (
          SELECT task.status FROM ai_titles task
          LEFT JOIN ai_task_log_hidden hidden ON hidden.tenant_id = task.tenant_id AND hidden.stage = 'TITLE' AND hidden.task_id = task.id
          WHERE task.tenant_id = ? AND (hidden.hidden_at IS NULL OR hidden.hidden_at < COALESCE(task.updated_at, task.created_at))
          UNION ALL
          SELECT task.status FROM ai_articles task
          LEFT JOIN ai_task_log_hidden hidden ON hidden.tenant_id = task.tenant_id AND hidden.stage = 'ARTICLE' AND hidden.task_id = task.id
          WHERE task.tenant_id = ? AND (hidden.hidden_at IS NULL OR hidden.hidden_at < COALESCE(task.updated_at, task.created_at))
          UNION ALL
          SELECT task.status FROM ai_thumbnails task
          LEFT JOIN ai_task_log_hidden hidden ON hidden.tenant_id = task.tenant_id AND hidden.stage = 'THUMBNAIL' AND hidden.task_id = task.id
          WHERE task.tenant_id = ? AND (hidden.hidden_at IS NULL OR hidden.hidden_at < COALESCE(task.updated_at, task.created_at))
        )`).bind(tenantId, tenantId, tenantId).first<{ queued: number | null; running: number | null; completed: number | null; failed: number | null }>(),
    ]);
    const summary = {
      queued: Number(counts?.queued ?? 0),
      running: Number(counts?.running ?? 0),
      completed: Number(counts?.completed ?? 0),
      failed: Number(counts?.failed ?? 0),
    };
    const data = (rows.results ?? []).map((row, index) => ({
      id: String(row.id),
      categoryId: String(row.category_id),
      categoryName: String(row.category_name),
      stage: String(row.stage),
      status: String(row.status),
      itemName: String(row.item_name),
      message: row.error_message ? String(row.error_message) : null,
      aiKeyId: row.ai_key_id ? String(row.ai_key_id) : null,
      aiKeyHint: row.ai_key_hint ? String(row.ai_key_hint) : null,
      attemptCount: Number(row.attempt_count ?? 0),
      queuePosition: view === 'queue' ? offset + index + 1 : null,
      createdAt: String(row.created_at),
      startedAt: row.started_at ? String(row.started_at) : null,
      finishedAt: row.finished_at ? String(row.finished_at) : (view !== 'queue' ? String(row.updated_at ?? row.created_at) : null),
    }));
    const total = view === 'queue' ? summary.queued + summary.running : view === 'success' ? summary.completed : summary.failed;
    return c.json({ data, summary, pagination: { page, pageSize, total } });
  });

  app.delete(`${prefix}/ai-tasks`, async (c) => {
    const parsed = z.object({ tasks: z.array(z.object({ stage: z.enum(['TITLE', 'ARTICLE', 'THUMBNAIL']), id: z.string().min(1) })).min(1).max(100) }).safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: 'invalid_request', message: '请选择 1-100 条任务日志' }, 400);
    const tenantId = c.get('tenantId');
    const timestamp = now();
    const tableByStage = { TITLE: 'ai_titles', ARTICLE: 'ai_articles', THUMBNAIL: 'ai_thumbnails' } as const;
    const statements = parsed.data.tasks.map((task) => c.env.DB.prepare(`INSERT INTO ai_task_log_hidden (tenant_id, stage, task_id, hidden_at)
      SELECT ?, ?, task.id, ? FROM ${tableByStage[task.stage]} task
      LEFT JOIN ai_task_log_hidden hidden ON hidden.tenant_id = task.tenant_id AND hidden.stage = ? AND hidden.task_id = task.id
      WHERE task.id = ? AND task.tenant_id = ? AND task.status IN ('COMPLETED', 'FAILED')
        AND (hidden.hidden_at IS NULL OR hidden.hidden_at < COALESCE(task.updated_at, task.created_at))
      ON CONFLICT(tenant_id, stage, task_id) DO UPDATE SET hidden_at = excluded.hidden_at`)
      .bind(tenantId, task.stage, timestamp, task.stage, task.id, tenantId));
    const results = await c.env.DB.batch(statements);
    const deleted = results.reduce((total, result) => total + Number(result.meta.changes ?? 0), 0);
    return c.json({ ok: true, deleted });
  });

  app.delete(`${prefix}/ai-tasks/completed`, async (c) => {
    const tenantId = c.get('tenantId');
    const timestamp = now();
    const results = await c.env.DB.batch([
      c.env.DB.prepare("INSERT INTO ai_task_log_hidden (tenant_id, stage, task_id, hidden_at) SELECT task.tenant_id, 'TITLE', task.id, ? FROM ai_titles task LEFT JOIN ai_task_log_hidden hidden ON hidden.tenant_id = task.tenant_id AND hidden.stage = 'TITLE' AND hidden.task_id = task.id WHERE task.tenant_id = ? AND task.status IN ('COMPLETED', 'FAILED') AND (hidden.hidden_at IS NULL OR hidden.hidden_at < COALESCE(task.updated_at, task.created_at)) ON CONFLICT(tenant_id, stage, task_id) DO UPDATE SET hidden_at = excluded.hidden_at").bind(timestamp, tenantId),
      c.env.DB.prepare("INSERT INTO ai_task_log_hidden (tenant_id, stage, task_id, hidden_at) SELECT task.tenant_id, 'ARTICLE', task.id, ? FROM ai_articles task LEFT JOIN ai_task_log_hidden hidden ON hidden.tenant_id = task.tenant_id AND hidden.stage = 'ARTICLE' AND hidden.task_id = task.id WHERE task.tenant_id = ? AND task.status IN ('COMPLETED', 'FAILED') AND (hidden.hidden_at IS NULL OR hidden.hidden_at < COALESCE(task.updated_at, task.created_at)) ON CONFLICT(tenant_id, stage, task_id) DO UPDATE SET hidden_at = excluded.hidden_at").bind(timestamp, tenantId),
      c.env.DB.prepare("INSERT INTO ai_task_log_hidden (tenant_id, stage, task_id, hidden_at) SELECT task.tenant_id, 'THUMBNAIL', task.id, ? FROM ai_thumbnails task LEFT JOIN ai_task_log_hidden hidden ON hidden.tenant_id = task.tenant_id AND hidden.stage = 'THUMBNAIL' AND hidden.task_id = task.id WHERE task.tenant_id = ? AND task.status IN ('COMPLETED', 'FAILED') AND (hidden.hidden_at IS NULL OR hidden.hidden_at < COALESCE(task.updated_at, task.created_at)) ON CONFLICT(tenant_id, stage, task_id) DO UPDATE SET hidden_at = excluded.hidden_at").bind(timestamp, tenantId),
      c.env.DB.prepare('DELETE FROM generation_logs WHERE tenant_id = ?').bind(tenantId),
    ]);
    const deleted = results.slice(0, 3).reduce((total, result) => total + Number(result.meta.changes ?? 0), 0);
    return c.json({ ok: true, deleted });
  });

  app.post(`${prefix}/ai-tasks/retry`, async (c) => {
    const parsed = z.object({ tasks: z.array(aiTaskReferenceSchema).min(1).max(100) }).safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: 'invalid_request', message: '请选择 1-100 条失败任务' }, 400);
    const tenantId = c.get('tenantId');
    try {
      if (parsed.data.tasks.some((task) => task.stage === 'TITLE' || task.stage === 'ARTICLE')) await ensureTenantAiReady(c.env, tenantId, 'TEXT');
      if (parsed.data.tasks.some((task) => task.stage === 'THUMBNAIL')) await ensureTenantAiReady(c.env, tenantId, 'IMAGE');
    } catch (error) { return c.json({ error: 'ai_not_configured', message: errorText(error, 'AI 配置不可用') }, 409); }
    const uniqueTasks = [...new Map(parsed.data.tasks.map((task) => [`${task.stage}:${task.id}`, task])).values()];
    const result = await retryFailedAiTasks(c.env, c.executionCtx, tenantId, uniqueTasks);
    return c.json({ data: { ...result, status: 'QUEUED', queuedAt: now() } }, 202);
  });

  app.post(`${prefix}/ai-tasks/:stage/:taskId/retry`, async (c) => {
    const parsed = z.object({
      stage: z.enum(['TITLE', 'ARTICLE', 'THUMBNAIL']),
      taskId: z.string().min(1),
    }).safeParse(c.req.param());
    if (!parsed.success) return c.json({ error: 'invalid_request', message: '任务类型或任务 ID 不正确' }, 400);
    const tenantId = c.get('tenantId');
    try { await ensureTenantAiReady(c.env, tenantId, parsed.data.stage === 'THUMBNAIL' ? 'IMAGE' : 'TEXT'); } catch (error) { return c.json({ error: 'ai_not_configured', message: errorText(error, 'AI 配置不可用') }, 409); }
    const { stage, taskId } = parsed.data;
    const result = await retryFailedAiTasks(c.env, c.executionCtx, tenantId, [{ stage, id: taskId }]);
    if (!result.retried) return c.json({ error: 'not_retryable', message: '任务不存在或当前不是失败状态' }, 409);
    return c.json({ data: { id: taskId, stage, status: 'QUEUED', queuedAt: now() } }, 202);
  });

  app.delete(`${prefix}/generation-logs`, async (c) => {
    const tenantId = c.get('tenantId');
    const result = await c.env.DB.prepare('DELETE FROM generation_logs WHERE tenant_id = ?').bind(tenantId).run();
    return c.json({ ok: true, deleted: Number(result.meta.changes ?? 0) });
  });

  app.post(`${prefix}/categories`, async (c) => {
    const parsed = categorySchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: 'invalid_request', message: '分类名称或字段格式不正确', details: parsed.error.flatten() }, 400);
    const input = parsed.data;
    const id = newId('cat'); const timestamp = now(); const tenantId = c.get('tenantId');
    if (input.parentId) {
      const parent = await getCategoryBoundary(c.env.DB, input.parentId, tenantId);
      if (!parent || parent.parent_id) return c.json({ error: 'invalid_parent', message: '二级分类只能关联一个有效的一级分类' }, 400);
    }
    const isSecondary = Boolean(input.parentId);
    const intervalHours = isSecondary ? (input.publishIntervalHours ?? 0) : 0;
    await c.env.DB.prepare('INSERT INTO categories (id, tenant_id, parent_id, name, description, color, status, content_prompt, content_format, publish_interval_hours, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').bind(id, tenantId, input.parentId ?? null, input.name, input.description ?? null, input.color ?? '#246bfe', input.status ?? 'RUNNING', input.contentPrompt?.trim() || null, isSecondary ? (input.contentFormat ?? 'STEPS') : null, intervalHours, timestamp, timestamp).run();
    return c.json({ data: await listCategory(c.env.DB, id, tenantId) }, 201);
  });

  app.get(`${prefix}/categories/:categoryId`, async (c) => {
    const category = await listCategory(c.env.DB, c.req.param('categoryId'), c.get('tenantId'));
    return category ? c.json({ data: category }) : c.json({ error: 'not_found', message: '分类不存在或无权访问' }, 404);
  });

  app.patch(`${prefix}/categories/:categoryId`, async (c) => {
    const categoryId = c.req.param('categoryId'); const tenantId = c.get('tenantId');
    const existing = await getCategoryBoundary(c.env.DB, categoryId, tenantId);
    if (!existing) return c.json({ error: 'not_found', message: '分类不存在或无权访问' }, 404);
    const parsed = categorySchema.partial().safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: 'invalid_request', message: '分类字段格式不正确', details: parsed.error.flatten() }, 400);
    const updates: string[] = []; const values: unknown[] = [];
    for (const [field, column] of [['name', 'name'], ['description', 'description'], ['color', 'color'], ['status', 'status'], ['contentPrompt', 'content_prompt']] as const) {
      if (parsed.data[field] !== undefined) { updates.push(`${column} = ?`); values.push(parsed.data[field] ?? null); }
    }
    if (existing.parent_id) {
      if (parsed.data.contentFormat !== undefined) { updates.push('content_format = ?'); values.push(parsed.data.contentFormat ?? 'STEPS'); }
      if (parsed.data.publishIntervalHours !== undefined) { updates.push('publish_interval_hours = ?'); values.push(parsed.data.publishIntervalHours); }
    } else {
      if (parsed.data.contentFormat !== undefined) { updates.push('content_format = ?'); values.push(null); }
      if (parsed.data.publishIntervalHours !== undefined) { updates.push('publish_interval_hours = ?'); values.push(0); }
    }
    if (updates.length) { updates.push('updated_at = ?'); values.push(now(), categoryId, tenantId); await c.env.DB.prepare(`UPDATE categories SET ${updates.join(', ')} WHERE id = ? AND tenant_id = ?`).bind(...values).run(); }
    return c.json({ data: await listCategory(c.env.DB, categoryId, tenantId) });
  });

  app.delete(`${prefix}/categories/:categoryId`, async (c) => {
    const categoryId = c.req.param('categoryId'); const tenantId = c.get('tenantId');
    const result = await c.env.DB.prepare('DELETE FROM categories WHERE tenant_id = ? AND (id = ? OR parent_id = ?)').bind(tenantId, categoryId, categoryId).run();
    return result.meta.changes ? c.json({ ok: true, id: categoryId }) : c.json({ error: 'not_found', message: '分类不存在或无权访问' }, 404);
  });

  app.get(`${prefix}/categories/:categoryId/posts`, async (c) => {
    const categoryId = c.req.param('categoryId'); const tenantId = c.get('tenantId');
    const categoryBoundary = await getCategoryBoundary(c.env.DB, categoryId, tenantId);
    if (!categoryBoundary) return c.json({ error: 'not_found', message: '分类不存在或无权访问' }, 404);
    if (!categoryBoundary.parent_id) return c.json({ error: 'secondary_category_required', message: '帖子库只属于二级分类' }, 409);
    const query = z.object({
      page: z.coerce.number().int().min(1).default(1),
      pageSize: z.coerce.number().int().min(1).max(50).default(10),
      sendStatus: z.enum(['pending', 'sent', 'all']).default('pending'),
    }).safeParse(c.req.query());
    if (!query.success) return c.json({ error: 'invalid_request', message: '分页参数不正确' }, 400);
    const { page, pageSize, sendStatus } = query.data; const offset = (page - 1) * pageSize;
    const statusFilter = sendStatus === 'sent' ? 'AND article.published_at IS NOT NULL' : sendStatus === 'pending' ? 'AND article.published_at IS NULL' : '';
    const orderBy = sendStatus === 'sent' ? 'article.published_at DESC' : 'article.created_at DESC';
    const [articles, pendingRow, sentRow, templates, channels, intervalRow] = await Promise.all([
      c.env.DB.prepare(`SELECT article.id, article.category_id, article.title, article.content, article.created_at, article.published_at,
        article.publish_status, article.assigned_channel_id, article.assigned_channel_name, article.assigned_channel_chat_id,
        article.publish_error, article.publish_attempt_count,
        (SELECT channel.username FROM channels channel WHERE channel.id = article.assigned_channel_id AND channel.tenant_id = article.tenant_id LIMIT 1) AS assigned_channel_username,
        (SELECT thumbnail.asset_url FROM ai_thumbnails thumbnail WHERE thumbnail.article_id = article.id AND thumbnail.tenant_id = article.tenant_id AND thumbnail.status = 'COMPLETED' ORDER BY thumbnail.created_at DESC LIMIT 1) AS thumbnail_url
        FROM ai_articles article WHERE article.category_id = ? AND article.tenant_id = ? AND article.status = 'COMPLETED' AND ${completePostExists} ${statusFilter} ORDER BY ${orderBy} LIMIT ? OFFSET ?`).bind(categoryId, tenantId, pageSize, offset).all<Record<string, unknown>>(),
      c.env.DB.prepare(`SELECT COUNT(*) AS total FROM ai_articles article WHERE article.category_id = ? AND article.tenant_id = ? AND article.status = 'COMPLETED' AND ${completePostExists} AND article.published_at IS NULL`).bind(categoryId, tenantId).first<{ total: number }>(),
      c.env.DB.prepare(`SELECT COUNT(*) AS total FROM ai_articles article WHERE article.category_id = ? AND article.tenant_id = ? AND article.status = 'COMPLETED' AND ${completePostExists} AND article.published_at IS NOT NULL`).bind(categoryId, tenantId).first<{ total: number }>(),
      c.env.DB.prepare("SELECT details.label, details.url, templates.silent FROM template_buttons details INNER JOIN button_templates templates ON templates.id = details.template_id WHERE templates.category_id = ? AND templates.tenant_id = ? AND templates.status = 'ACTIVE' ORDER BY templates.updated_at DESC, details.sort_order ASC").bind(categoryBoundary.parent_id, tenantId).all<Record<string, unknown>>(),
      c.env.DB.prepare("SELECT id, name, username, chat_id FROM channels WHERE category_id = ? AND tenant_id = ? AND is_collected = 0 AND status = 'ACTIVE' ORDER BY created_at ASC, id ASC").bind(categoryId, tenantId).all<Record<string, unknown>>(),
      c.env.DB.prepare('SELECT publish_interval_hours, post_last_cycle_at FROM categories WHERE id = ? AND tenant_id = ? LIMIT 1').bind(categoryId, tenantId).first<{ publish_interval_hours: number; post_last_cycle_at: string | null }>(),
    ]);
    const buttons: Array<{ label: string; url: string }> = [];
    for (const item of templates.results ?? []) buttons.push({ label: String(item.label), url: String(item.url) });
    const silent = (templates.results ?? []).some((item) => Number(item.silent) === 1);
    const targets = (channels.results ?? []).map((row) => ({ id: String(row.id), name: String(row.name), username: row.username ? String(row.username) : null, chatId: String(row.chat_id) }));
    const intervalHours = Number(intervalRow?.publish_interval_hours ?? 0);
    const lastPublishedAt = intervalRow?.post_last_cycle_at ?? null;
    const pending = Number(pendingRow?.total ?? 0);
    const sent = Number(sentRow?.total ?? 0);
    return c.json({
      data: (articles.results ?? []).map((row) => ({
        id: String(row.id),
        categoryId: String(row.category_id),
        title: String(row.title),
        content: String(row.content),
        thumbnailUrl: row.thumbnail_url ? String(row.thumbnail_url) : null,
        buttons,
        silent,
        channels: targets,
        assignedChannel: row.assigned_channel_id ? {
          id: String(row.assigned_channel_id),
          name: String(row.assigned_channel_name ?? row.assigned_channel_id),
          username: row.assigned_channel_username ? String(row.assigned_channel_username) : null,
          chatId: String(row.assigned_channel_chat_id ?? ''),
        } : null,
        deliveryStatus: String(row.publish_status ?? (row.published_at ? 'SENT' : 'UNSENT')),
        publishError: row.publish_error ? String(row.publish_error) : null,
        publishAttemptCount: Number(row.publish_attempt_count ?? 0),
        createdAt: String(row.created_at),
        publishedAt: row.published_at ? String(row.published_at) : null,
      })),
      pagination: { page, pageSize, total: sendStatus === 'sent' ? sent : sendStatus === 'pending' ? pending : pending + sent },
      counts: { pending, sent },
      schedule: { intervalHours, lastPublishedAt, nextEligibleAt: nextPublishAt(lastPublishedAt, intervalHours) },
    });
  });

  app.post(`${prefix}/categories/:categoryId/posts/:postId/publish`, async (c) => {
    const categoryId = c.req.param('categoryId'); const postId = c.req.param('postId'); const tenantId = c.get('tenantId');
    const boundary = await getCategoryBoundary(c.env.DB, categoryId, tenantId);
    if (!boundary) return c.json({ error: 'not_found', message: '分类不存在或无权访问' }, 404);
    if (!boundary.parent_id) return c.json({ error: 'secondary_category_required', message: '帖子发布只属于二级分类' }, 409);
    const result = await publishCompletedArticle(c.env, tenantId, categoryId, postId);
    const data = { sent: result.sent, failed: result.failed, truncated: result.truncated, publishedAt: result.publishedAt };
    if (!result.ok) {
      const status = result.error === '帖子不存在或无权访问' ? 404 : 409;
      const code = result.error === '帖子不存在或无权访问' ? 'not_found' : result.error === '请先在一级分类添加带有效 Token 的机器人' ? 'bot_required' : result.error === '还没有启用中的频道，无法发布' ? 'channel_required' : 'publish_failed';
      return c.json({ error: code, message: result.error, data }, status);
    }
    return c.json({ data });
  });

  app.delete(`${prefix}/categories/:categoryId/posts/:postId`, async (c) => {
    const categoryId = c.req.param('categoryId'); const postId = c.req.param('postId'); const tenantId = c.get('tenantId');
    const article = await c.env.DB.prepare('SELECT id FROM ai_articles WHERE id = ? AND category_id = ? AND tenant_id = ? LIMIT 1').bind(postId, categoryId, tenantId).first<{ id: string }>();
    if (!article) return c.json({ error: 'not_found', message: '帖子不存在或无权访问' }, 404);
    const thumbnailRows = await c.env.DB.prepare('SELECT id FROM ai_thumbnails WHERE article_id = ? AND category_id = ? AND tenant_id = ?').bind(postId, categoryId, tenantId).all<{ id: string }>();
    await c.env.DB.batch([
      c.env.DB.prepare('DELETE FROM ai_thumbnails WHERE article_id = ? AND category_id = ? AND tenant_id = ?').bind(postId, categoryId, tenantId),
      c.env.DB.prepare('DELETE FROM ai_articles WHERE id = ? AND category_id = ? AND tenant_id = ?').bind(postId, categoryId, tenantId),
    ]);
    if (c.env.ASSETS && thumbnailRows.results?.length) {
      await c.env.ASSETS.delete(thumbnailRows.results.map((thumbnail) => `thumbnails/${tenantId}/${thumbnail.id}.png`));
    }
    return c.json({ ok: true, id: postId });
  });

  app.get(`${prefix}/categories/:categoryId/ads`, async (c) => {
    const categoryId = c.req.param('categoryId'); const tenantId = c.get('tenantId');
    const boundary = await getCategoryBoundary(c.env.DB, categoryId, tenantId);
    if (!boundary) return c.json({ error: 'not_found', message: '分类不存在或无权访问' }, 404);
    if (boundary.parent_id) return c.json({ error: 'primary_category_required', message: '广告池属于一级分类' }, 409);
    const [rows, settings, channels] = await Promise.all([
      c.env.DB.prepare('SELECT * FROM ad_posts WHERE category_id = ? AND tenant_id = ? ORDER BY created_at ASC, id ASC LIMIT 100').bind(categoryId, tenantId).all<Record<string, unknown>>(),
      c.env.DB.prepare('SELECT ad_pool_enabled, ad_interval_hours, ad_last_published_at FROM categories WHERE id = ? AND tenant_id = ? LIMIT 1').bind(categoryId, tenantId).first<{ ad_pool_enabled: number; ad_interval_hours: number; ad_last_published_at: string | null }>(),
      collectedAdTargets(c.env.DB, tenantId, categoryId),
    ]);
    const enabled = Number(settings?.ad_pool_enabled ?? 0) === 1;
    const intervalHours = Math.max(0, Number(settings?.ad_interval_hours ?? 168));
    const lastPublishedAt = settings?.ad_last_published_at ?? null;
    const nextEligibleAt = enabled && intervalHours > 0 ? nextPublishAt(lastPublishedAt, intervalHours) : null;
    const targets = (channels.results ?? []).map((row) => ({ name: String(row.name), username: row.username ? String(row.username) : null, chatId: String(row.chat_id) }));
    return c.json({
      data: (rows.results ?? []).map(mapAdPost),
      pool: { enabled, intervalHours, lastPublishedAt, nextEligibleAt },
      channels: targets,
    });
  });

  app.patch(`${prefix}/categories/:categoryId/ad-pool`, async (c) => {
    const categoryId = c.req.param('categoryId'); const tenantId = c.get('tenantId');
    const boundary = await getCategoryBoundary(c.env.DB, categoryId, tenantId);
    if (!boundary) return c.json({ error: 'not_found', message: '分类不存在或无权访问' }, 404);
    if (boundary.parent_id) return c.json({ error: 'primary_category_required', message: '广告池属于一级分类' }, 409);
    const parsed = z.object({ enabled: z.boolean().optional(), intervalHours: z.number().int().min(1).max(2160).optional() }).safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: 'invalid_request', message: '请设置是否开启，以及 1-2160 小时的推送间隔', details: parsed.error.flatten() }, 400);
    if (parsed.data.enabled === undefined && parsed.data.intervalHours === undefined) return c.json({ error: 'invalid_request', message: '没有要更新的广告池设置' }, 400);
    const updates: string[] = []; const values: unknown[] = [];
    if (parsed.data.enabled !== undefined) { updates.push('ad_pool_enabled = ?'); values.push(parsed.data.enabled ? 1 : 0); }
    if (parsed.data.intervalHours !== undefined) { updates.push('ad_interval_hours = ?'); values.push(parsed.data.intervalHours); }
    updates.push('updated_at = ?');
    values.push(now(), categoryId, tenantId);
    await c.env.DB.prepare(`UPDATE categories SET ${updates.join(', ')} WHERE id = ? AND tenant_id = ?`).bind(...values).run();
    const settings = await c.env.DB.prepare('SELECT ad_pool_enabled, ad_interval_hours, ad_last_published_at FROM categories WHERE id = ? AND tenant_id = ? LIMIT 1').bind(categoryId, tenantId).first<{ ad_pool_enabled: number; ad_interval_hours: number; ad_last_published_at: string | null }>();
    const enabled = Number(settings?.ad_pool_enabled ?? 0) === 1;
    const intervalHours = Math.max(0, Number(settings?.ad_interval_hours ?? 168));
    const lastPublishedAt = settings?.ad_last_published_at ?? null;
    return c.json({ data: { enabled, intervalHours, lastPublishedAt, nextEligibleAt: enabled && intervalHours > 0 ? nextPublishAt(lastPublishedAt, intervalHours) : null } });
  });

  app.post(`${prefix}/categories/:categoryId/ads`, async (c) => {
    const categoryId = c.req.param('categoryId'); const tenantId = c.get('tenantId');
    const boundary = await getCategoryBoundary(c.env.DB, categoryId, tenantId);
    if (!boundary) return c.json({ error: 'not_found', message: '分类不存在或无权访问' }, 404);
    if (boundary.parent_id) return c.json({ error: 'primary_category_required', message: '广告池属于一级分类' }, 409);
    const parsed = adPostSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: 'invalid_request', message: '请上传图片或填写图片地址，并填写文案，按钮链接需为有效 URL', details: parsed.error.flatten() }, 400);
    const imageError = await assertAdImageUrl(c.env, tenantId, parsed.data.imageUrl);
    if (imageError) return c.json({ error: 'invalid_request', message: imageError }, 400);
    const timestamp = now();
    const id = newId('ad');
    const content = parsed.data.content;
    const name = adNameFromContent(content, parsed.data.name);
    const buttons = JSON.stringify(parsed.data.buttons ?? []);
    await c.env.DB.prepare("INSERT INTO ad_posts (id, tenant_id, category_id, name, content, image_url, buttons, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, 'ACTIVE', ?, ?)").bind(id, tenantId, categoryId, name, content, parsed.data.imageUrl, buttons, timestamp, timestamp).run();
    const row = await c.env.DB.prepare('SELECT * FROM ad_posts WHERE id = ? AND tenant_id = ? LIMIT 1').bind(id, tenantId).first<Record<string, unknown>>();
    return c.json({ data: row ? mapAdPost(row) : null }, 201);
  });

  app.patch(`${prefix}/categories/:categoryId/ads/:adId`, async (c) => {
    const categoryId = c.req.param('categoryId'); const adId = c.req.param('adId'); const tenantId = c.get('tenantId');
    const existing = await c.env.DB.prepare('SELECT id FROM ad_posts WHERE id = ? AND category_id = ? AND tenant_id = ? LIMIT 1').bind(adId, categoryId, tenantId).first();
    if (!existing) return c.json({ error: 'not_found', message: '广告帖不存在或无权访问' }, 404);
    const parsed = adPostSchema.partial().safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: 'invalid_request', message: '广告帖字段格式不正确', details: parsed.error.flatten() }, 400);
    const updates: string[] = []; const values: unknown[] = [];
    if (parsed.data.content !== undefined) { updates.push('content = ?'); values.push(parsed.data.content); }
    let previousImage = '';
    if (parsed.data.imageUrl !== undefined) {
      const imageError = await assertAdImageUrl(c.env, tenantId, parsed.data.imageUrl);
      if (imageError) return c.json({ error: 'invalid_request', message: imageError }, 400);
      const currentImage = await c.env.DB.prepare('SELECT image_url FROM ad_posts WHERE id = ? AND tenant_id = ? LIMIT 1').bind(adId, tenantId).first<{ image_url: string }>();
      previousImage = currentImage?.image_url ?? '';
      updates.push('image_url = ?');
      values.push(parsed.data.imageUrl);
    }
    if (parsed.data.buttons !== undefined) { updates.push('buttons = ?'); values.push(JSON.stringify(parsed.data.buttons)); }
    if (parsed.data.status !== undefined) { updates.push('status = ?'); values.push(parsed.data.status); }
    if (parsed.data.name !== undefined || parsed.data.content !== undefined) {
      const current = await c.env.DB.prepare('SELECT name, content FROM ad_posts WHERE id = ? AND tenant_id = ? LIMIT 1').bind(adId, tenantId).first<{ name: string; content: string }>();
      updates.push('name = ?');
      values.push(adNameFromContent(parsed.data.content ?? current?.content ?? '', parsed.data.name ?? current?.name));
    }
    if (!updates.length) return c.json({ error: 'invalid_request', message: '没有要更新的字段' }, 400);
    updates.push('updated_at = ?');
    values.push(now(), adId, tenantId);
    await c.env.DB.prepare(`UPDATE ad_posts SET ${updates.join(', ')} WHERE id = ? AND tenant_id = ?`).bind(...values).run();
    if (previousImage && parsed.data.imageUrl && previousImage !== parsed.data.imageUrl) await deleteStoredAdImage(c.env, tenantId, previousImage);
    const row = await c.env.DB.prepare('SELECT * FROM ad_posts WHERE id = ? AND tenant_id = ? LIMIT 1').bind(adId, tenantId).first<Record<string, unknown>>();
    return c.json({ data: row ? mapAdPost(row) : null });
  });

  app.post(`${prefix}/categories/:categoryId/ads/images`, async (c) => {
    const categoryId = c.req.param('categoryId'); const tenantId = c.get('tenantId');
    const boundary = await getCategoryBoundary(c.env.DB, categoryId, tenantId);
    if (!boundary) return c.json({ error: 'not_found', message: '分类不存在或无权访问' }, 404);
    if (boundary.parent_id) return c.json({ error: 'primary_category_required', message: '广告池属于一级分类' }, 409);
    if (!c.env.ASSETS) return c.json({ error: 'media_unavailable', message: '图库不可用，请先配置 Cloudflare R2' }, 409);
    const body = await c.req.parseBody().catch(() => null);
    const uploaded = body?.file ?? body?.image;
    const file = Array.isArray(uploaded) ? uploaded[0] : uploaded;
    if (!(file instanceof File)) return c.json({ error: 'invalid_request', message: '请选择要上传的图片' }, 400);
    if (file.size <= 0 || file.size > adImageLimit) return c.json({ error: 'invalid_request', message: '图片不能超过 10MB' }, 400);
    const bytes = new Uint8Array(await file.arrayBuffer());
    if (bytes.byteLength <= 0 || bytes.byteLength > adImageLimit) return c.json({ error: 'invalid_request', message: '图片不能超过 10MB' }, 400);
    const kind = sniffAdImage(bytes);
    if (!kind) return c.json({ error: 'invalid_request', message: '只支持 JPG、PNG、WEBP、GIF' }, 400);
    const filename = `${newId('adimg')}.${kind.ext}`;
    const key = `ads/${tenantId}/${filename}`;
    await c.env.ASSETS.put(key, bytes, { httpMetadata: { contentType: kind.contentType, cacheControl: 'public, max-age=31536000' } });
    const imageUrl = storedAdImageUrl(c.env, tenantId, filename, await mediaLibraryPublicBase(c.env.DB));
    return c.json({ data: { imageUrl } }, 201);
  });

  app.get(`${prefix}/ad-images/:tenant/:filename`, async (c) => {
    const tenantId = c.get('tenantId');
    const assetTenant = decodeURIComponent(c.req.param('tenant'));
    const filename = decodeURIComponent(c.req.param('filename') ?? '').toLowerCase();
    if (assetTenant !== tenantId || !c.env.ASSETS || !adImageName.test(filename)) return c.json({ error: 'not_found', message: '图片不存在或无权访问' }, 404);
    const object = await c.env.ASSETS.get(`ads/${tenantId}/${filename}`);
    if (!object) return c.json({ error: 'not_found', message: '图片不存在或无权访问' }, 404);
    return new Response(object.body, { headers: { 'content-type': object.httpMetadata?.contentType || adImageContentType(filename), 'cache-control': 'private, max-age=3600' } });
  });

  app.delete(`${prefix}/categories/:categoryId/ads/:adId`, async (c) => {
    const categoryId = c.req.param('categoryId'); const adId = c.req.param('adId'); const tenantId = c.get('tenantId');
    const existing = await c.env.DB.prepare('SELECT image_url FROM ad_posts WHERE id = ? AND category_id = ? AND tenant_id = ? LIMIT 1').bind(adId, categoryId, tenantId).first<{ image_url: string }>();
    if (!existing) return c.json({ error: 'not_found', message: '广告帖不存在或无权访问' }, 404);
    await deleteStoredAdImage(c.env, tenantId, existing.image_url);
    const result = await c.env.DB.prepare('DELETE FROM ad_posts WHERE id = ? AND category_id = ? AND tenant_id = ?').bind(adId, categoryId, tenantId).run();
    return result.meta.changes ? c.json({ ok: true, id: adId }) : c.json({ error: 'not_found', message: '广告帖不存在或无权访问' }, 404);
  });

  app.post(`${prefix}/categories/:categoryId/ads/:adId/publish`, async (c) => {
    const categoryId = c.req.param('categoryId'); const adId = c.req.param('adId'); const tenantId = c.get('tenantId');
    const boundary = await getCategoryBoundary(c.env.DB, categoryId, tenantId);
    if (!boundary) return c.json({ error: 'not_found', message: '分类不存在或无权访问' }, 404);
    if (boundary.parent_id) return c.json({ error: 'primary_category_required', message: '广告发布属于一级分类' }, 409);
    const result = await publishAdPost(c.env, tenantId, categoryId, adId);
    const data = { sent: result.sent, failed: result.failed, truncated: result.truncated, publishedAt: result.publishedAt };
    if (!result.ok) {
      const status = result.error === '广告帖不存在或无权访问' ? 404 : 409;
      const code = result.error === '广告帖不存在或无权访问' ? 'not_found' : result.error === '请先在一级分类添加带有效 Token 的机器人' ? 'bot_required' : result.error === '还没有已收录且启用的频道，无法发布' ? 'channel_required' : 'publish_failed';
      return c.json({ error: code, message: result.error, data }, status);
    }
    return c.json({ data });
  });

  app.get(`${prefix}/categories/:categoryId/ad-cleanup`, async (c) => {
    try {
      return c.json({ data: await getChannelCleanup(c.env, c.get('tenantId'), c.req.param('categoryId') ?? '') });
    } catch (error) {
      if (error instanceof CleanupError) return c.json({ error: 'channel_cleanup_failed', message: error.message }, error.status);
      throw error;
    }
  });

  app.put(`${prefix}/categories/:categoryId/ad-cleanup`, async (c) => {
    const parsed = z.object({ mode: z.enum(['OFF', 'OBSERVE', 'DELETE']) }).safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: 'invalid_request', message: '清理模式不正确' }, 400);
    try {
      return c.json({ data: await setChannelCleanupMode(c.env, c.get('tenantId'), c.req.param('categoryId') ?? '', parsed.data.mode) });
    } catch (error) {
      if (error instanceof CleanupError) return c.json({ error: 'channel_cleanup_failed', message: error.message }, error.status);
      throw error;
    }
  });

  app.post(`${prefix}/categories/:categoryId/ad-cleanup/webhook`, async (c) => {
    try {
      return c.json({ data: await reconnectChannelCleanup(c.env, c.get('tenantId'), c.req.param('categoryId') ?? '') });
    } catch (error) {
      if (error instanceof CleanupError) return c.json({ error: 'channel_cleanup_failed', message: error.message }, error.status);
      throw error;
    }
  });

  app.put(`${prefix}/categories/:categoryId/ad-cleanup/logs`, async (c) => {
    const parsed = z.object({ retentionDays: z.number().int().min(1).max(3650) }).safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: 'invalid_request', message: '自动清理天数请填写 1 到 3650 的整数' }, 400);
    try {
      return c.json({ data: await setCleanupLogRetention(c.env, c.get('tenantId'), c.req.param('categoryId') ?? '', parsed.data.retentionDays) });
    } catch (error) {
      if (error instanceof CleanupError) return c.json({ error: 'channel_cleanup_failed', message: error.message }, error.status);
      throw error;
    }
  });

  app.delete(`${prefix}/categories/:categoryId/ad-cleanup/logs`, async (c) => {
    try {
      return c.json({ data: await clearChannelCleanupLogs(c.env, c.get('tenantId'), c.req.param('categoryId') ?? '') });
    } catch (error) {
      if (error instanceof CleanupError) return c.json({ error: 'channel_cleanup_failed', message: error.message }, error.status);
      throw error;
    }
  });

  app.post(`${prefix}/categories/:categoryId/ad-cleanup/rules`, async (c) => {
    const parsed = adBlockRuleSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: 'invalid_request', message: parsed.error.issues[0]?.message ?? '规则格式不正确' }, 400);
    try {
      return c.json({ data: await createAdBlockRule(c.env, c.get('tenantId'), c.req.param('categoryId') ?? '', parsed.data) }, 201);
    } catch (error) {
      if (error instanceof CleanupError) return c.json({ error: 'channel_cleanup_failed', message: error.message }, error.status);
      throw error;
    }
  });

  app.patch(`${prefix}/categories/:categoryId/ad-cleanup/rules/:ruleId`, async (c) => {
    const parsed = adBlockRuleSchema.partial().safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: 'invalid_request', message: parsed.error.issues[0]?.message ?? '规则格式不正确' }, 400);
    try {
      return c.json({ data: await updateAdBlockRule(c.env, c.get('tenantId'), c.req.param('categoryId') ?? '', c.req.param('ruleId') ?? '', parsed.data) });
    } catch (error) {
      if (error instanceof CleanupError) return c.json({ error: 'channel_cleanup_failed', message: error.message }, error.status);
      throw error;
    }
  });

  app.delete(`${prefix}/categories/:categoryId/ad-cleanup/rules/:ruleId`, async (c) => {
    try {
      await deleteAdBlockRule(c.env, c.get('tenantId'), c.req.param('categoryId') ?? '', c.req.param('ruleId') ?? '');
      return c.json({ ok: true, id: c.req.param('ruleId') });
    } catch (error) {
      if (error instanceof CleanupError) return c.json({ error: 'channel_cleanup_failed', message: error.message }, error.status);
      throw error;
    }
  });

  app.get(`${prefix}/categories/:categoryId/ai`, async (c) => {
    const categoryId = c.req.param('categoryId');
    const tenantId = c.get('tenantId');
    const boundary = await getCategoryBoundary(c.env.DB, categoryId, tenantId);
    if (!boundary) return c.json({ error: 'not_found', message: '分类不存在或无权访问' }, 404);
    if (!boundary.parent_id) return c.json({ error: 'secondary_category_required', message: '内容生产只属于二级分类' }, 409);
    const [titles, articles, thumbnails] = await Promise.all([
      c.env.DB.prepare(`SELECT title.*, article.id AS article_id, article.status AS article_status, article.error_message AS article_error_message
        FROM (SELECT * FROM ai_titles WHERE category_id = ? AND tenant_id = ? ORDER BY created_at DESC LIMIT 200) title
        LEFT JOIN ai_articles article ON article.title_id = title.id AND article.tenant_id = title.tenant_id
        ORDER BY title.created_at DESC`).bind(categoryId, tenantId).all<Record<string, unknown>>(),
      c.env.DB.prepare(`SELECT article.*, thumbnail.id AS thumbnail_id, thumbnail.status AS thumbnail_status,
          thumbnail.error_message AS thumbnail_error_message, thumbnail.asset_url AS thumbnail_asset_url
        FROM (SELECT * FROM ai_articles WHERE category_id = ? AND tenant_id = ? ORDER BY created_at DESC LIMIT 200) article
        LEFT JOIN ai_thumbnails thumbnail ON thumbnail.id = (
          SELECT candidate.id FROM ai_thumbnails candidate
          WHERE candidate.article_id = article.id AND candidate.tenant_id = article.tenant_id AND candidate.category_id = article.category_id
          ORDER BY COALESCE(candidate.updated_at, candidate.created_at) DESC, candidate.created_at DESC LIMIT 1
        )
        ORDER BY article.created_at DESC`).bind(categoryId, tenantId).all<Record<string, unknown>>(),
      c.env.DB.prepare('SELECT * FROM ai_thumbnails WHERE category_id = ? AND tenant_id = ? ORDER BY created_at DESC LIMIT 200').bind(categoryId, tenantId).all<Record<string, unknown>>(),
    ]);
    return c.json({ data: { titles: (titles.results ?? []).map(mapAiTitle), articles: (articles.results ?? []).map(mapAiArticle), thumbnails: (thumbnails.results ?? []).map(mapAiThumbnail) } });
  });

  app.post(`${prefix}/categories/:categoryId/ai/titles`, async (c) => {
    const categoryId = c.req.param('categoryId');
    const tenantId = c.get('tenantId');
    const boundary = await getCategoryBoundary(c.env.DB, categoryId, tenantId);
    if (!boundary) return c.json({ error: 'not_found', message: '分类不存在或无权访问' }, 404);
    if (!boundary.parent_id) return c.json({ error: 'secondary_category_required', message: '内容生产只属于二级分类' }, 409);
    const ctx = await loadPromptContext(c.env.DB, categoryId, tenantId);
    if (!ctx) return c.json({ error: 'not_found', message: '一级分类不存在或无权访问' }, 404);
    const parsed = z.object({ topic: z.string().trim().min(1).max(160), count: z.number().int().min(1).max(20), instruction: z.string().trim().max(500).optional(), fullPipeline: z.boolean().optional().default(false) }).safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: 'invalid_request', message: '请输入主题并设置 1-20 个标题', details: parsed.error.flatten() }, 400);
    if (topicLooksLikeUrl(parsed.data.topic)) return c.json({ error: 'invalid_request', message: '选题不能是网址' }, 400);
    const recent = await c.env.DB.prepare('SELECT COUNT(*) AS total FROM ai_titles WHERE tenant_id = ? AND category_id = ? AND created_at >= ?')
      .bind(tenantId, categoryId, new Date(Date.now() - 10 * 60 * 1000).toISOString()).first<{ total: number }>();
    if (Number(recent?.total ?? 0) + parsed.data.count > 20) return c.json({ error: 'title_rate_limited', message: '这个分类 10 分钟内最多新增 20 个标题，请稍后再试' }, 429);
    try { await ensureTenantAiReady(c.env, tenantId, 'TEXT'); } catch (error) { return c.json({ error: 'ai_not_configured', message: errorText(error, 'AI 配置不可用') }, 409); }
    const { topic, count, instruction, fullPipeline } = parsed.data; const timestamp = now(); const statements: PreparedStatement[] = [];
    const titles: Array<Record<string, unknown>> = [];
    const titleIds: string[] = [];
    for (let index = 0; index < count; index += 1) {
      const id = newId('title');
      const title = `排队中 · ${topic}`;
      statements.push(c.env.DB.prepare("INSERT INTO ai_titles (id, tenant_id, category_id, topic, title, instruction, status, auto_pipeline, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 'QUEUED', ?, ?, ?)").bind(id, tenantId, categoryId, topic, title, instruction ?? null, fullPipeline ? 1 : 0, timestamp, timestamp));
      titles.push({ id, category_id: categoryId, topic, title, status: 'QUEUED', created_at: timestamp });
      titleIds.push(id);
    }
    await c.env.DB.batch(statements);
    await enqueueProductionJobs(c.env, c.executionCtx, titleIds.map((titleId): TitleJob => ({ type: 'title', tenantId, categoryId, titleId })));
    return c.json({ data: titles.map(mapAiTitle), queued: titles.length }, 202);
  });

  app.post(`${prefix}/categories/:categoryId/ai/articles`, async (c) => {
    const categoryId = c.req.param('categoryId'); const tenantId = c.get('tenantId');
    const boundary = await getCategoryBoundary(c.env.DB, categoryId, tenantId);
    if (!boundary) return c.json({ error: 'not_found', message: '分类不存在或无权访问' }, 404);
    if (!boundary.parent_id) return c.json({ error: 'secondary_category_required', message: '内容生产只属于二级分类' }, 409);
    const parsed = z.object({ titleIds: z.array(z.string().min(1)).min(1).max(20) }).safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: 'invalid_request', message: '请选择 1-20 个分类标题', details: parsed.error.flatten() }, 400);
    try { await ensureTenantAiReady(c.env, tenantId, 'TEXT'); } catch (error) { return c.json({ error: 'ai_not_configured', message: errorText(error, 'AI 配置不可用') }, 409); }
    const ids = [...new Set(parsed.data.titleIds)]; const placeholders = ids.map(() => '?').join(',');
    const result = await c.env.DB.prepare(`SELECT * FROM ai_titles WHERE id IN (${placeholders}) AND category_id = ? AND tenant_id = ?`).bind(...ids, categoryId, tenantId).all<Record<string, unknown>>();
    if ((result.results ?? []).length !== ids.length) return c.json({ error: 'category_boundary_violation', message: '标题不存在或不属于当前分类' }, 409);
    const readyTitles = (result.results ?? []).filter((row) => String(row.status) === 'COMPLETED');
    if (!readyTitles.length) return c.json({ error: 'titles_not_ready', message: '请等待标题生成完成后再生成内容' }, 409);
    const readyIds = readyTitles.map((row) => String(row.id));
    const readyPlaceholders = readyIds.map(() => '?').join(',');
    const existing = await c.env.DB.prepare(`SELECT id, title_id, status FROM ai_articles WHERE title_id IN (${readyPlaceholders}) AND tenant_id = ? ORDER BY created_at DESC`).bind(...readyIds, tenantId).all<{ id: string; title_id: string; status: string }>();
    const latest = new Map<string, { id: string; status: string }>();
    for (const row of existing.results ?? []) {
      if (!latest.has(row.title_id)) latest.set(row.title_id, { id: row.id, status: row.status });
    }
    const timestamp = now(); const statements: PreparedStatement[] = []; const articles: Array<Record<string, unknown>> = [];
    const jobs: ArticleJob[] = [];
    for (const titleRow of readyTitles) {
      const titleId = String(titleRow.id);
      const current = latest.get(titleId);
      if (current?.status === 'COMPLETED' || current?.status === 'RUNNING' || current?.status === 'QUEUED') continue;
      const title = String(titleRow.title);
      if (current?.status === 'FAILED') {
        statements.push(c.env.DB.prepare("UPDATE ai_articles SET status = 'QUEUED', ai_key_id = NULL, content = '', error_message = NULL, started_at = NULL, finished_at = NULL, updated_at = ? WHERE id = ? AND tenant_id = ? AND status = 'FAILED'").bind(timestamp, current.id, tenantId));
        articles.push({ id: current.id, category_id: categoryId, title_id: titleId, title, content: '', status: 'QUEUED', created_at: timestamp });
        jobs.push({ type: 'article', tenantId, articleId: current.id });
        continue;
      }
      const id = newId('article');
      statements.push(c.env.DB.prepare("INSERT INTO ai_articles (id, tenant_id, category_id, title_id, title, content, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, '', 'QUEUED', ?, ?)").bind(id, tenantId, categoryId, titleId, title, timestamp, timestamp));
      articles.push({ id, category_id: categoryId, title_id: titleId, title, content: '', status: 'QUEUED', created_at: timestamp });
      jobs.push({ type: 'article', tenantId, articleId: id });
    }
    if (statements.length) await c.env.DB.batch(statements);
    await enqueueProductionJobs(c.env, c.executionCtx, jobs);
    if (!jobs.length) return c.json({ data: [], message: '没有需要生成的内容' });
    return c.json({ data: articles.map(mapAiArticle), queued: jobs.length }, 202);
  });

  app.post(`${prefix}/categories/:categoryId/ai/thumbnails`, async (c) => {
    const categoryId = c.req.param('categoryId'); const tenantId = c.get('tenantId');
    const boundary = await getCategoryBoundary(c.env.DB, categoryId, tenantId);
    if (!boundary) return c.json({ error: 'not_found', message: '分类不存在或无权访问' }, 404);
    if (!boundary.parent_id) return c.json({ error: 'secondary_category_required', message: '内容生产只属于二级分类' }, 409);
    const parsed = z.object({ articleIds: z.array(z.string().min(1)).min(1).max(20) }).safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: 'invalid_request', message: '请选择 1-20 篇内容', details: parsed.error.flatten() }, 400);
    try { await ensureTenantAiReady(c.env, tenantId, 'IMAGE'); } catch (error) { return c.json({ error: 'ai_not_configured', message: errorText(error, 'AI 配置不可用') }, 409); }
    const ids = [...new Set(parsed.data.articleIds)]; const placeholders = ids.map(() => '?').join(',');
    const result = await c.env.DB.prepare(`SELECT * FROM ai_articles WHERE id IN (${placeholders}) AND category_id = ? AND tenant_id = ? AND status = 'COMPLETED'`).bind(...ids, categoryId, tenantId).all<Record<string, unknown>>();
    if ((result.results ?? []).length !== ids.length) return c.json({ error: 'category_boundary_violation', message: '内容不存在、未完成或不属于当前分类' }, 409);
    const existing = await c.env.DB.prepare(`SELECT id, article_id, status, provider_task_id, provider_status FROM ai_thumbnails WHERE article_id IN (${placeholders}) AND tenant_id = ? ORDER BY created_at DESC`).bind(...ids, tenantId).all<{ id: string; article_id: string; status: string; provider_task_id: string | null; provider_status: string | null }>();
    const latest = new Map<string, { id: string; status: string; providerTaskId: string | null; providerStatus: string | null }>();
    for (const row of existing.results ?? []) {
      if (!latest.has(row.article_id)) latest.set(row.article_id, { id: row.id, status: row.status, providerTaskId: row.provider_task_id, providerStatus: row.provider_status });
    }
    const timestamp = now();
    const statements: PreparedStatement[] = [];
    const thumbnails: Array<Record<string, unknown>> = [];
    const jobs: ProductionJob[] = [];
    for (const articleRow of result.results ?? []) {
      const articleId = String(articleRow.id);
      const current = latest.get(articleId);
      if (current?.status === 'COMPLETED' || current?.status === 'QUEUED' || current?.status === 'RUNNING') continue;
      const articleTitle = String(articleRow.title);
      const prompt = `为文章《${articleTitle}》生成 Telegram 频道封面缩略图`;
      if (current?.status === 'FAILED') {
        statements.push(c.env.DB.prepare("UPDATE ai_thumbnails SET status = 'QUEUED', ai_key_id = NULL, prompt = ?, asset_url = '', error_message = NULL, started_at = NULL, finished_at = NULL, provider_task_id = NULL, provider_request_id = NULL, provider_status = NULL, provider_submitted_at = NULL, provider_base_url = NULL, provider_model = NULL, provider_protocol = NULL, poll_count = 0, next_poll_at = NULL, updated_at = ? WHERE id = ? AND tenant_id = ? AND status = 'FAILED'").bind(prompt, timestamp, current.id, tenantId));
        thumbnails.push({ id: current.id, category_id: categoryId, article_id: articleId, article_title: articleTitle, prompt, asset_url: '', status: 'QUEUED', created_at: timestamp });
        jobs.push({ type: 'thumbnail', tenantId, thumbnailId: current.id });
        continue;
      }
      const id = newId('thumb');
      statements.push(c.env.DB.prepare("INSERT INTO ai_thumbnails (id, tenant_id, category_id, article_id, article_title, prompt, asset_url, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, '', 'QUEUED', ?, ?)").bind(id, tenantId, categoryId, articleId, articleTitle, prompt, timestamp, timestamp));
      thumbnails.push({ id, category_id: categoryId, article_id: articleId, article_title: articleTitle, prompt, asset_url: '', status: 'QUEUED', created_at: timestamp });
      jobs.push({ type: 'thumbnail', tenantId, thumbnailId: id });
    }
    if (statements.length) await c.env.DB.batch(statements);
    await enqueueProductionJobs(c.env, c.executionCtx, jobs);
    if (!jobs.length) return c.json({ data: [], message: '没有需要生成的配图' });
    return c.json({ data: thumbnails.map(mapAiThumbnail) }, 202);
  });

  app.post(`${prefix}/categories/:categoryId/ai/titles/:titleId/retry`, async (c) => {
    const categoryId = c.req.param('categoryId'); const titleId = c.req.param('titleId'); const tenantId = c.get('tenantId');
    const row = await c.env.DB.prepare("SELECT id FROM ai_titles WHERE id = ? AND category_id = ? AND tenant_id = ? AND status = 'FAILED' LIMIT 1").bind(titleId, categoryId, tenantId).first();
    if (!row) return c.json({ error: 'not_retryable', message: '标题不存在、无权访问或当前不是失败状态' }, 409);
    try { await ensureTenantAiReady(c.env, tenantId, 'TEXT'); } catch (error) { return c.json({ error: 'ai_not_configured', message: errorText(error, 'AI 配置不可用') }, 409); }
    const timestamp = now();
    await c.env.DB.prepare("UPDATE ai_titles SET status = 'QUEUED', ai_key_id = NULL, error_message = NULL, started_at = NULL, finished_at = NULL, updated_at = ? WHERE id = ? AND tenant_id = ? AND status = 'FAILED'").bind(timestamp, titleId, tenantId).run();
    await enqueueProductionJobs(c.env, c.executionCtx, [{ type: 'title', tenantId, categoryId, titleId }]);
    const next = await c.env.DB.prepare('SELECT * FROM ai_titles WHERE id = ? AND tenant_id = ? LIMIT 1').bind(titleId, tenantId).first<Record<string, unknown>>();
    return c.json({ data: next ? mapAiTitle(next) : null }, 202);
  });

  app.get(`${prefix}/assets/:tenant/:filename`, async (c) => {
    const tenantId = c.get('tenantId');
    const assetTenant = decodeURIComponent(c.req.param('tenant'));
    const filename = decodeURIComponent(c.req.param('filename') ?? '');
    const id = filename.replace(/\.png$/i, '');
    if (assetTenant !== tenantId || !c.env.ASSETS || !id) return c.json({ error: 'not_found', message: '资源不存在或无权访问' }, 404);
    const object = await c.env.ASSETS.get(`thumbnails/${tenantId}/${id}.png`);
    if (!object) return c.json({ error: 'not_found', message: '缩略图不存在' }, 404);
    return new Response(object.body, { headers: { 'content-type': object.httpMetadata?.contentType ?? 'image/png', 'cache-control': 'private, max-age=3600' } });
  });

  app.post(`${prefix}/categories/:categoryId/channels/:channelId/admins`, async (c) => {
    const categoryId = c.req.param('categoryId') ?? ''; const channelId = c.req.param('channelId') ?? ''; const tenantId = c.get('tenantId');
    const parsed = promoteChannelAdminSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: 'invalid_request', message: parsed.error.issues[0]?.message ?? '管理员信息格式不正确', details: parsed.error.flatten() }, 400);
    const boundary = await getCategoryBoundary(c.env.DB, categoryId, tenantId);
    if (!boundary) return c.json({ error: 'not_found', message: '分类不存在或无权访问' }, 404);
    if (!boundary.parent_id) return c.json({ error: 'category_level_mismatch', message: '频道只属于二级分类' }, 409);
    const channel = await c.env.DB.prepare('SELECT id, name, chat_id FROM channels WHERE id = ? AND category_id = ? AND tenant_id = ? LIMIT 1').bind(channelId, categoryId, tenantId).first<{ id: string; name: string; chat_id: string }>();
    if (!channel) return c.json({ error: 'not_found', message: '频道不存在或不属于当前分类' }, 404);
    const bot = await c.env.DB.prepare("SELECT token_ciphertext FROM bots WHERE category_id = ? AND tenant_id = ? AND status = 'ACTIVE' AND token_ciphertext IS NOT NULL AND token_ciphertext <> '' ORDER BY updated_at DESC LIMIT 1").bind(boundary.parent_id, tenantId).first<{ token_ciphertext: string }>();
    if (!bot) return c.json({ error: 'bot_required', message: '请先在一级分类启用带有效 Token 的机器人' }, 409);
    try {
      await promoteTelegramChannelAdmin(bot.token_ciphertext, channel.chat_id, Number(parsed.data.userId), parsed.data.permissions);
    } catch (error) {
      return c.json({ error: 'channel_admin_promotion_failed', message: `添加管理员失败：${error instanceof Error ? error.message : 'Telegram 调用失败'}` }, 409);
    }
    return c.json({ data: { channelId: channel.id, channelName: channel.name, userId: parsed.data.userId, permissions: parsed.data.permissions, promotedAt: now() } });
  });

  for (const type of Object.keys(resourceTable) as ResourceType[]) {
    const path = `${prefix}/categories/:categoryId/${type}`;
    app.get(path, async (c) => {
      const categoryId = c.req.param('categoryId') ?? ''; const tenantId = c.get('tenantId');
      const boundary = await getCategoryBoundary(c.env.DB, categoryId, tenantId);
      if (!boundary) return c.json({ error: 'not_found', message: '分类不存在或无权访问' }, 404);
      if (type === 'channels' ? !boundary.parent_id : Boolean(boundary.parent_id)) return c.json({ error: 'category_level_mismatch', message: type === 'channels' ? '频道只属于二级分类' : '该资源只属于一级分类' }, 409);
      return c.json({ data: await listResources(c.env.DB, categoryId, tenantId, type) });
    });
    app.post(path, async (c) => {
      const categoryId = c.req.param('categoryId') ?? ''; const tenantId = c.get('tenantId');
      const categoryBoundary = await getCategoryBoundary(c.env.DB, categoryId, tenantId);
      if (!categoryBoundary) return c.json({ error: 'not_found', message: '分类不存在或无权访问' }, 404);
      if (type === 'channels' ? !categoryBoundary.parent_id : Boolean(categoryBoundary.parent_id)) return c.json({ error: 'category_level_mismatch', message: type === 'channels' ? '频道只能添加到二级分类' : '机器人和按钮模板只能添加到一级分类' }, 409);
      const parsed = resourceSchemas[type].safeParse(await c.req.json().catch(() => null));
      if (!parsed.success) return c.json({ error: 'invalid_request', message: `${type} 字段格式不正确`, details: parsed.error.flatten() }, 400);
      const input = parsed.data as Record<string, any>; const id = newId(type === 'button-templates' ? 'tpl' : type.slice(0, -1)); const timestamp = now(); const table = resourceTable[type];
      if (type === 'bots') {
        if (!input.token) return c.json({ error: 'bot_token_required', message: '请输入 Bot Token，系统会连接 Telegram 自动验证机器人' }, 400);
        try {
          const verified = await verifyTelegramBot(String(input.token));
          input.username = verified.username;
          input.status = input.status === 'INACTIVE' ? 'INACTIVE' : 'ACTIVE';
        } catch (error) {
          return c.json({ error: 'bot_verification_failed', message: `机器人验证失败：${error instanceof Error ? error.message : '未知错误'}` }, 409);
        }
      }
      if (type === 'channels') {
        const bot = await c.env.DB.prepare("SELECT id, token_ciphertext FROM bots WHERE category_id = ? AND tenant_id = ? AND token_ciphertext IS NOT NULL AND token_ciphertext <> '' ORDER BY status = 'ACTIVE' DESC, updated_at DESC LIMIT 1").bind(categoryBoundary.parent_id, tenantId).first<{ id: string; token_ciphertext: string }>();
        if (!bot) return c.json({ error: 'bot_required', message: '请先在当前分类添加带有效 Token 的机器人' }, 409);
        try {
          const verified = await verifyBotChannelAdmin(bot.token_ciphertext, String(input.chatId), input.username ? String(input.username) : null);
          input.chatId = verified.chatId; input.username = verified.username;
        }
        catch (error) { return c.json({ error: 'bot_not_channel_admin', message: `频道校验失败：${error instanceof Error ? error.message : '未知错误'}` }, 409); }
        const bound = await findBoundChannel(c.env.DB, tenantId, String(input.chatId));
        if (bound) return c.json({ error: 'channel_already_bound', message: channelBoundMessage(bound.category_name) }, 409);
        await c.env.DB.prepare("UPDATE bots SET status = 'ACTIVE', updated_at = ? WHERE id = ? AND tenant_id = ?").bind(timestamp, bot.id, tenantId).run();
      }
      if (type === 'button-templates') {
        const buttons = input.buttons as Array<{ label: string; url: string; sortOrder?: number }>;
        await c.env.DB.batch([
          c.env.DB.prepare("INSERT INTO button_templates (id, category_id, tenant_id, name, description, status, silent, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)").bind(id, categoryId, tenantId, input.name, input.description ?? null, input.status ?? 'ACTIVE', sqliteFlag(input.silent), timestamp, timestamp),
          ...buttons.map((button, index) => c.env.DB.prepare('INSERT INTO template_buttons (id, template_id, tenant_id, category_id, label, url, sort_order, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)').bind(newId('tplbtn'), id, tenantId, categoryId, button.label, button.url, button.sortOrder ?? index, timestamp, timestamp)),
        ]);
        const resources = await listResources(c.env.DB, categoryId, tenantId, type);
        return c.json({ data: resources.find((item) => String((item as { id: string }).id) === id) ?? null }, 201);
      }
      const fields = type === 'bots' ? ['name', 'username', 'token_hint', 'token_ciphertext', 'status', 'created_at', 'updated_at'] : type === 'buttons' ? ['name', 'label', 'url', 'sort_order', 'status', 'created_at', 'updated_at'] : type === 'channels' ? ['name', 'username', 'chat_id', 'account_key', 'is_collected', 'status', 'created_at', 'updated_at'] : ['name', 'description', 'buttons_json', 'status', 'created_at', 'updated_at'];
      const values: unknown[] = type === 'bots' ? [input.name, input.username ?? null, `••••••:${String(input.token).slice(-4)}`, input.token, input.status, timestamp, timestamp] : type === 'buttons' ? [input.name, input.label, input.url, input.sortOrder ?? 0, input.status ?? 'ACTIVE', timestamp, timestamp] : type === 'channels' ? [input.name, input.username ?? null, input.chatId, input.accountKey || null, sqliteFlag(input.isCollected), input.status ?? 'PENDING', timestamp, timestamp] : [input.name, input.description ?? null, JSON.stringify(input.buttons), input.status ?? 'ACTIVE', timestamp, timestamp];
      try {
        await c.env.DB.prepare(`INSERT INTO ${table} (id, category_id, tenant_id, ${fields.join(', ')}) VALUES (?, ?, ?, ${fields.map(() => '?').join(', ')})`).bind(id, categoryId, tenantId, ...values).run();
      } catch (error) {
        if (type === 'channels' && isChannelUniqueError(error)) {
          const bound = await findBoundChannel(c.env.DB, tenantId, String(input.chatId));
          return c.json({ error: 'channel_already_bound', message: bound ? channelBoundMessage(bound.category_name) : '该频道已绑定' }, 409);
        }
        throw error;
      }
      if (type === 'bots') await syncBotWebhook(c.env, id, tenantId).catch((error) => console.error(JSON.stringify({ event: 'bot_webhook_sync_failed', message: error instanceof Error ? error.message : String(error) })));
      const row = await c.env.DB.prepare(`SELECT * FROM ${table} WHERE id = ? AND category_id = ? AND tenant_id = ?`).bind(id, categoryId, tenantId).first<Record<string, unknown>>();
      return c.json({ data: row ? mapResource(type, row) : null }, 201);
    });
    app.patch(`${path}/:id`, async (c) => {
      const categoryId = c.req.param('categoryId') ?? ''; const resourceId = c.req.param('id') ?? ''; const tenantId = c.get('tenantId'); const table = resourceTable[type];
      const boundary = await getCategoryBoundary(c.env.DB, categoryId, tenantId);
      if (!boundary) return c.json({ error: 'not_found', message: '分类不存在或无权访问' }, 404);
      if (type === 'channels' ? !boundary.parent_id : Boolean(boundary.parent_id)) return c.json({ error: 'category_level_mismatch', message: type === 'channels' ? '频道只属于二级分类' : '该资源只属于一级分类' }, 409);
      const current = await c.env.DB.prepare(`SELECT * FROM ${table} WHERE id = ? AND category_id = ? AND tenant_id = ? LIMIT 1`).bind(resourceId, categoryId, tenantId).first<Record<string, unknown>>();
      if (!current) return c.json({ error: 'not_found', message: '资源不存在或不属于当前分类' }, 404);
      const parsed = resourceSchemas[type].partial().safeParse(await c.req.json().catch(() => null));
      if (!parsed.success) return c.json({ error: 'invalid_request', message: `${type} 字段格式不正确`, details: parsed.error.flatten() }, 400);
      const input = parsed.data as Record<string, any>; const updates: string[] = []; const values: unknown[] = [];
      if (type === 'button-templates' && input.buttons !== undefined) {
        const buttons = input.buttons as Array<{ label: string; url: string; sortOrder?: number }>;
        const timestamp = now();
        await c.env.DB.batch([
          c.env.DB.prepare('UPDATE button_templates SET name = COALESCE(?, name), description = ?, status = COALESCE(?, status), silent = COALESCE(?, silent), updated_at = ? WHERE id = ? AND category_id = ? AND tenant_id = ?').bind(input.name ?? null, input.description ?? null, input.status ?? null, input.silent === undefined ? null : sqliteFlag(input.silent), timestamp, resourceId, categoryId, tenantId),
          c.env.DB.prepare('DELETE FROM template_buttons WHERE template_id = ? AND tenant_id = ?').bind(resourceId, tenantId),
          ...buttons.map((button, index) => c.env.DB.prepare('INSERT INTO template_buttons (id, template_id, tenant_id, category_id, label, url, sort_order, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)').bind(newId('tplbtn'), resourceId, tenantId, categoryId, button.label, button.url, button.sortOrder ?? index, timestamp, timestamp)),
        ]);
        const resources = await listResources(c.env.DB, categoryId, tenantId, type);
        return c.json({ data: resources.find((item) => String((item as { id: string }).id) === resourceId) ?? null });
      }
      const add = (key: string, column: string, value: unknown) => { if (value !== undefined) { updates.push(`${column} = ?`); values.push(value); } };
      if (type === 'bots') {
        const token = input.token || current.token_ciphertext;
        if (!token) return c.json({ error: 'bot_token_required', message: '请输入 Bot Token，系统会连接 Telegram 自动验证机器人' }, 400);
        try {
          const verified = await verifyTelegramBot(String(token));
          input.username = verified.username;
          input.status = input.status === 'INACTIVE' ? 'INACTIVE' : 'ACTIVE';
          if (input.token) {
            add('token_hint', 'token_hint', `••••••:${String(input.token).slice(-4)}`);
            add('token_ciphertext', 'token_ciphertext', input.token);
          }
        } catch (error) {
          return c.json({ error: 'bot_verification_failed', message: `机器人验证失败：${error instanceof Error ? error.message : '未知错误'}` }, 409);
        }
      }
      if (type === 'channels' && (input.chatId !== undefined || input.username !== undefined)) {
        const bot = await c.env.DB.prepare("SELECT id, token_ciphertext FROM bots WHERE category_id = ? AND tenant_id = ? AND token_ciphertext IS NOT NULL AND token_ciphertext <> '' ORDER BY status = 'ACTIVE' DESC, updated_at DESC LIMIT 1").bind(boundary.parent_id, tenantId).first<{ id: string; token_ciphertext: string }>();
        if (!bot) return c.json({ error: 'bot_required', message: '请先在当前分类添加带有效 Token 的机器人' }, 409);
        try {
          const verified = await verifyBotChannelAdmin(
            bot.token_ciphertext,
            String(input.chatId ?? current.chat_id),
            input.username !== undefined ? (input.username ? String(input.username) : null) : (current.username ? String(current.username) : null),
          );
          input.chatId = verified.chatId;
          input.username = verified.username;
        } catch (error) {
          return c.json({ error: 'bot_not_channel_admin', message: `频道校验失败：${error instanceof Error ? error.message : '未知错误'}` }, 409);
        }
        const bound = await findBoundChannel(c.env.DB, tenantId, String(input.chatId), resourceId);
        if (bound) return c.json({ error: 'channel_already_bound', message: channelBoundMessage(bound.category_name) }, 409);
      }
      if (type === 'channels' && input.isCollected === false) {
        input.adCleanupEnabled = false;
        input.replacePreviousPush = false;
        input.pushTtlMinutes = null;
      } else if (type === 'channels' && (input.replacePreviousPush === true || typeof input.pushTtlMinutes === 'number')) {
        const collected = input.isCollected !== undefined ? Boolean(input.isCollected) : Number(current.is_collected) === 1;
        if (!collected) return c.json({ error: 'channel_not_collected', message: '请先收录该频道，再设置推送删除' }, 409);
        if (String(input.status ?? current.status) !== 'ACTIVE') return c.json({ error: 'channel_inactive', message: '请先启用该频道，再设置推送删除' }, 409);
        const deletionBot = await c.env.DB.prepare("SELECT token_ciphertext FROM bots WHERE category_id = ? AND tenant_id = ? AND status = 'ACTIVE' AND token_ciphertext IS NOT NULL AND token_ciphertext <> '' ORDER BY updated_at DESC LIMIT 1").bind(boundary.parent_id, tenantId).first<{ token_ciphertext: string }>();
        if (!deletionBot) return c.json({ error: 'bot_required', message: '请先在一级分类启用带有效 Token 的机器人' }, 409);
        try {
          await assertBotCanDeleteChannelMessages(deletionBot.token_ciphertext, String(input.chatId ?? current.chat_id));
        } catch (error) {
          return c.json({ error: 'channel_cleanup_permission', message: error instanceof Error ? error.message : '机器人没有删除消息权限' }, error instanceof CleanupError ? error.status : 409);
        }
      }
      if (type === 'channels' && input.adCleanupEnabled === true) {
        const collected = input.isCollected !== undefined ? Boolean(input.isCollected) : Number(current.is_collected) === 1;
        if (!collected) return c.json({ error: 'channel_not_collected', message: '请先收录该频道，再开启广告清理' }, 409);
        if (String(input.status ?? current.status) !== 'ACTIVE') return c.json({ error: 'channel_inactive', message: '请先启用该频道，再开启广告清理' }, 409);
        const cleanupBot = await c.env.DB.prepare("SELECT token_ciphertext FROM bots WHERE category_id = ? AND tenant_id = ? AND status = 'ACTIVE' AND token_ciphertext IS NOT NULL AND token_ciphertext <> '' ORDER BY updated_at DESC LIMIT 1").bind(boundary.parent_id, tenantId).first<{ token_ciphertext: string }>();
        if (!cleanupBot) return c.json({ error: 'bot_required', message: '请先在一级分类启用带有效 Token 的机器人' }, 409);
        try {
          await assertBotCanDeleteChannelMessages(cleanupBot.token_ciphertext, String(input.chatId ?? current.chat_id));
        } catch (error) {
          return c.json({ error: 'channel_cleanup_permission', message: error instanceof Error ? error.message : '机器人没有删除消息权限' }, error instanceof CleanupError ? error.status : 409);
        }
        if (boundary.parent_id) await syncParentWebhooks(c.env, tenantId, boundary.parent_id).catch(() => undefined);
      }
      add('name', 'name', input.name); add('status', 'status', input.status); if (type === 'bots') { add('username', 'username', input.username); } else if (type === 'buttons') { add('label', 'label', input.label); add('url', 'url', input.url); add('sortOrder', 'sort_order', input.sortOrder); } else if (type === 'channels') { add('username', 'username', input.username); add('chatId', 'chat_id', input.chatId); if (input.accountKey !== undefined) add('accountKey', 'account_key', input.accountKey || null); if (input.isCollected !== undefined) add('isCollected', 'is_collected', sqliteFlag(input.isCollected)); if (input.adCleanupEnabled !== undefined) add('adCleanupEnabled', 'ad_cleanup_enabled', sqliteFlag(input.adCleanupEnabled)); if (input.replacePreviousPush !== undefined) add('replacePreviousPush', 'replace_previous_push', sqliteFlag(input.replacePreviousPush)); if (input.pushTtlMinutes !== undefined) add('pushTtlMinutes', 'push_ttl_minutes', input.pushTtlMinutes); } else { add('description', 'description', input.description ?? null); if (input.silent !== undefined) add('silent', 'silent', sqliteFlag(input.silent)); if (input.buttons !== undefined) add('buttons', 'buttons_json', JSON.stringify(input.buttons)); }
      if (updates.length) {
        updates.push('updated_at = ?');
        values.push(now(), resourceId, categoryId, tenantId);
        try {
          await c.env.DB.prepare(`UPDATE ${table} SET ${updates.join(', ')} WHERE id = ? AND category_id = ? AND tenant_id = ?`).bind(...values).run();
        } catch (error) {
          if (type === 'channels' && isChannelUniqueError(error)) {
            const bound = await findBoundChannel(c.env.DB, tenantId, String(input.chatId ?? current.chat_id), resourceId);
            return c.json({ error: 'channel_already_bound', message: bound ? channelBoundMessage(bound.category_name) : '该频道已绑定' }, 409);
          }
          throw error;
        }
      }
      if (type === 'bots') await syncBotWebhook(c.env, resourceId, tenantId).catch((error) => console.error(JSON.stringify({ event: 'bot_webhook_sync_failed', message: error instanceof Error ? error.message : String(error) })));
      const row = await c.env.DB.prepare(`SELECT * FROM ${table} WHERE id = ? AND category_id = ? AND tenant_id = ?`).bind(resourceId, categoryId, tenantId).first<Record<string, unknown>>();
      return c.json({ data: row ? mapResource(type, row) : null });
    });
    app.delete(`${path}/:id`, async (c) => {
      const categoryId = c.req.param('categoryId') ?? ''; const resourceId = c.req.param('id') ?? ''; const tenantId = c.get('tenantId'); const table = resourceTable[type];
      const boundary = await getCategoryBoundary(c.env.DB, categoryId, tenantId);
      if (!boundary) return c.json({ error: 'not_found', message: '分类不存在或无权访问' }, 404);
      if (type === 'channels' ? !boundary.parent_id : Boolean(boundary.parent_id)) return c.json({ error: 'category_level_mismatch', message: type === 'channels' ? '频道只属于二级分类' : '该资源只属于一级分类' }, 409);
      if (type === 'bots') await clearBotWebhook(c.env, resourceId, tenantId).catch(() => undefined);
      const result = await c.env.DB.prepare(`DELETE FROM ${table} WHERE id = ? AND category_id = ? AND tenant_id = ?`).bind(resourceId, categoryId, tenantId).run();
      return result.meta.changes ? c.json({ ok: true, id: resourceId }) : c.json({ error: 'not_found', message: '资源不存在或不属于当前分类' }, 404);
    });
  }
}

registerApi('/api');
registerApi('/api/v1');

app.get('/health', (c) => c.json({ ok: true, service: 'tg-channel-api' }));

app.post('/api/telegram/webhook/:botId', async (c) => {
  const update = await c.req.json().catch(() => null);
  return handleTelegramWebhook(c.env, c.req.param('botId') ?? '', c.req.header('x-telegram-bot-api-secret-token'), update);
});

export async function runServerScheduledTasks(env: Env) {
  await recoverStaleTextJobs(env);
  await recoverPendingThumbnailPolls(env);
  await drainDuePublishes(env);
  await drainDueAdPublishes(env);
  await drainDuePushDeletions(env);
  await drainPendingChannelCleanups(env);
}

export { app };
