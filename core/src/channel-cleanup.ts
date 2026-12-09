import type { Database } from './platform.ts';

export const ownedPostMarker = '\u2063';

export interface CleanupEnv {
  DB: Database;
  publicBaseUrl?: string;
}

export type AdCleanupMode = 'OFF' | 'OBSERVE' | 'DELETE';
export type AdBlockMatchType = 'BUTTON_URL' | 'KEYWORD' | 'AUTHOR_SIGNATURE' | 'FULL_TEXT';
type CleanupAction = 'OBSERVED' | 'DELETED' | 'FAILED' | 'PENDING';

export class CleanupError extends Error {
  constructor(message: string, readonly status: 400 | 404 | 409 = 400) {
    super(message);
  }
}

type CleanupRule = { id: string; match_type: AdBlockMatchType; pattern: string; enabled: number };
type ArmedChannel = {
  id: string;
  name: string;
  category_id: string;
  chat_id: string;
  ad_cleanup_mode: AdCleanupMode;
  parent_id: string;
};
type IncomingEntity = { type?: string; offset?: number; length?: number; url?: string };
type IncomingMessage = {
  message_id?: number;
  media_group_id?: string;
  text?: string;
  caption?: string;
  author_signature?: string;
  chat?: { id?: number };
  reply_markup?: { inline_keyboard?: Array<Array<{ url?: string }>> };
  entities?: IncomingEntity[];
  caption_entities?: IncomingEntity[];
};
type TelegramBody = {
  ok: boolean;
  description?: string;
  error_code?: number;
  parameters?: { retry_after?: number };
  result?: { id?: number; message_id?: number; url?: string; status?: string; can_delete_messages?: boolean };
};

const matchLabels: Record<AdBlockMatchType, string> = {
  BUTTON_URL: '按钮链接',
  KEYWORD: '关键词',
  AUTHOR_SIGNATURE: '署名',
  FULL_TEXT: '整段文本',
};

function now() { return new Date().toISOString(); }
function newId(prefix: string) { return `${prefix}_${crypto.randomUUID().replaceAll('-', '')}`; }
function webhookSecret() {
  const bytes = new Uint8Array(24);
  crypto.getRandomValues(bytes);
  return [...bytes].map((item) => item.toString(16).padStart(2, '0')).join('');
}
function publicBase(env: CleanupEnv) {
  return env.publicBaseUrl?.trim().replace(/\/+$/, '') ?? '';
}
function webhookUrl(env: CleanupEnv, botId: string) {
  return `${publicBase(env)}/api/telegram/webhook/${botId}`;
}
function json(status: number, body: unknown) {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}
function snippetOf(value: string) {
  const compact = value.replace(/\s+/g, ' ').trim();
  return compact ? compact.slice(0, 160) : null;
}
function ruleReason(rule: CleanupRule) {
  return `命中${matchLabels[rule.match_type] ?? '规则'}：${rule.pattern}`.slice(0, 300);
}

const defaultLogRetentionDays = 30;
const maxLogRetentionDays = 3650;

function retentionDays(value: unknown) {
  const days = Number(value);
  if (!Number.isInteger(days) || days < 1 || days > maxLogRetentionDays) return defaultLogRetentionDays;
  return days;
}

function requireRetentionDays(value: number) {
  if (!Number.isInteger(value) || value < 1 || value > maxLogRetentionDays) {
    throw new CleanupError(`自动清理天数请填写 1 到 ${maxLogRetentionDays} 的整数`, 400);
  }
  return value;
}

const cleanupRetryLimit = 8;
const cleanupRetryDelaysMs = [60_000, 5 * 60_000, 15 * 60_000, 30 * 60_000, 60 * 60_000, 2 * 60 * 60_000, 6 * 60 * 60_000, 12 * 60 * 60_000];
const retryableFailurePattern = /fetch failed|timeout|timed out|aborted|network|econn|enetunreach|eai_again|etimedout|socket|没有可用的机器人/i;

function baseCleanupReason(reason: string) {
  const parts = reason.split('：');
  if (parts.length < 2) return reason;
  const tail = parts[parts.length - 1] ?? '';
  if (!retryableFailurePattern.test(tail) && tail !== '删除失败') return reason;
  return parts.slice(0, -1).join('：');
}

function retryableDeleteFailure(result: TelegramBody) {
  if (result.error_code === 429 || (result.error_code ?? 0) >= 500) return true;
  if (result.error_code) return false;
  return retryableFailurePattern.test(result.description ?? '');
}

function cleanupRetryAt(attempt: number, retryAfterSeconds?: number) {
  if (retryAfterSeconds && Number.isFinite(retryAfterSeconds) && retryAfterSeconds > 0) {
    return new Date(Date.now() + Math.max(1, retryAfterSeconds) * 1000).toISOString();
  }
  const delay = cleanupRetryDelaysMs[Math.min(Math.max(attempt, 1), cleanupRetryDelaysMs.length) - 1] ?? cleanupRetryDelaysMs[cleanupRetryDelaysMs.length - 1]!;
  return new Date(Date.now() + delay).toISOString();
}

export function textWithOwnedMarker(text: string, limit: number) {
  const room = Math.max(0, limit - ownedPostMarker.length);
  return `${text.slice(0, room)}${ownedPostMarker}`;
}

export function isOwnedPostText(value: string | undefined) {
  return Boolean(value?.includes(ownedPostMarker));
}

async function secretsMatch(left: string, right: string) {
  const encoder = new TextEncoder();
  const [leftDigest, rightDigest] = await Promise.all([
    crypto.subtle.digest('SHA-256', encoder.encode(left)),
    crypto.subtle.digest('SHA-256', encoder.encode(right)),
  ]);
  const leftBytes = new Uint8Array(leftDigest);
  const rightBytes = new Uint8Array(rightDigest);
  let difference = 0;
  for (let index = 0; index < leftBytes.length; index += 1) difference |= leftBytes[index]! ^ rightBytes[index]!;
  return difference === 0;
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

async function telegramRequest(token: string, method: string, body?: Record<string, unknown>): Promise<TelegramBody> {
  try {
    const response = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body ?? {}),
      signal: AbortSignal.timeout(30_000),
    });
    return await response.json() as TelegramBody;
  } catch (error) {
    return { ok: false, description: fetchErrorDetail(error) };
  }
}

export async function recordOutboundMessage(env: CleanupEnv, tenantId: string, chatId: string, messageId: number, source: 'AD' | 'POST', deleteAt: string | null = null) {
  await env.DB.prepare(`INSERT INTO outbound_channel_messages (tenant_id, chat_id, message_id, source, created_at, delete_at)
    VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT (tenant_id, chat_id, message_id) DO UPDATE SET
      delete_at = COALESCE(excluded.delete_at, outbound_channel_messages.delete_at)`)
    .bind(tenantId, chatId, messageId, source, now(), deleteAt).run();
}

async function loadCleanupCategory(env: CleanupEnv, tenantId: string, categoryId: string) {
  const category = await env.DB.prepare('SELECT id, parent_id, ad_cleanup_mode FROM categories WHERE id = ? AND tenant_id = ? LIMIT 1')
    .bind(categoryId, tenantId).first<{ id: string; parent_id: string | null; ad_cleanup_mode: string | null }>();
  if (!category) throw new CleanupError('分类不存在或无权访问', 404);
  const mode: AdCleanupMode = category.ad_cleanup_mode === 'OBSERVE' || category.ad_cleanup_mode === 'DELETE' ? category.ad_cleanup_mode : 'OFF';
  return {
    id: category.id,
    parent_id: category.parent_id,
    mode,
    isPrimary: !category.parent_id,
    ownerId: category.parent_id ?? category.id,
  };
}

async function secondaryCategory(env: CleanupEnv, tenantId: string, categoryId: string) {
  const category = await loadCleanupCategory(env, tenantId, categoryId);
  if (category.isPrimary || !category.parent_id) throw new CleanupError('清理模式按二级分类单独设置', 409);
  return { ...category, parent_id: category.parent_id };
}

function mapRule(row: Record<string, unknown>) {
  return {
    id: String(row.id),
    categoryId: String(row.category_id),
    matchType: String(row.match_type) as AdBlockMatchType,
    pattern: String(row.pattern),
    enabled: Number(row.enabled) === 1,
    updatedAt: String(row.updated_at),
  };
}

function mapLog(row: Record<string, unknown>) {
  return {
    id: String(row.id),
    channelId: String(row.channel_id),
    channelName: row.channel_name ? String(row.channel_name) : '',
    chatId: String(row.chat_id),
    messageId: String(row.message_id),
    action: String(row.action) as CleanupAction,
    reason: String(row.reason),
    snippet: row.snippet ? String(row.snippet) : null,
    createdAt: String(row.created_at),
  };
}

async function webhookReadiness(env: CleanupEnv, tenantId: string, parentId: string) {
  const base = publicBase(env);
  if (!base.startsWith('https://')) {
    return { ready: false, message: '请在服务器配置 PUBLIC_BASE_URL（当前站点的 https 地址），然后重新保存一级分类里的机器人。' };
  }
  const bots = await env.DB.prepare("SELECT id, name, token_ciphertext, webhook_secret FROM bots WHERE category_id = ? AND tenant_id = ? AND status = 'ACTIVE' AND token_ciphertext IS NOT NULL AND token_ciphertext <> '' ORDER BY updated_at DESC")
    .bind(parentId, tenantId).all<{ id: string; name: string; token_ciphertext: string; webhook_secret: string | null }>();
  const active = bots.results ?? [];
  if (!active.length) return { ready: false, message: '请先在一级分类启用带有效 Token 的机器人。' };
  const problems: string[] = [];
  for (const bot of active) {
    if (!bot.webhook_secret) {
      problems.push(`${bot.name} 还没有注册 webhook`);
      continue;
    }
    const info = await telegramRequest(bot.token_ciphertext, 'getWebhookInfo');
    const url = info.ok ? info.result?.url : undefined;
    if (url !== webhookUrl(env, bot.id)) problems.push(info.description || `${bot.name} 的 webhook 未指向本系统`);
  }
  if (!problems.length) return { ready: true, message: null };
  return { ready: false, message: `${problems[0]}。保存清理模式，或点击重新连接。` };
}

export async function getChannelCleanup(env: CleanupEnv, tenantId: string, categoryId: string) {
  const category = await loadCleanupCategory(env, tenantId, categoryId);
  const logsQuery = category.isPrimary
    ? env.DB.prepare(`SELECT logs.*, channels.name AS channel_name
      FROM channel_cleanup_logs logs
      LEFT JOIN channels ON channels.id = logs.channel_id AND channels.tenant_id = logs.tenant_id
      INNER JOIN categories child ON child.id = logs.category_id AND child.tenant_id = logs.tenant_id
      WHERE logs.tenant_id = ? AND child.parent_id = ?
      ORDER BY logs.created_at DESC LIMIT 30`).bind(tenantId, category.id)
    : env.DB.prepare(`SELECT logs.*, channels.name AS channel_name
      FROM channel_cleanup_logs logs
      LEFT JOIN channels ON channels.id = logs.channel_id AND channels.tenant_id = logs.tenant_id
      WHERE logs.tenant_id = ? AND logs.category_id = ?
      ORDER BY logs.created_at DESC LIMIT 30`).bind(tenantId, categoryId);
  const [rules, logs, webhook, retention] = await Promise.all([
    env.DB.prepare('SELECT * FROM ad_block_rules WHERE tenant_id = ? AND category_id = ? ORDER BY created_at ASC LIMIT 100')
      .bind(tenantId, category.ownerId).all<Record<string, unknown>>(),
    logsQuery.all<Record<string, unknown>>(),
    webhookReadiness(env, tenantId, category.ownerId),
    env.DB.prepare('SELECT cleanup_log_retention_days AS days FROM categories WHERE id = ? AND tenant_id = ? LIMIT 1')
      .bind(category.ownerId, tenantId).first<{ days: number | null }>(),
  ]);
  return {
    mode: category.isPrimary ? 'OFF' as const : category.mode,
    webhookReady: webhook.ready,
    webhookMessage: webhook.message,
    logRetentionDays: retentionDays(retention?.days),
    rules: (rules.results ?? []).map(mapRule),
    logs: (logs.results ?? []).map(mapLog),
  };
}

export async function setCleanupLogRetention(env: CleanupEnv, tenantId: string, categoryId: string, days: number) {
  const category = await loadCleanupCategory(env, tenantId, categoryId);
  const retention = requireRetentionDays(days);
  await env.DB.prepare('UPDATE categories SET cleanup_log_retention_days = ?, updated_at = ? WHERE id = ? AND tenant_id = ? AND parent_id IS NULL')
    .bind(retention, now(), category.ownerId, tenantId).run();
  return getChannelCleanup(env, tenantId, categoryId);
}

export async function clearChannelCleanupLogs(env: CleanupEnv, tenantId: string, categoryId: string) {
  const category = await loadCleanupCategory(env, tenantId, categoryId);
  if (category.isPrimary) {
    await env.DB.prepare(`DELETE FROM channel_cleanup_logs
      WHERE tenant_id = ? AND action <> 'PENDING'
        AND category_id IN (SELECT id FROM categories WHERE tenant_id = ? AND parent_id = ?)`)
      .bind(tenantId, tenantId, category.id).run();
  } else {
    await env.DB.prepare("DELETE FROM channel_cleanup_logs WHERE tenant_id = ? AND category_id = ? AND action <> 'PENDING'")
      .bind(tenantId, categoryId).run();
  }
  return getChannelCleanup(env, tenantId, categoryId);
}

export async function syncBotWebhook(env: CleanupEnv, botId: string, tenantId: string) {
  const bot = await env.DB.prepare('SELECT id, name, status, token_ciphertext, webhook_secret FROM bots WHERE id = ? AND tenant_id = ? LIMIT 1')
    .bind(botId, tenantId).first<{ id: string; name: string; status: string; token_ciphertext: string | null; webhook_secret: string | null }>();
  if (!bot?.token_ciphertext) return { ready: false, message: '机器人没有可用的 Token' };
  if (bot.status !== 'ACTIVE') {
    await telegramRequest(bot.token_ciphertext, 'deleteWebhook', { drop_pending_updates: false });
    return { ready: false, message: '机器人未启用，已取消 webhook' };
  }
  const base = publicBase(env);
  if (!base.startsWith('https://')) return { ready: false, message: '请在服务器配置 PUBLIC_BASE_URL（当前站点的 https 地址），然后重新保存机器人' };
  let secret = bot.webhook_secret;
  if (!secret) {
    secret = webhookSecret();
    await env.DB.prepare('UPDATE bots SET webhook_secret = ?, updated_at = ? WHERE id = ? AND tenant_id = ?').bind(secret, now(), botId, tenantId).run();
  }
  const set = await telegramRequest(bot.token_ciphertext, 'setWebhook', {
    url: webhookUrl(env, bot.id),
    secret_token: secret,
    allowed_updates: ['channel_post', 'edited_channel_post'],
    drop_pending_updates: false,
  });
  if (!set.ok) return { ready: false, message: set.description || `${bot.name} 注册 webhook 失败` };
  return { ready: true, message: null };
}

export async function syncParentWebhooks(env: CleanupEnv, tenantId: string, parentId: string) {
  const bots = await env.DB.prepare("SELECT id FROM bots WHERE category_id = ? AND tenant_id = ? AND status = 'ACTIVE' AND token_ciphertext IS NOT NULL AND token_ciphertext <> ''")
    .bind(parentId, tenantId).all<{ id: string }>();
  const results = [];
  for (const bot of bots.results ?? []) results.push(await syncBotWebhook(env, bot.id, tenantId));
  return results;
}

export async function clearBotWebhook(env: CleanupEnv, botId: string, tenantId: string) {
  const bot = await env.DB.prepare('SELECT token_ciphertext FROM bots WHERE id = ? AND tenant_id = ? LIMIT 1')
    .bind(botId, tenantId).first<{ token_ciphertext: string | null }>();
  if (!bot?.token_ciphertext) return;
  await telegramRequest(bot.token_ciphertext, 'deleteWebhook', { drop_pending_updates: false });
}

export async function setChannelCleanupMode(env: CleanupEnv, tenantId: string, categoryId: string, mode: AdCleanupMode) {
  const category = await secondaryCategory(env, tenantId, categoryId);
  await env.DB.prepare('UPDATE categories SET ad_cleanup_mode = ?, updated_at = ? WHERE id = ? AND tenant_id = ?')
    .bind(mode, now(), categoryId, tenantId).run();
  if (mode !== 'OFF') await syncParentWebhooks(env, tenantId, category.parent_id);
  return getChannelCleanup(env, tenantId, categoryId);
}

export async function reconnectChannelCleanup(env: CleanupEnv, tenantId: string, categoryId: string) {
  const category = await loadCleanupCategory(env, tenantId, categoryId);
  await syncParentWebhooks(env, tenantId, category.ownerId);
  return getChannelCleanup(env, tenantId, categoryId);
}

export async function createAdBlockRule(env: CleanupEnv, tenantId: string, categoryId: string, input: { matchType: AdBlockMatchType; pattern: string; enabled?: boolean }) {
  const category = await loadCleanupCategory(env, tenantId, categoryId);
  const count = await env.DB.prepare('SELECT COUNT(*) AS total FROM ad_block_rules WHERE tenant_id = ? AND category_id = ?')
    .bind(tenantId, category.ownerId).first<{ total: number }>();
  if (Number(count?.total ?? 0) >= 40) throw new CleanupError('每个一级分类最多 40 条清理规则', 409);
  const timestamp = now();
  const id = newId('rule');
  await env.DB.prepare(`INSERT INTO ad_block_rules (id, tenant_id, category_id, match_type, pattern, enabled, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
    .bind(id, tenantId, category.ownerId, input.matchType, input.pattern.trim(), input.enabled === false ? 0 : 1, timestamp, timestamp).run();
  const row = await env.DB.prepare('SELECT * FROM ad_block_rules WHERE id = ? AND tenant_id = ? LIMIT 1').bind(id, tenantId).first<Record<string, unknown>>();
  if (!row) throw new CleanupError('规则保存失败', 409);
  return mapRule(row);
}

export async function updateAdBlockRule(env: CleanupEnv, tenantId: string, categoryId: string, ruleId: string, input: { matchType?: AdBlockMatchType; pattern?: string; enabled?: boolean }) {
  const category = await loadCleanupCategory(env, tenantId, categoryId);
  const current = await env.DB.prepare('SELECT id FROM ad_block_rules WHERE id = ? AND category_id = ? AND tenant_id = ? LIMIT 1')
    .bind(ruleId, category.ownerId, tenantId).first();
  if (!current) throw new CleanupError('规则不存在或无权访问', 404);
  const updates: string[] = [];
  const values: unknown[] = [];
  if (input.matchType !== undefined) { updates.push('match_type = ?'); values.push(input.matchType); }
  if (input.pattern !== undefined) { updates.push('pattern = ?'); values.push(input.pattern.trim()); }
  if (input.enabled !== undefined) { updates.push('enabled = ?'); values.push(input.enabled ? 1 : 0); }
  if (updates.length) {
    updates.push('updated_at = ?');
    values.push(now(), ruleId, category.ownerId, tenantId);
    await env.DB.prepare(`UPDATE ad_block_rules SET ${updates.join(', ')} WHERE id = ? AND category_id = ? AND tenant_id = ?`).bind(...values).run();
  }
  const row = await env.DB.prepare('SELECT * FROM ad_block_rules WHERE id = ? AND tenant_id = ? LIMIT 1').bind(ruleId, tenantId).first<Record<string, unknown>>();
  if (!row) throw new CleanupError('规则不存在或无权访问', 404);
  return mapRule(row);
}

export async function deleteAdBlockRule(env: CleanupEnv, tenantId: string, categoryId: string, ruleId: string) {
  const category = await loadCleanupCategory(env, tenantId, categoryId);
  const result = await env.DB.prepare('DELETE FROM ad_block_rules WHERE id = ? AND category_id = ? AND tenant_id = ?')
    .bind(ruleId, category.ownerId, tenantId).run();
  if (!Number(result.meta.changes ?? 0)) throw new CleanupError('规则不存在或无权访问', 404);
}

export async function assertBotCanDeleteChannelMessages(token: string, chatId: string) {
  const me = await telegramRequest(token, 'getMe');
  if (!me.ok || !me.result?.id) throw new CleanupError(me.description || '无法读取机器人信息', 409);
  const member = await telegramRequest(token, 'getChatMember', { chat_id: chatId, user_id: me.result.id });
  const rights = member.result;
  if (!member.ok || !rights) throw new CleanupError(member.description || '无法读取机器人的频道权限', 409);
  if (rights.status === 'creator') return;
  if (rights.status === 'administrator' && rights.can_delete_messages === true) return;
  throw new CleanupError('机器人没有该频道的“删除消息”权限，请先在 Telegram 里授予后再开启', 409);
}

function messageText(message: IncomingMessage) {
  return [message.text, message.caption].filter((item): item is string => Boolean(item)).join('\n');
}

function collectEntities(source: string, entities: IncomingEntity[] | undefined, urls: Set<string>) {
  for (const entity of entities ?? []) {
    if (entity.type === 'text_link' && entity.url) urls.add(entity.url);
    if (entity.type === 'url' && entity.offset !== undefined && entity.length) urls.add(source.slice(entity.offset, entity.offset + entity.length));
  }
}

function messageUrls(message: IncomingMessage) {
  const urls = new Set<string>();
  for (const row of message.reply_markup?.inline_keyboard ?? []) {
    for (const button of row ?? []) if (button?.url) urls.add(button.url);
  }
  collectEntities(message.text ?? '', message.entities, urls);
  collectEntities(message.caption ?? '', message.caption_entities, urls);
  return [...urls];
}

function ruleMatches(rule: CleanupRule, text: string, urls: string[], signature: string | undefined) {
  const pattern = rule.pattern.trim().toLowerCase();
  if (pattern.length < 2) return false;
  if (rule.match_type === 'KEYWORD') return text.toLowerCase().includes(pattern);
  if (rule.match_type === 'FULL_TEXT') return text.trim().replace(/\s+/g, ' ').toLowerCase() === pattern.replace(/\s+/g, ' ');
  if (rule.match_type === 'AUTHOR_SIGNATURE') return (signature ?? '').trim().toLowerCase().includes(pattern);
  if (rule.match_type === 'BUTTON_URL') return urls.some((url) => url.toLowerCase().includes(pattern));
  return false;
}

async function isOutbound(env: CleanupEnv, tenantId: string, chatId: string, messageId: number) {
  const row = await env.DB.prepare('SELECT message_id FROM outbound_channel_messages WHERE tenant_id = ? AND chat_id = ? AND message_id = ? LIMIT 1')
    .bind(tenantId, chatId, messageId).first();
  return Boolean(row);
}

async function writeCleanupLog(env: CleanupEnv, input: {
  tenantId: string; categoryId: string; channelId: string; chatId: string; messageId: number;
  action: CleanupAction; reason: string; snippet: string | null; retryAt: string | null; attemptCount?: number;
}) {
  await env.DB.prepare(`INSERT INTO channel_cleanup_logs
    (id, tenant_id, category_id, channel_id, chat_id, message_id, action, reason, snippet, retry_at, attempt_count, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT (tenant_id, chat_id, message_id) DO UPDATE SET
      action = excluded.action, reason = excluded.reason, snippet = excluded.snippet,
      retry_at = excluded.retry_at, attempt_count = excluded.attempt_count, created_at = excluded.created_at
    WHERE channel_cleanup_logs.action IN ('FAILED', 'PENDING')`)
    .bind(newId('clog'), input.tenantId, input.categoryId, input.channelId, input.chatId, input.messageId, input.action, input.reason.slice(0, 300), input.snippet, input.retryAt, input.attemptCount ?? 0, now()).run();
}

async function recordDeleteFailure(env: CleanupEnv, base: {
  tenantId: string; categoryId: string; channelId: string; chatId: string; messageId: number; reason: string; snippet: string | null;
}, attempt: number, result: TelegramBody) {
  const nextAttempt = attempt + 1;
  const retryable = retryableDeleteFailure(result) && nextAttempt < cleanupRetryLimit;
  await writeCleanupLog(env, {
    ...base,
    reason: `${baseCleanupReason(base.reason)}：${result.description ?? '删除失败'}`,
    action: retryable ? 'PENDING' : 'FAILED',
    retryAt: retryable ? cleanupRetryAt(nextAttempt, result.error_code === 429 ? Number(result.parameters?.retry_after ?? 5) : undefined) : null,
    attemptCount: nextAttempt,
  });
}

async function applyCleanup(env: CleanupEnv, token: string, channel: ArmedChannel, tenantId: string, messageId: number, reason: string, snippet: string | null, retryPending = false) {
  const existing = await env.DB.prepare('SELECT action, attempt_count FROM channel_cleanup_logs WHERE tenant_id = ? AND chat_id = ? AND message_id = ? LIMIT 1')
    .bind(tenantId, channel.chat_id, messageId).first<{ action: string; attempt_count: number | null }>();
  if (existing && (existing.action === 'DELETED' || existing.action === 'OBSERVED' || (existing.action === 'PENDING' && !retryPending))) return;
  const base = { tenantId, categoryId: channel.category_id, channelId: channel.id, chatId: channel.chat_id, messageId, reason: baseCleanupReason(reason), snippet };
  if (channel.ad_cleanup_mode === 'OBSERVE') {
    await writeCleanupLog(env, { ...base, action: 'OBSERVED', retryAt: null });
    return;
  }
  const deleted = await telegramRequest(token, 'deleteMessage', { chat_id: channel.chat_id, message_id: messageId });
  if (deleted.ok || /message to delete not found/i.test(deleted.description ?? '')) {
    await writeCleanupLog(env, { ...base, action: 'DELETED', retryAt: null, attemptCount: 0 });
    return;
  }
  await recordDeleteFailure(env, base, Number(existing?.attempt_count ?? 0), deleted);
}

async function handleChannelPost(env: CleanupEnv, token: string, tenantId: string, message: IncomingMessage) {
  const messageId = Number(message.message_id);
  const chatId = message.chat?.id === undefined ? '' : String(message.chat.id);
  if (!chatId || !Number.isSafeInteger(messageId)) return;
  const channel = await env.DB.prepare(`SELECT channels.id, channels.name, channels.category_id, channels.chat_id, categories.ad_cleanup_mode, categories.parent_id
    FROM channels
    INNER JOIN categories ON categories.id = channels.category_id AND categories.tenant_id = channels.tenant_id
    WHERE channels.tenant_id = ? AND channels.chat_id = ? AND channels.is_collected = 1 AND channels.status = 'ACTIVE' AND channels.ad_cleanup_enabled = 1
    LIMIT 1`)
    .bind(tenantId, chatId).first<ArmedChannel>();
  if (!channel || channel.ad_cleanup_mode === 'OFF') return;
  if (isOwnedPostText(message.text) || isOwnedPostText(message.caption) || await isOutbound(env, tenantId, chatId, messageId)) {
    await recordOutboundMessage(env, tenantId, chatId, messageId, 'POST').catch(() => undefined);
    return;
  }
  const rules = await env.DB.prepare("SELECT id, match_type, pattern, enabled FROM ad_block_rules WHERE tenant_id = ? AND category_id = ? AND enabled = 1 ORDER BY created_at ASC")
    .bind(tenantId, channel.parent_id).all<CleanupRule>();
  const enabled = rules.results ?? [];
  if (!enabled.length) return;
  const text = messageText(message);
  const urls = messageUrls(message);
  const matched = enabled.find((rule) => ruleMatches(rule, text, urls, message.author_signature));
  const groupId = message.media_group_id?.trim().slice(0, 120) || '';
  if (!groupId) {
    if (!matched) return;
    await applyCleanup(env, token, channel, tenantId, messageId, ruleReason(matched), snippetOf(text));
    return;
  }
  await env.DB.prepare(`INSERT INTO channel_post_buffer (tenant_id, chat_id, message_id, media_group_id, created_at)
    VALUES (?, ?, ?, ?, ?)
    ON CONFLICT (tenant_id, chat_id, message_id) DO UPDATE SET media_group_id = excluded.media_group_id`)
    .bind(tenantId, chatId, messageId, groupId, now()).run();
  const flagged = await env.DB.prepare('SELECT media_group_id FROM channel_cleanup_groups WHERE tenant_id = ? AND chat_id = ? AND media_group_id = ? LIMIT 1')
    .bind(tenantId, chatId, groupId).first();
  if (!matched && !flagged) return;
  if (matched) {
    await env.DB.prepare(`INSERT INTO channel_cleanup_groups (tenant_id, chat_id, media_group_id, created_at)
      VALUES (?, ?, ?, ?) ON CONFLICT (tenant_id, chat_id, media_group_id) DO NOTHING`)
      .bind(tenantId, chatId, groupId, now()).run();
  }
  const buffered = await env.DB.prepare('SELECT message_id FROM channel_post_buffer WHERE tenant_id = ? AND chat_id = ? AND media_group_id = ? ORDER BY message_id ASC LIMIT 20')
    .bind(tenantId, chatId, groupId).all<{ message_id: number | string }>();
  for (const row of buffered.results ?? []) {
    const siblingId = Number(row.message_id);
    if (!Number.isSafeInteger(siblingId) || await isOutbound(env, tenantId, chatId, siblingId)) continue;
    const reason = siblingId === messageId && matched ? ruleReason(matched) : '同一组相册里有命中规则的广告';
    await applyCleanup(env, token, channel, tenantId, siblingId, reason, snippetOf(text));
  }
}

export async function handleTelegramWebhook(env: CleanupEnv, botId: string, secretHeader: string | undefined, update: unknown) {
  const bot = await env.DB.prepare("SELECT id, tenant_id, status, token_ciphertext, webhook_secret FROM bots WHERE id = ? LIMIT 1")
    .bind(botId).first<{ id: string; tenant_id: string; status: string; token_ciphertext: string | null; webhook_secret: string | null }>();
  if (!bot?.token_ciphertext || !bot.webhook_secret) return json(404, { ok: false });
  if (!secretHeader || !(await secretsMatch(secretHeader, bot.webhook_secret))) return json(401, { ok: false });
  if (bot.status !== 'ACTIVE') return json(200, { ok: true });
  const payload = update && typeof update === 'object' ? update as { channel_post?: IncomingMessage; edited_channel_post?: IncomingMessage } : {};
  const message = payload.channel_post ?? payload.edited_channel_post;
  if (!message) return json(200, { ok: true });
  try {
    await handleChannelPost(env, bot.token_ciphertext, bot.tenant_id, message);
  } catch (error) {
    console.error(JSON.stringify({ event: 'telegram_webhook_failed', botId, message: error instanceof Error ? error.message : String(error) }));
    return json(500, { ok: false });
  }
  return json(200, { ok: true });
}

export async function drainPendingChannelCleanups(env: CleanupEnv) {
  const pending = await env.DB.prepare(`SELECT logs.id, logs.tenant_id, logs.category_id, logs.channel_id, logs.chat_id, logs.message_id, logs.reason, logs.snippet,
      categories.ad_cleanup_mode, categories.parent_id
    FROM channel_cleanup_logs logs
    INNER JOIN categories ON categories.id = logs.category_id AND categories.tenant_id = logs.tenant_id
    WHERE (
      logs.action = 'PENDING' AND (logs.retry_at IS NULL OR logs.retry_at <= ?)
    ) OR (
      logs.action = 'FAILED' AND logs.attempt_count < 8 AND (
        logs.reason LIKE '%fetch failed%' OR logs.reason LIKE '%timeout%' OR logs.reason LIKE '%timed out%'
        OR logs.reason LIKE '%ECONN%' OR logs.reason LIKE '%ENETUNREACH%' OR logs.reason LIKE '%EAI_AGAIN%'
        OR logs.reason LIKE '%ETIMEDOUT%' OR logs.reason LIKE '%网络%' OR logs.reason LIKE '%socket%'
        OR logs.reason LIKE '%aborted%' OR logs.reason LIKE '%没有可用的机器人%'
      )
    )
    ORDER BY logs.created_at ASC LIMIT 30`)
    .bind(now()).all<{ id: string; tenant_id: string; category_id: string; channel_id: string; chat_id: string; message_id: number | string; reason: string; snippet: string | null; ad_cleanup_mode: string; parent_id: string | null }>();
  for (const row of pending.results ?? []) {
    const messageId = Number(row.message_id);
    const channel: ArmedChannel = {
      id: row.channel_id,
      name: '',
      category_id: row.category_id,
      chat_id: row.chat_id,
      ad_cleanup_mode: row.ad_cleanup_mode === 'DELETE' ? 'DELETE' : 'OBSERVE',
      parent_id: row.parent_id ?? '',
    };
    if (row.ad_cleanup_mode !== 'DELETE') {
      await writeCleanupLog(env, {
        tenantId: row.tenant_id, categoryId: row.category_id, channelId: row.channel_id, chatId: row.chat_id, messageId,
        action: row.ad_cleanup_mode === 'OBSERVE' ? 'OBSERVED' : 'FAILED',
        reason: row.ad_cleanup_mode === 'OBSERVE' ? row.reason : '清理已关闭',
        snippet: row.snippet, retryAt: null,
      });
      continue;
    }
    const bot = await env.DB.prepare("SELECT token_ciphertext FROM bots WHERE category_id = ? AND tenant_id = ? AND status = 'ACTIVE' AND token_ciphertext IS NOT NULL AND token_ciphertext <> '' ORDER BY updated_at DESC LIMIT 1")
      .bind(row.parent_id, row.tenant_id).first<{ token_ciphertext: string }>();
    if (!bot) {
      const previous = await env.DB.prepare('SELECT attempt_count FROM channel_cleanup_logs WHERE id = ? LIMIT 1')
        .bind(row.id).first<{ attempt_count: number | null }>();
      await recordDeleteFailure(env, {
        tenantId: row.tenant_id, categoryId: row.category_id, channelId: row.channel_id, chatId: row.chat_id, messageId,
        reason: row.reason, snippet: row.snippet,
      }, Number(previous?.attempt_count ?? 0), { ok: false, description: '没有可用的机器人，删除未执行' });
      continue;
    }
    await applyCleanup(env, bot.token_ciphertext, channel, row.tenant_id, messageId, row.reason, row.snippet, true);
  }
  const bufferCutoff = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();
  await env.DB.prepare('DELETE FROM channel_post_buffer WHERE created_at < ?').bind(bufferCutoff).run();
  await env.DB.prepare('DELETE FROM channel_cleanup_groups WHERE created_at < ?').bind(bufferCutoff).run();
  const owners = await env.DB.prepare('SELECT id, tenant_id, cleanup_log_retention_days AS days FROM categories WHERE parent_id IS NULL')
    .all<{ id: string; tenant_id: string; days: number | null }>();
  for (const owner of owners.results ?? []) {
    const cutoff = new Date(Date.now() - retentionDays(owner.days) * 24 * 60 * 60 * 1000).toISOString();
    await env.DB.prepare(`DELETE FROM channel_cleanup_logs
      WHERE tenant_id = ? AND action <> 'PENDING' AND created_at < ?
        AND category_id IN (SELECT id FROM categories WHERE tenant_id = ? AND parent_id = ?)`)
      .bind(owner.tenant_id, cutoff, owner.tenant_id, owner.id).run();
  }
}
