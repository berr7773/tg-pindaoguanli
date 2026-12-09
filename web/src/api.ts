import type { AdBlockMatchType, AdBlockRule, AdCleanupMode, AdPoolSettings, AdPost, AiApiKey, AiArticle, AiSettings, AiTaskRecord, AiTaskSummary, AiTaskView, AiThumbnail, AiTitle, AiWorkspace, Category, ChannelAdminPermissions, ChannelCleanupSettings, ComposedPost, CurrentUser, GenerationLog, MediaLibraryInput, MediaLibrarySettings, PublishResult, PublishSchedule, ResourceRecord, ResourceType, UiTheme, UserAccount } from './types';

let activeTenantId = localStorage.getItem('tg-active-tenant') || 'default';
const headers: Record<string, string> = { 'content-type': 'application/json' };

export function setTenantId(tenantId: string) {
  activeTenantId = tenantId;
  localStorage.setItem('tg-active-tenant', tenantId);
}

export function getTenantId() {
  return activeTenantId;
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, {
    ...init,
    credentials: 'same-origin',
    headers: { ...headers, 'x-tenant-id': activeTenantId, ...(init?.headers ?? {}) },
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error((payload as { message?: string }).message ?? '请求失败，请稍后重试');
  }
  return payload as T;
}

export async function getUsers(): Promise<UserAccount[]> {
  const payload = await request<{ data: UserAccount[] }>('/api/users');
  return payload.data;
}

export async function getCurrentUser(): Promise<CurrentUser> {
  const payload = await request<{ data: CurrentUser }>('/api/auth/me');
  return payload.data;
}

export async function getAuthStatus(): Promise<{ needsSetup: boolean }> {
  const payload = await request<{ data: { needsSetup: boolean } }>('/api/auth/status');
  return payload.data;
}

export async function setupAdmin(input: { username: string; displayName: string; password: string }): Promise<void> {
  await request('/api/auth/setup', { method: 'POST', body: JSON.stringify(input) });
}

export async function login(input: { username: string; password: string }): Promise<void> {
  await request('/api/auth/login', { method: 'POST', body: JSON.stringify(input) });
}

export async function logout(): Promise<void> {
  await request('/api/auth/logout', { method: 'POST' });
}

export async function createUser(input: { username: string; displayName: string; password: string }): Promise<UserAccount> {
  const payload = await request<{ data: UserAccount }>('/api/users', { method: 'POST', body: JSON.stringify(input) });
  return payload.data;
}

export async function updateUser(userId: string, input: { username?: string; displayName?: string; password?: string }): Promise<UserAccount> {
  const payload = await request<{ data: UserAccount }>(`/api/users/${encodeURIComponent(userId)}`, { method: 'PATCH', body: JSON.stringify(input) });
  return payload.data;
}

export async function deleteUser(userId: string): Promise<void> {
  await request(`/api/users/${encodeURIComponent(userId)}`, { method: 'DELETE' });
}

export async function getAiSettings(): Promise<AiSettings> {
  const payload = await request<{ data: AiSettings }>('/api/ai-settings');
  return payload.data;
}

export async function saveAiSettings(input: { thumbnailWidth: number; thumbnailHeight: number }): Promise<void> {
  await request('/api/ai-settings', { method: 'PUT', body: JSON.stringify(input) });
}

export async function createAiApiKey(input: { kind: AiApiKey['kind']; protocol: AiApiKey['protocol']; model: string; apiUrl: string; apiKey: string; maxConcurrency: number; status: 'ACTIVE' | 'INACTIVE' }): Promise<AiApiKey> {
  const payload = await request<{ data: AiApiKey }>('/api/ai-keys', { method: 'POST', body: JSON.stringify(input) });
  return payload.data;
}

export async function updateAiApiKey(keyId: string, input: { protocol?: AiApiKey['protocol']; model?: string; apiUrl?: string; apiKey?: string; maxConcurrency?: number; status?: 'ACTIVE' | 'INACTIVE' }): Promise<AiApiKey> {
  const payload = await request<{ data: AiApiKey }>(`/api/ai-keys/${encodeURIComponent(keyId)}`, { method: 'PATCH', body: JSON.stringify(input) });
  return payload.data;
}

export async function deleteAiApiKey(keyId: string): Promise<void> {
  await request(`/api/ai-keys/${encodeURIComponent(keyId)}`, { method: 'DELETE' });
}

export async function getUiSettings(): Promise<UiTheme> {
  const payload = await request<{ data: UiTheme }>('/api/ui-settings');
  return payload.data;
}

export async function saveUiSettings(input: UiTheme): Promise<UiTheme> {
  const payload = await request<{ data: UiTheme }>('/api/ui-settings', { method: 'PUT', body: JSON.stringify(input) });
  return payload.data;
}

export async function getMediaSettings(): Promise<MediaLibrarySettings> {
  const payload = await request<{ data: MediaLibrarySettings }>('/api/media-settings');
  return payload.data;
}

export async function saveMediaSettings(input: MediaLibraryInput): Promise<MediaLibrarySettings> {
  const payload = await request<{ data: MediaLibrarySettings }>('/api/media-settings', { method: 'PUT', body: JSON.stringify(input) });
  return payload.data;
}

export async function testMediaSettings(input: MediaLibraryInput): Promise<void> {
  await request<{ data: { ok: boolean } }>('/api/media-settings/test', { method: 'POST', body: JSON.stringify(input) });
}

export async function getAiWorkspace(categoryId: string): Promise<AiWorkspace> {
  const payload = await request<{ data: AiWorkspace }>(`/api/categories/${encodeURIComponent(categoryId)}/ai`);
  return payload.data;
}

export async function generateTitles(categoryId: string, input: { topic: string; count: number; instruction?: string; fullPipeline?: boolean }): Promise<AiTitle[]> {
  const payload = await request<{ data: AiTitle[] }>(`/api/categories/${encodeURIComponent(categoryId)}/ai/titles`, { method: 'POST', body: JSON.stringify(input) });
  return payload.data;
}

export async function retryAiTitle(categoryId: string, titleId: string): Promise<AiTitle> {
  const payload = await request<{ data: AiTitle }>(`/api/categories/${encodeURIComponent(categoryId)}/ai/titles/${encodeURIComponent(titleId)}/retry`, { method: 'POST' });
  return payload.data;
}

const AI_GENERATION_BATCH_SIZE = 20;

export async function generateArticles(categoryId: string, titleIds: string[]): Promise<AiArticle[]> {
  const articles: AiArticle[] = [];
  for (let offset = 0; offset < titleIds.length; offset += AI_GENERATION_BATCH_SIZE) {
    const batch = titleIds.slice(offset, offset + AI_GENERATION_BATCH_SIZE);
    const payload = await request<{ data: AiArticle[] }>(`/api/categories/${encodeURIComponent(categoryId)}/ai/articles`, { method: 'POST', body: JSON.stringify({ titleIds: batch }) });
    articles.push(...payload.data);
  }
  return articles;
}

export async function generateThumbnails(categoryId: string, articleIds: string[]): Promise<AiThumbnail[]> {
  const thumbnails: AiThumbnail[] = [];
  for (let offset = 0; offset < articleIds.length; offset += AI_GENERATION_BATCH_SIZE) {
    const batch = articleIds.slice(offset, offset + AI_GENERATION_BATCH_SIZE);
    const payload = await request<{ data: AiThumbnail[] }>(`/api/categories/${encodeURIComponent(categoryId)}/ai/thumbnails`, { method: 'POST', body: JSON.stringify({ articleIds: batch }) });
    thumbnails.push(...payload.data);
  }
  return thumbnails;
}

export async function getCategories(): Promise<Category[]> {
  const payload = await request<{ data: Category[] }>('/api/categories');
  return payload.data;
}

export async function getComposedPosts(categoryId: string, page = 1, pageSize = 10, sendStatus: 'pending' | 'sent' | 'all' = 'pending'): Promise<{ data: ComposedPost[]; pagination: { page: number; pageSize: number; total: number }; counts: { pending: number; sent: number }; schedule: PublishSchedule }> {
  return request(`/api/categories/${encodeURIComponent(categoryId)}/posts?page=${page}&pageSize=${pageSize}&sendStatus=${sendStatus}`);
}

export async function deleteComposedPost(categoryId: string, postId: string): Promise<void> {
  await request(`/api/categories/${encodeURIComponent(categoryId)}/posts/${encodeURIComponent(postId)}`, { method: 'DELETE' });
}

export async function publishComposedPost(categoryId: string, postId: string): Promise<PublishResult> {
  const payload = await request<{ data: PublishResult }>(`/api/categories/${encodeURIComponent(categoryId)}/posts/${encodeURIComponent(postId)}/publish`, { method: 'POST' });
  return payload.data;
}

export async function getAdPool(categoryId: string): Promise<{ data: AdPost[]; pool: AdPoolSettings; channels: ComposedPost['channels'] }> {
  return request(`/api/categories/${encodeURIComponent(categoryId)}/ads`);
}

export async function saveAdPool(categoryId: string, input: { enabled?: boolean; intervalHours?: number }): Promise<AdPoolSettings> {
  const payload = await request<{ data: AdPoolSettings }>(`/api/categories/${encodeURIComponent(categoryId)}/ad-pool`, { method: 'PATCH', body: JSON.stringify(input) });
  return payload.data;
}

export async function uploadAdImage(categoryId: string, file: File): Promise<string> {
  const body = new FormData();
  body.set('file', file);
  const response = await fetch(`/api/categories/${encodeURIComponent(categoryId)}/ads/images`, {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'x-tenant-id': activeTenantId },
    body,
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error((payload as { message?: string }).message ?? '图片上传失败');
  return (payload as { data: { imageUrl: string } }).data.imageUrl;
}

export async function createAdPost(categoryId: string, input: { name?: string; content: string; imageUrl: string; buttons: Array<{ label: string; url: string }> }): Promise<AdPost> {
  const payload = await request<{ data: AdPost }>(`/api/categories/${encodeURIComponent(categoryId)}/ads`, { method: 'POST', body: JSON.stringify(input) });
  return payload.data;
}

export async function updateAdPost(categoryId: string, adId: string, input: { name?: string; content?: string; imageUrl?: string; buttons?: Array<{ label: string; url: string }>; status?: 'ACTIVE' | 'INACTIVE' }): Promise<AdPost> {
  const payload = await request<{ data: AdPost }>(`/api/categories/${encodeURIComponent(categoryId)}/ads/${encodeURIComponent(adId)}`, { method: 'PATCH', body: JSON.stringify(input) });
  return payload.data;
}

export async function deleteAdPost(categoryId: string, adId: string): Promise<void> {
  await request(`/api/categories/${encodeURIComponent(categoryId)}/ads/${encodeURIComponent(adId)}`, { method: 'DELETE' });
}

export async function publishAdPost(categoryId: string, adId: string): Promise<PublishResult> {
  const payload = await request<{ data: PublishResult }>(`/api/categories/${encodeURIComponent(categoryId)}/ads/${encodeURIComponent(adId)}/publish`, { method: 'POST' });
  return payload.data;
}

export function describePublishResult(result: PublishResult) {
  const sentNames = result.sent.map((item) => item.name).join('、');
  const failedDetail = result.failed.map((item) => `${item.name}（${item.message}）`).join('；');
  const truncated = result.truncated ? '正文已按 Telegram 字数限制截断。' : '';
  if (!result.failed.length) return { type: 'success' as const, text: `已发到 ${sentNames}。${truncated}`.trim() };
  return { type: 'warning' as const, text: `已发到 ${sentNames}。失败：${failedDetail}。${truncated}`.trim() };
}

export async function getGenerationLogs(page = 1, pageSize = 20): Promise<{ data: GenerationLog[]; pagination: { page: number; pageSize: number; total: number } }> {
  return request(`/api/generation-logs?page=${page}&pageSize=${pageSize}`);
}

export async function getAiTasks(view: AiTaskView, page = 1, pageSize = 20): Promise<{ data: AiTaskRecord[]; summary: AiTaskSummary; pagination: { page: number; pageSize: number; total: number } }> {
  return request(`/api/ai-tasks?view=${view}&page=${page}&pageSize=${pageSize}`);
}

export async function retryAiTask(stage: AiTaskRecord['stage'], taskId: string): Promise<void> {
  await request(`/api/ai-tasks/${stage}/${encodeURIComponent(taskId)}/retry`, { method: 'POST' });
}

export async function retryAiTasks(tasks: Array<Pick<AiTaskRecord, 'id' | 'stage'>>): Promise<{ retried: number; skipped: number }> {
  let retried = 0;
  let skipped = 0;
  for (let offset = 0; offset < tasks.length; offset += 100) {
    const batch = tasks.slice(offset, offset + 100);
    const payload = await request<{ data: { retried: number; skipped: number } }>('/api/ai-tasks/retry', { method: 'POST', body: JSON.stringify({ tasks: batch }) });
    retried += payload.data.retried;
    skipped += payload.data.skipped;
  }
  return { retried, skipped };
}

export async function deleteAiTaskLogs(tasks: Array<Pick<AiTaskRecord, 'id' | 'stage'>>): Promise<{ ok: boolean; deleted: number }> {
  return request('/api/ai-tasks', { method: 'DELETE', body: JSON.stringify({ tasks }) });
}

export async function clearAiTaskLogs(): Promise<{ ok: boolean; deleted: number }> {
  return request('/api/ai-tasks/completed', { method: 'DELETE' });
}

export async function clearGenerationLogs(): Promise<{ ok: boolean; deleted: number }> {
  return request('/api/generation-logs', { method: 'DELETE' });
}

export async function saveCategory(input: Partial<Category> & { name: string; parentId?: string | null }, id?: string): Promise<Category> {
  const payload = await request<{ data: Category }>(id ? `/api/categories/${id}` : '/api/categories', {
    method: id ? 'PATCH' : 'POST',
    body: JSON.stringify(input),
  });
  return payload.data;
}

export async function deleteCategory(id: string): Promise<void> {
  await request(`/api/categories/${id}`, { method: 'DELETE' });
}

export async function saveResource<T extends ResourceRecord>(
  categoryId: string,
  type: ResourceType,
  input: Partial<T> & Record<string, unknown>,
  id?: string,
): Promise<T> {
  const payload = await request<{ data: T }>(
    `/api/categories/${encodeURIComponent(categoryId)}/${type}${id ? `/${encodeURIComponent(id)}` : ''}`,
    { method: id ? 'PATCH' : 'POST', body: JSON.stringify(input) },
  );
  return payload.data;
}

export async function deleteResource(categoryId: string, type: ResourceType, id: string): Promise<void> {
  await request(`/api/categories/${encodeURIComponent(categoryId)}/${type}/${encodeURIComponent(id)}`, { method: 'DELETE' });
}

export async function promoteChannelAdmin(categoryId: string, channelId: string, userId: string, permissions: ChannelAdminPermissions): Promise<void> {
  await request(`/api/categories/${encodeURIComponent(categoryId)}/channels/${encodeURIComponent(channelId)}/admins`, {
    method: 'POST',
    body: JSON.stringify({ userId, permissions }),
  });
}

export async function getChannelCleanup(categoryId: string): Promise<ChannelCleanupSettings> {
  const payload = await request<{ data: ChannelCleanupSettings }>(`/api/categories/${encodeURIComponent(categoryId)}/ad-cleanup`);
  return payload.data;
}

export async function saveChannelCleanupMode(categoryId: string, mode: AdCleanupMode): Promise<ChannelCleanupSettings> {
  const payload = await request<{ data: ChannelCleanupSettings }>(`/api/categories/${encodeURIComponent(categoryId)}/ad-cleanup`, {
    method: 'PUT',
    body: JSON.stringify({ mode }),
  });
  return payload.data;
}

export async function reconnectChannelCleanup(categoryId: string): Promise<ChannelCleanupSettings> {
  const payload = await request<{ data: ChannelCleanupSettings }>(`/api/categories/${encodeURIComponent(categoryId)}/ad-cleanup/webhook`, { method: 'POST' });
  return payload.data;
}

export async function saveCleanupLogRetention(categoryId: string, retentionDays: number): Promise<ChannelCleanupSettings> {
  const payload = await request<{ data: ChannelCleanupSettings }>(`/api/categories/${encodeURIComponent(categoryId)}/ad-cleanup/logs`, {
    method: 'PUT',
    body: JSON.stringify({ retentionDays }),
  });
  return payload.data;
}

export async function clearChannelCleanupLogs(categoryId: string): Promise<ChannelCleanupSettings> {
  const payload = await request<{ data: ChannelCleanupSettings }>(`/api/categories/${encodeURIComponent(categoryId)}/ad-cleanup/logs`, { method: 'DELETE' });
  return payload.data;
}

export async function createAdBlockRule(categoryId: string, input: { matchType: AdBlockMatchType; pattern: string }): Promise<AdBlockRule> {
  const payload = await request<{ data: AdBlockRule }>(`/api/categories/${encodeURIComponent(categoryId)}/ad-cleanup/rules`, {
    method: 'POST',
    body: JSON.stringify(input),
  });
  return payload.data;
}

export async function updateAdBlockRule(categoryId: string, ruleId: string, input: { enabled?: boolean }): Promise<AdBlockRule> {
  const payload = await request<{ data: AdBlockRule }>(`/api/categories/${encodeURIComponent(categoryId)}/ad-cleanup/rules/${encodeURIComponent(ruleId)}`, {
    method: 'PATCH',
    body: JSON.stringify(input),
  });
  return payload.data;
}

export async function deleteAdBlockRule(categoryId: string, ruleId: string): Promise<void> {
  await request(`/api/categories/${encodeURIComponent(categoryId)}/ad-cleanup/rules/${encodeURIComponent(ruleId)}`, { method: 'DELETE' });
}
