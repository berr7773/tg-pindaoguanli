export type ResourceType = 'bots' | 'channels' | 'button-templates';

export type ResourceStatus = 'ACTIVE' | 'INACTIVE' | 'PENDING' | 'ERROR';

export interface Bot {
  id: string;
  categoryId: string;
  name: string;
  username: string | null;
  tokenHint: string | null;
  status: ResourceStatus;
  updatedAt: string;
}

export interface Button {
  id: string;
  categoryId: string;
  name: string;
  label: string;
  url: string;
  sortOrder: number;
  status: ResourceStatus;
  updatedAt: string;
}

export interface Channel {
  id: string;
  categoryId: string;
  name: string;
  username: string | null;
  chatId: string;
  accountKey: string | null;
  isCollected: boolean;
  adCleanupEnabled: boolean;
  replacePreviousPush: boolean;
  pushTtlMinutes: number | null;
  status: ResourceStatus;
  updatedAt: string;
}

export interface ChannelAdminPermissions {
  isAnonymous: boolean;
  canPostMessages: boolean;
  canEditMessages: boolean;
  canDeleteMessages: boolean;
  canChangeInfo: boolean;
  canInviteUsers: boolean;
  canRestrictMembers: boolean;
  canManageVideoChats: boolean;
  canPostStories: boolean;
  canEditStories: boolean;
  canDeleteStories: boolean;
  canManageDirectMessages: boolean;
  canSendWelcomeMessages: boolean;
  canPromoteMembers: boolean;
}

export interface ButtonTemplate {
  id: string;
  categoryId: string;
  name: string;
  description: string | null;
  buttons: Array<{ label: string; url: string; sortOrder?: number }>;
  silent: boolean;
  status: ResourceStatus;
  updatedAt: string;
}

export type ContentFormat = 'BRIEF' | 'STEPS' | 'PITFALLS' | 'COMPARE' | 'TROUBLESHOOT';

export interface Category {
  id: string;
  parentId: string | null;
  name: string;
  description: string | null;
  color: string;
  status: 'RUNNING' | 'PAUSED' | 'DRAFT';
  contentPrompt: string | null;
  contentFormat: ContentFormat | null;
  publishIntervalHours: number;
  updatedAt: string;
  bots: Bot[];
  buttons: Button[];
  channels: Channel[];
  buttonTemplates: ButtonTemplate[];
}

export type ResourceRecord = Bot | Button | Channel | ButtonTemplate;

export interface UserAccount {
  id: string;
  username: string;
  displayName: string;
  workspaceId: string;
  status: 'ACTIVE' | 'DISABLED';
  isSuperAdmin: boolean;
  createdAt: string;
}

export interface CurrentUser {
  id: string;
  username: string;
  displayName: string;
  source: 'password';
  isSuperAdmin: boolean;
  workspaceId: string;
}

export interface UiTheme {
  sidebarBg: string;
  sidebarText: string;
  sidebarAccent: string;
}

export interface MediaLibrarySettings {
  configured: boolean;
  enabled: boolean;
  endpoint: string;
  region: string;
  bucket: string;
  accessKeyHint: string;
  secretHint: string;
  publicBaseUrl: string;
  forcePathStyle: boolean;
  updatedAt: string | null;
}

export interface MediaLibraryInput {
  enabled: boolean;
  endpoint: string;
  region: string;
  bucket: string;
  accessKeyId?: string;
  secretAccessKey?: string;
  publicBaseUrl?: string;
  forcePathStyle: boolean;
}

export interface AiSettings {
  thumbnailWidth: number;
  thumbnailHeight: number;
  hasApiKey: boolean;
  hasTextKey: boolean;
  hasImageKey: boolean;
  updatedAt?: string;
  keys: AiApiKey[];
  summary: {
    totalKeys: number;
    activeKeys: number;
    totalConcurrency: number;
    runningCount: number;
    queuedCount: number;
  };
}

export type AiKeyKind = 'TEXT' | 'IMAGE';
export type AiTextProtocol = 'OPENAI_CHAT' | 'ANTHROPIC_MESSAGES' | 'GOOGLE_GEMINI';
export type AiImageProtocol = 'OPENAI_IMAGES' | 'GOOGLE_GEMINI' | 'ALIYUN_DASHSCOPE';

export interface AiApiKey {
  id: string;
  kind: AiKeyKind;
  protocol: AiTextProtocol | AiImageProtocol;
  model: string;
  apiUrl: string;
  keyHint: string;
  maxConcurrency: number;
  runningCount: number;
  availableConcurrency: number;
  status: 'ACTIVE' | 'INACTIVE';
  createdAt: string;
  updatedAt: string;
}

export type AiStatus = 'QUEUED' | 'RUNNING' | 'COMPLETED' | 'FAILED';

export interface AiJobState {
  status: AiStatus;
  aiKeyId: string | null;
  attemptCount: number;
  errorMessage: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  updatedAt: string;
  createdAt: string;
}

export interface AiTitle extends AiJobState {
  id: string;
  categoryId: string;
  title: string;
  topic: string;
  articleId: string | null;
  articleStatus: AiStatus | null;
  articleErrorMessage: string | null;
}

export interface AiArticle extends AiJobState {
  id: string;
  categoryId: string;
  titleId: string;
  title: string;
  content: string;
  thumbnailId: string | null;
  thumbnailStatus: AiStatus | null;
  thumbnailErrorMessage: string | null;
  thumbnailAssetUrl: string | null;
}

export interface AiThumbnail extends AiJobState {
  id: string;
  categoryId: string;
  articleId: string;
  articleTitle: string;
  prompt: string;
  assetUrl: string;
  providerStatus: string | null;
}

export interface AiWorkspace {
  titles: AiTitle[];
  articles: AiArticle[];
  thumbnails: AiThumbnail[];
}

export interface ComposedPost {
  id: string;
  categoryId: string;
  title: string;
  content: string;
  thumbnailUrl: string | null;
  buttons: Array<{ label: string; url: string }>;
  silent: boolean;
  channels: Array<{ id?: string; name: string; username: string | null; chatId: string }>;
  assignedChannel: { id?: string; name: string; username: string | null; chatId: string } | null;
  deliveryStatus: 'UNSENT' | 'SENDING' | 'FAILED' | 'SENT';
  publishError: string | null;
  publishAttemptCount: number;
  createdAt: string;
  publishedAt: string | null;
  kind?: 'article' | 'ad';
}

export interface AdPost {
  id: string;
  categoryId: string;
  name: string;
  content: string;
  imageUrl: string;
  buttons: Array<{ label: string; url: string }>;
  status: 'ACTIVE' | 'INACTIVE';
  lastPublishedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface AdPoolSettings {
  enabled: boolean;
  intervalHours: number;
  lastPublishedAt: string | null;
  nextEligibleAt: string | null;
}

export type AdCleanupMode = 'OFF' | 'OBSERVE' | 'DELETE';
export type AdBlockMatchType = 'BUTTON_URL' | 'KEYWORD' | 'AUTHOR_SIGNATURE' | 'FULL_TEXT';

export interface AdBlockRule {
  id: string;
  categoryId: string;
  matchType: AdBlockMatchType;
  pattern: string;
  enabled: boolean;
  updatedAt: string;
}

export interface ChannelCleanupLog {
  id: string;
  channelId: string;
  channelName: string;
  chatId: string;
  messageId: string;
  action: 'OBSERVED' | 'DELETED' | 'FAILED' | 'PENDING';
  reason: string;
  snippet: string | null;
  createdAt: string;
}

export interface ChannelCleanupSettings {
  mode: AdCleanupMode;
  webhookReady: boolean;
  webhookMessage: string | null;
  logRetentionDays: number;
  rules: AdBlockRule[];
  logs: ChannelCleanupLog[];
}

export interface PublishSchedule {
  intervalHours: number;
  lastPublishedAt: string | null;
  nextEligibleAt: string | null;
}

export interface PublishResult {
  sent: Array<{ name: string; chatId: string }>;
  failed: Array<{ name: string; chatId: string; message: string }>;
  truncated: boolean;
  publishedAt: string | null;
}

export interface GenerationLog {
  id: string;
  categoryId: string;
  categoryName: string;
  stage: 'TITLE' | 'ARTICLE' | 'THUMBNAIL';
  status: 'SUCCESS' | 'FAILED';
  itemName: string | null;
  message: string;
  createdAt: string;
}

export type AiTaskView = 'queue' | 'success' | 'failed';

export interface AiTaskRecord {
  id: string;
  categoryId: string;
  categoryName: string;
  stage: 'TITLE' | 'ARTICLE' | 'THUMBNAIL';
  status: AiStatus;
  itemName: string;
  message: string | null;
  aiKeyId: string | null;
  aiKeyHint: string | null;
  attemptCount: number;
  queuePosition: number | null;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
}

export interface AiTaskSummary {
  queued: number;
  running: number;
  completed: number;
  failed: number;
}
