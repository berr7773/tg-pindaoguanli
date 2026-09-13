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
  status: ResourceStatus;
  updatedAt: string;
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

export interface AiSettings {
  provider: 'ALIYUN';
  baseUrl: string;
  textModel: string;
  imageModel: string;
  thumbnailWidth: number;
  thumbnailHeight: number;
  hasApiKey: boolean;
  updatedAt?: string;
}

export type AiStatus = 'QUEUED' | 'RUNNING' | 'COMPLETED' | 'FAILED';

export interface AiTitle {
  id: string;
  categoryId: string;
  title: string;
  topic: string;
  status: AiStatus;
  createdAt: string;
}

export interface AiArticle {
  id: string;
  categoryId: string;
  titleId: string;
  title: string;
  content: string;
  status: AiStatus;
  createdAt: string;
}

export interface AiThumbnail {
  id: string;
  categoryId: string;
  articleId: string;
  articleTitle: string;
  prompt: string;
  assetUrl: string;
  status: AiStatus;
  createdAt: string;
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
  channels: Array<{ name: string; username: string | null; chatId: string }>;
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
  intervalDays: number;
  lastPublishedAt: string | null;
  nextEligibleAt: string | null;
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
