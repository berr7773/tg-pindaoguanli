import { useEffect, useMemo, useState } from 'react';
import {
  App as AntApp,
  Avatar,
  Button,
  Card,
  Col,
  Drawer,
  Empty,
  Form,
  Input,
  InputNumber,
  Layout,
  List,
  Modal,
  Popconfirm,
  Row,
  Select,
  Space,
  Spin,
  Switch,
  Table,
  Tag,
  Tooltip,
  Typography,
} from 'antd';
import {
  AppstoreOutlined,
  BellOutlined,
  DeleteOutlined,
  EditOutlined,
  FileSearchOutlined,
  LockOutlined,
  LogoutOutlined,
  MenuFoldOutlined,
  MenuUnfoldOutlined,
  PlusOutlined,
  SendOutlined,
  SettingOutlined,
  TeamOutlined,
  UserAddOutlined,
  UserOutlined,
} from '@ant-design/icons';
import { clearAiTaskLogs, createAiApiKey, createUser, deleteAiApiKey, deleteAiTaskLogs, deleteCategory, deleteResource, deleteUser, describePublishResult, getAiSettings, getAiTasks, getAuthStatus, getCategories, getCurrentUser, getMediaSettings, getUiSettings, getUsers, login, logout, publishAdPost, publishComposedPost, retryAiTasks, saveAiSettings, saveCategory, saveMediaSettings, saveResource, saveUiSettings, setTenantId, setupAdmin, testMediaSettings, updateAiApiKey, updateUser } from './api';
import AiTaskLogPanel from './components/AiTaskLogPanel';
import BrandLogo from './components/BrandLogo';
import CategoryTreeNav from './components/CategoryTreeNav';
import { CategoryOverview, PrimaryCategoryWorkspace, SecondaryCategoryWorkspace } from './components/CategoryWorkspaces';
import SystemSettingsPanel from './components/SystemSettingsPanel';
import { resourceList, resourceMeta, resourceSummary, resourceTitle, statusTag } from './components/categoryDisplay';
import { TelegramButtonGrid, TemplateSendPreview } from './components/TelegramButtonGrid';
import type { AiApiKey, AiSettings, AiTaskRecord, AiTaskSummary, AiTaskView, ButtonTemplate, Category, Channel, ComposedPost, ContentFormat, CurrentUser, MediaLibraryInput, MediaLibrarySettings, ResourceStatus, ResourceType, Bot, UiTheme, UserAccount } from './types';
import { contentFormats, primaryPromptPlaceholder, secondaryPromptPlaceholder } from './contentPrompt';
import { defaultUiTheme, sidebarCssVars } from './uiTheme';

const { Header, Sider, Content } = Layout;
const { Text, Title } = Typography;

type ResourceFormValues = {
  name: string;
  username?: string;
  chatId?: string;
  accountKey?: string;
  isCollected?: boolean;
  token?: string;
  description?: string;
  templateButtons?: Array<{ label: string; url: string; sortOrder?: number }>;
  silent?: boolean;
  status?: ResourceStatus;
};

export default function App() {
  const { message } = AntApp.useApp();
  const [categories, setCategories] = useState<Category[]>([]);
  const [users, setUsers] = useState<UserAccount[]>([]);
  const [currentUser, setCurrentUser] = useState<CurrentUser>();
  const [authChecking, setAuthChecking] = useState(true);
  const [needsSetup, setNeedsSetup] = useState(false);
  const [authSubmitting, setAuthSubmitting] = useState(false);
  const [loginForm] = Form.useForm<{ username: string; password: string }>();
  const [setupForm] = Form.useForm<{ username: string; displayName: string; password: string; confirmPassword: string }>();
  const [activeWorkspaceId, setActiveWorkspaceId] = useState(() => localStorage.getItem('tg-active-tenant') || 'default');
  const [activeMenu, setActiveMenu] = useState<'categories' | 'users' | 'settings' | 'generation-logs'>('categories');
  const [loading, setLoading] = useState(true);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [activeCategoryId, setActiveCategoryId] = useState<string>();
  const [categoryModalOpen, setCategoryModalOpen] = useState(false);
  const [editingCategory, setEditingCategory] = useState<Category | null>(null);
  const [categoryForm] = Form.useForm<{ name: string; parentId?: string | null; description?: string; color: string; status: Category['status']; contentPrompt?: string; contentFormat?: ContentFormat | null; publishIntervalHours?: number }>();
  const categoryParentId = Form.useWatch('parentId', categoryForm);
  const isSecondaryCategoryForm = Boolean(categoryParentId);
  const [resourceEditor, setResourceEditor] = useState<{ categoryId: string; type: ResourceType } | null>(null);
  const [resourceEditingId, setResourceEditingId] = useState<string>();
  const [resourceForm] = Form.useForm<ResourceFormValues>();
  const [resourceSaving, setResourceSaving] = useState(false);
  const [previewPost, setPreviewPost] = useState<ComposedPost | null>(null);
  const [previewPublishing, setPreviewPublishing] = useState(false);
  const [postsTick, setPostsTick] = useState(0);
  const [userModalOpen, setUserModalOpen] = useState(false);
  const [editingUser, setEditingUser] = useState<UserAccount | null>(null);
  const [userForm] = Form.useForm<{ username: string; displayName: string; password: string }>();
  const [aiSettings, setAiSettings] = useState<AiSettings>();
  const [aiSettingsLoading, setAiSettingsLoading] = useState(false);
  const [savedUiTheme, setSavedUiTheme] = useState<UiTheme>(defaultUiTheme);
  const [uiTheme, setUiTheme] = useState<UiTheme>(defaultUiTheme);
  const [appearanceSaving, setAppearanceSaving] = useState(false);
  const [mediaSettings, setMediaSettings] = useState<MediaLibrarySettings>();
  const [mediaLoading, setMediaLoading] = useState(false);
  const [mediaSaving, setMediaSaving] = useState(false);
  const [mediaTesting, setMediaTesting] = useState(false);
  const [aiTasks, setAiTasks] = useState<AiTaskRecord[]>([]);
  const [aiTaskView, setAiTaskView] = useState<AiTaskView>('queue');
  const [aiTaskSummary, setAiTaskSummary] = useState<AiTaskSummary>({ queued: 0, running: 0, completed: 0, failed: 0 });
  const [logsLoading, setLogsLoading] = useState(false);
  const [logsPage, setLogsPage] = useState(1);
  const [logsPageSize, setLogsPageSize] = useState(20);
  const [logsTotal, setLogsTotal] = useState(0);
  const [retryingTaskId, setRetryingTaskId] = useState<string>();
  const [logsRetrying, setLogsRetrying] = useState(false);
  const [logsDeleting, setLogsDeleting] = useState(false);
  const [expandedPrimaryIds, setExpandedPrimaryIds] = useState<string[]>([]);

  const activeCategory = useMemo(() => categories.find((category) => category.id === activeCategoryId), [activeCategoryId, categories]);
  const parentCategory = useMemo(
    () => (activeCategory?.parentId ? categories.find((item) => item.id === activeCategory.parentId) : undefined),
    [activeCategory, categories],
  );
  const primaryCategories = useMemo(() => categories.filter((category) => !category.parentId), [categories]);
  const secondaryCategories = (parentId: string) => categories.filter((category) => category.parentId === parentId);

  function openCategoryOverview() {
    setActiveMenu('categories');
    setActiveCategoryId(undefined);
  }

  function selectCategory(id: string, options?: { expand?: boolean }) {
    if (!id) {
      openCategoryOverview();
      return;
    }
    setActiveCategoryId(id);
    setActiveMenu('categories');
    const item = categories.find((category) => category.id === id);
    const parentId = item?.parentId;
    if (options?.expand === false || !parentId) return;
    setExpandedPrimaryIds((ids) => (ids.includes(parentId) ? ids : [...ids, parentId]));
  }

  function togglePrimaryNav(id: string) {
    setExpandedPrimaryIds((ids) => (ids.includes(id) ? ids.filter((item) => item !== id) : [...ids, id]));
  }

  async function refresh(preferredId?: string, showSpinner?: boolean) {
    const shouldSpin = showSpinner ?? categories.length === 0;
    if (shouldSpin) setLoading(true);
    try {
      const next = await getCategories();
      setCategories(next);
      setActiveCategoryId((current) => {
        const target = preferredId ?? current;
        if (target && next.some((item) => item.id === target)) return target;
        return undefined;
      });
      setExpandedPrimaryIds((ids) => {
        const primaryIds = next.filter((item) => !item.parentId).map((item) => item.id);
        const kept = ids.filter((id) => primaryIds.includes(id));
        const base = kept.length ? kept : primaryIds;
        const preferred = preferredId ? next.find((item) => item.id === preferredId) : undefined;
        const expandId = preferred?.parentId ?? preferred?.id;
        if (expandId && primaryIds.includes(expandId) && !base.includes(expandId)) return [...base, expandId];
        return base;
      });
    } catch (error) {
      message.error(error instanceof Error ? error.message : '分类加载失败');
    } finally {
      setLoading(false);
    }
  }

  async function loadAuthenticatedWorkspace(user?: CurrentUser) {
    const resolvedUser = user ?? await getCurrentUser();
    const next = await getUsers();
    setUsers(next);
    setCurrentUser(resolvedUser);
    const availableWorkspaceId = resolvedUser.isSuperAdmin
      ? (next.some((item) => item.workspaceId === activeWorkspaceId) ? activeWorkspaceId : resolvedUser.workspaceId)
      : resolvedUser.workspaceId;
    if (availableWorkspaceId) {
      setActiveWorkspaceId(availableWorkspaceId);
      setTenantId(availableWorkspaceId);
      const theme = await getUiSettings().catch(() => defaultUiTheme);
      setSavedUiTheme(theme);
      setUiTheme(theme);
      await refresh(undefined, true);
    } else {
      setCategories([]);
      setLoading(false);
    }
  }

  useEffect(() => {
    void getCurrentUser().then(async (user) => {
      await loadAuthenticatedWorkspace(user);
    }).catch(async () => {
      const status = await getAuthStatus();
      setNeedsSetup(status.needsSetup);
      setLoading(false);
    }).finally(() => setAuthChecking(false));
  }, []);

  useEffect(() => {
    if (activeMenu !== 'settings') setUiTheme(savedUiTheme);
  }, [activeMenu, savedUiTheme]);

  useEffect(() => {
    if (activeMenu !== 'generation-logs' || aiTaskView !== 'queue') return;
    const timer = window.setInterval(() => {
      void getAiTasks('queue', logsPage, logsPageSize).then((result) => {
        setAiTasks(result.data);
        setAiTaskSummary(result.summary);
        setLogsTotal(result.pagination.total);
      }).catch(() => undefined);
    }, 5_000);
    return () => window.clearInterval(timer);
  }, [activeMenu, activeWorkspaceId, aiTaskView, logsPage, logsPageSize]);

  async function submitLogin() {
    const values = await loginForm.validateFields();
    setAuthSubmitting(true);
    try {
      await login(values);
      await loadAuthenticatedWorkspace();
      message.success('登录成功');
    } catch (error) {
      message.error(error instanceof Error ? error.message : '登录失败');
    } finally {
      setAuthSubmitting(false);
    }
  }

  async function submitSetup() {
    const values = await setupForm.validateFields();
    if (values.password !== values.confirmPassword) { message.error('两次输入的密码不一致'); return; }
    setAuthSubmitting(true);
    try {
      await setupAdmin({ username: values.username, displayName: values.displayName, password: values.password });
      await login({ username: values.username, password: values.password });
      setNeedsSetup(false);
      await loadAuthenticatedWorkspace();
      message.success('总控账号已创建');
    } catch (error) {
      message.error(error instanceof Error ? error.message : '初始化失败');
    } finally {
      setAuthSubmitting(false);
    }
  }

  async function signOut() {
    await logout();
    setCurrentUser(undefined);
    setUsers([]);
    setCategories([]);
    setActiveMenu('categories');
    setNeedsSetup(false);
  }

  function switchWorkspace(workspaceId: string) {
    setActiveWorkspaceId(workspaceId);
    setTenantId(workspaceId);
    setPreviewPost(null);
    void refresh(undefined, true);
    if (activeMenu === 'settings') void openSystemSettings();
    if (activeMenu === 'generation-logs') void openGenerationTasks(aiTaskView, 1, logsPageSize);
  }

  function openCreateUser() {
    setEditingUser(null);
    userForm.resetFields();
    setUserModalOpen(true);
  }

  function openEditUser(user: UserAccount) {
    setEditingUser(user);
    userForm.resetFields();
    userForm.setFieldsValue({ displayName: user.displayName, username: user.username, password: undefined });
    setUserModalOpen(true);
  }

  async function submitUser() {
    const values = await userForm.validateFields();
    try {
      if (editingUser) {
        const updated = await updateUser(editingUser.id, {
          username: values.username,
          displayName: values.displayName,
          ...(values.password ? { password: values.password } : {}),
        });
        setUsers(await getUsers());
        if (currentUser?.id === updated.id) {
          setCurrentUser({ ...currentUser, username: updated.username, displayName: updated.displayName });
        }
        setUserModalOpen(false);
        setEditingUser(null);
        userForm.resetFields();
        message.success(values.password ? '用户已更新，新密码已生效' : '用户已更新');
        return;
      }
      const created = await createUser(values);
      setUsers(await getUsers());
      setUserModalOpen(false);
      userForm.resetFields();
      switchWorkspace(created.workspaceId);
      setActiveMenu('categories');
      message.success('用户已创建，已进入该用户的数据');
    } catch (error) {
      message.error(error instanceof Error ? error.message : (editingUser ? '用户更新失败' : '用户创建失败'));
    }
  }

  async function removeUser(user: UserAccount) {
    try {
      await deleteUser(user.id);
      const next = await getUsers();
      setUsers(next);
      if (user.workspaceId === activeWorkspaceId && currentUser) {
        switchWorkspace(currentUser.workspaceId);
      }
      setActiveMenu('users');
      message.success('用户及其全部数据已永久删除');
    } catch (error) {
      message.error(error instanceof Error ? error.message : '用户删除失败');
    }
  }

  async function openSystemSettings() {
    setActiveMenu('settings');
    setUiTheme(savedUiTheme);
    setAiSettingsLoading(true);
    setMediaLoading(true);
    const [settingsResult, mediaResult] = await Promise.allSettled([getAiSettings(), getMediaSettings()]);
    if (settingsResult.status === 'fulfilled') setAiSettings(settingsResult.value);
    else message.error(settingsResult.reason instanceof Error ? settingsResult.reason.message : 'AI 配置加载失败');
    if (mediaResult.status === 'fulfilled') setMediaSettings(mediaResult.value);
    else message.error(mediaResult.reason instanceof Error ? mediaResult.reason.message : '图库配置加载失败');
    setAiSettingsLoading(false);
    setMediaLoading(false);
  }

  async function submitAppearance(theme: UiTheme) {
    setAppearanceSaving(true);
    try {
      const saved = await saveUiSettings(theme);
      setSavedUiTheme(saved);
      setUiTheme(saved);
      message.success('侧栏外观已保存');
    } catch (error) { message.error(error instanceof Error ? error.message : '外观保存失败'); }
    finally { setAppearanceSaving(false); }
  }

  async function submitMediaSettings(values: MediaLibraryInput) {
    setMediaSaving(true);
    try {
      const saved = await saveMediaSettings(values);
      setMediaSettings(saved);
      message.success('图库配置已保存，所有用户共用这一套 R2');
    } catch (error) {
      message.error(error instanceof Error ? error.message : '图库保存失败');
    } finally {
      setMediaSaving(false);
    }
  }

  async function testMediaConnection(values: MediaLibraryInput) {
    setMediaTesting(true);
    try {
      await testMediaSettings(values);
      message.success('已连上 Cloudflare R2');
    } catch (error) {
      message.error(error instanceof Error ? error.message : '图库连接失败');
    } finally {
      setMediaTesting(false);
    }
  }

  async function submitAiSettings(values: { thumbnailWidth: number; thumbnailHeight: number }) {
    setAiSettingsLoading(true);
    try {
      await saveAiSettings(values);
      message.success('AI 公共配置已保存');
      const settings = await getAiSettings();
      setAiSettings(settings);
    } catch (error) { message.error(error instanceof Error ? error.message : 'AI 配置保存失败'); }
    finally { setAiSettingsLoading(false); }
  }

  async function addAiKey(values: { kind: AiApiKey['kind']; protocol: AiApiKey['protocol']; model: string; apiUrl: string; apiKey: string; maxConcurrency: number; status: 'ACTIVE' | 'INACTIVE' }) {
    try {
      await createAiApiKey(values);
      setAiSettings(await getAiSettings());
      message.success(values.kind === 'IMAGE' ? '图片接口已添加' : '文本接口已添加');
    } catch (error) {
      message.error(error instanceof Error ? error.message : 'AI 接口添加失败');
      throw error;
    }
  }

  async function editAiKey(keyId: string, values: { protocol?: AiApiKey['protocol']; model?: string; apiUrl?: string; apiKey?: string; maxConcurrency?: number; status?: 'ACTIVE' | 'INACTIVE' }) {
    try {
      await updateAiApiKey(keyId, values);
      setAiSettings(await getAiSettings());
      message.success('AI 接口已更新');
    } catch (error) {
      message.error(error instanceof Error ? error.message : 'AI 接口更新失败');
      throw error;
    }
  }

  async function removeAiKey(keyId: string) {
    try {
      await deleteAiApiKey(keyId);
      setAiSettings(await getAiSettings());
      message.success('AI 接口已删除');
    } catch (error) {
      message.error(error instanceof Error ? error.message : 'AI 接口删除失败');
      throw error;
    }
  }

  async function openGenerationTasks(view: AiTaskView = aiTaskView, page = 1, pageSize = logsPageSize) {
    setActiveMenu('generation-logs'); setAiTaskView(view); setLogsLoading(true);
    try {
      const result = await getAiTasks(view, page, pageSize);
      setAiTasks(result.data);
      setAiTaskSummary(result.summary);
      setLogsPage(result.pagination.page);
      setLogsPageSize(result.pagination.pageSize);
      setLogsTotal(result.pagination.total);
    }
    catch (error) { message.error(error instanceof Error ? error.message : 'AI 任务加载失败'); }
    finally { setLogsLoading(false); }
  }

  async function retryFailedTasks(tasks: AiTaskRecord[]) {
    if (!tasks.length) return false;
    setLogsRetrying(true);
    setRetryingTaskId(tasks.length === 1 ? tasks[0]!.id : undefined);
    try {
      const result = await retryAiTasks(tasks.map(({ id, stage }) => ({ id, stage })));
      if (result.skipped) message.warning(`${result.retried} 条任务已重新排队，${result.skipped} 条状态已变化并跳过`);
      else message.success(`${result.retried} 条任务已重新加入队列`);
      await openGenerationTasks('queue', 1, logsPageSize);
      return true;
    } catch (error) {
      message.error(error instanceof Error ? error.message : '任务重试失败');
      return false;
    } finally {
      setRetryingTaskId(undefined);
      setLogsRetrying(false);
    }
  }

  async function deleteTaskLogs(tasks: AiTaskRecord[]) {
    setLogsDeleting(true);
    try {
      const result = await deleteAiTaskLogs(tasks.map(({ id, stage }) => ({ id, stage })));
      message.success(`已删除 ${result.deleted} 条任务日志`);
      await openGenerationTasks(aiTaskView, 1, logsPageSize);
    } catch (error) {
      message.error(error instanceof Error ? error.message : '任务日志删除失败');
    } finally {
      setLogsDeleting(false);
    }
  }

  async function clearTaskLogs() {
    setLogsDeleting(true);
    try {
      const result = await clearAiTaskLogs();
      message.success(result.deleted ? `已清空 ${result.deleted} 条任务日志` : '当前没有可清空的任务日志');
      await openGenerationTasks(aiTaskView, 1, logsPageSize);
    } catch (error) {
      message.error(error instanceof Error ? error.message : '任务日志清空失败');
    } finally {
      setLogsDeleting(false);
    }
  }

  function openCategory(category?: Category, parentId?: string) {
    setEditingCategory(category ?? null);
    categoryForm.resetFields();
    categoryForm.setFieldsValue(category ? {
      name: category.name,
      parentId: category.parentId,
      description: category.description ?? '',
      color: category.color,
      status: category.status,
      contentPrompt: category.contentPrompt ?? '',
      contentFormat: category.contentFormat ?? (category.parentId ? 'STEPS' : null),
      publishIntervalHours: category.publishIntervalHours ?? 0,
    } : {
      parentId: parentId ?? null,
      color: parentId ? categories.find((item) => item.id === parentId)?.color ?? '#246bfe' : '#246bfe',
      status: 'RUNNING',
      contentPrompt: '',
      contentFormat: parentId ? 'STEPS' : null,
      publishIntervalHours: parentId ? 0 : 0,
    });
    setCategoryModalOpen(true);
  }

  async function submitCategory() {
    const values = await categoryForm.validateFields();
    try {
      const saved = await saveCategory({
        ...values,
        contentPrompt: values.contentPrompt?.trim() || null,
        contentFormat: values.parentId ? (values.contentFormat ?? 'STEPS') : null,
        publishIntervalHours: values.parentId ? (values.publishIntervalHours ?? 0) : 0,
      }, editingCategory?.id);
      message.success(editingCategory ? '分类已更新' : '分类已创建');
      setCategoryModalOpen(false);
      setActiveMenu('categories');
      await refresh(saved.id);
    } catch (error) {
      message.error(error instanceof Error ? error.message : '保存失败');
    }
  }

  async function removeCategory(category: Category) {
    try {
      await deleteCategory(category.id);
      message.success('分类已删除');
      await refresh(category.parentId ?? undefined);
    } catch (error) {
      message.error(error instanceof Error ? error.message : '删除失败');
    }
  }

  function confirmRemoveCategory(category: Category) {
    Modal.confirm({
      title: `删除分类“${category.name}”？`,
      content: category.parentId ? '该二级分类下的频道、内容和帖子会被永久删除。' : '该一级分类、全部二级分类、机器人、按钮模板、频道和内容都会被永久删除。',
      okText: '删除',
      cancelText: '取消',
      okButtonProps: { danger: true },
      onOk: () => removeCategory(category),
    });
  }

  async function publishPreview() {
    if (!previewPost) return;
    if (previewPost.kind !== 'ad' && (previewPost.publishedAt || previewPost.deliveryStatus === 'SENT')) {
      message.warning('该帖子已经发送过，不能重复发送');
      return;
    }
    if (!previewPost.channels.length) {
      message.warning('还没有符合条件的启用频道，无法发布');
      return;
    }
    setPreviewPublishing(true);
    try {
      const result = previewPost.kind === 'ad'
        ? await publishAdPost(previewPost.categoryId, previewPost.id)
        : await publishComposedPost(previewPost.categoryId, previewPost.id);
      const sentChannel = result.sent[0];
      setPreviewPost({
        ...previewPost,
        publishedAt: result.publishedAt,
        deliveryStatus: previewPost.kind === 'ad' ? previewPost.deliveryStatus : 'SENT',
        assignedChannel: previewPost.kind === 'ad' || !sentChannel
          ? previewPost.assignedChannel
          : { name: sentChannel.name, username: null, chatId: sentChannel.chatId },
        publishError: null,
      });
      setPostsTick((tick) => tick + 1);
      const described = describePublishResult(result);
      if (described.type === 'success') message.success(described.text);
      else message.warning(described.text);
    } catch (error) {
      message.error(error instanceof Error ? error.message : '发布失败');
    } finally {
      setPreviewPublishing(false);
    }
  }

  function openResourceEditor(category: Category, type: ResourceType, resourceId?: string) {
    setResourceEditor({ categoryId: category.id, type });
    setResourceEditingId(resourceId);
    resourceForm.resetFields();
    if (resourceId) {
      const resource = resourceList(category, type).find((item) => item.id === resourceId);
      if (resource) {
        const values: ResourceFormValues = { name: resource.name, status: resource.status };
        if (type === 'bots') Object.assign(values, { username: (resource as Bot).username ?? '', token: '' });
        if (type === 'channels') Object.assign(values, { username: (resource as Channel).username ?? '', chatId: (resource as Channel).chatId, accountKey: (resource as Channel).accountKey ?? '', isCollected: (resource as Channel).isCollected });
        if (type === 'button-templates') Object.assign(values, { description: (resource as ButtonTemplate).description ?? '', silent: Boolean((resource as ButtonTemplate).silent), templateButtons: (resource as ButtonTemplate).buttons });
        resourceForm.setFieldsValue(values);
      }
    } else if (type === 'button-templates') {
      resourceForm.setFieldsValue({ status: 'ACTIVE', silent: false, templateButtons: [{ label: '查看详情', url: 'https://example.com', sortOrder: 0 }] });
    } else if (type === 'channels') {
      resourceForm.setFieldsValue({ status: 'ACTIVE', isCollected: false });
    } else {
      resourceForm.setFieldsValue({ status: 'ACTIVE' });
    }
  }

  function closeResourceEditor() {
    setResourceEditor(null);
    setResourceEditingId(undefined);
    resourceForm.resetFields();
  }

  async function submitResource() {
    if (!resourceEditor) return;
    const values = await resourceForm.validateFields();
    const { type, categoryId } = resourceEditor;
    let input: Record<string, unknown> = { name: values.name, status: values.status ?? 'ACTIVE' };
    if (type === 'bots') input = { name: values.name, token: values.token || undefined };
    if (type === 'channels') input = { ...input, username: values.username || null, chatId: values.chatId, accountKey: values.accountKey?.trim() || null, isCollected: Boolean(values.isCollected) };
    if (type === 'button-templates') {
      input = { ...input, description: values.description || null, silent: Boolean(values.silent), buttons: values.templateButtons ?? [] };
    }
    setResourceSaving(true);
    try {
      await saveResource(categoryId, type, input, resourceEditingId);
      message.success(resourceEditingId ? '资源已更新' : '资源已添加');
      await refresh(categoryId);
      resourceForm.resetFields();
      setResourceEditingId(undefined);
    } catch (error) {
      message.error(error instanceof Error ? error.message : '保存失败');
    } finally {
      setResourceSaving(false);
    }
  }

  async function removeResource(type: ResourceType, id: string) {
    if (!resourceEditor) return;
    try {
      await deleteResource(resourceEditor.categoryId, type, id);
      message.success('资源已删除');
      await refresh();
      if (resourceEditingId === id) { resourceForm.resetFields(); setResourceEditingId(undefined); }
    } catch (error) {
      message.error(error instanceof Error ? error.message : '删除失败');
    }
  }

  const editorCategory = resourceEditor ? categories.find((category) => category.id === resourceEditor.categoryId) : undefined;
  const editorMeta = resourceEditor ? resourceMeta.find((item) => item.type === resourceEditor.type) : undefined;
  const editorResources = editorCategory && resourceEditor ? resourceList(editorCategory, resourceEditor.type) : [];

  if (authChecking) return <div className="auth-shell"><Spin size="large" /></div>;

  if (!currentUser) return <div className="auth-shell"><Card className="auth-card" bordered={false}>
    <div className="auth-brand"><BrandLogo size={42} /><div><Title level={3}>频道运营中心</Title><Text type="secondary">账号密码登录 · 用户数据隔离</Text></div></div>
    {needsSetup ? <Form form={setupForm} layout="vertical" onFinish={() => void submitSetup()}>
      <Title level={5}>初始化总控账号</Title>
      <Form.Item name="displayName" label="显示名称" rules={[{ required: true, message: '请输入显示名称' }]}><Input prefix={<UserOutlined />} placeholder="总控管理员" /></Form.Item>
      <Form.Item name="username" label="登录账号" rules={[{ required: true, pattern: /^[a-zA-Z0-9_.-]{3,40}$/, message: '请输入 3-40 位字母、数字、点、横线或下划线' }]}><Input prefix={<UserOutlined />} autoComplete="username" placeholder="admin" /></Form.Item>
      <Form.Item name="password" label="登录密码" rules={[{ required: true, min: 8, message: '密码至少 8 位' }]}><Input.Password prefix={<LockOutlined />} autoComplete="new-password" placeholder="至少 8 位" /></Form.Item>
      <Form.Item name="confirmPassword" label="确认密码" rules={[{ required: true, message: '请再次输入密码' }]}><Input.Password prefix={<LockOutlined />} autoComplete="new-password" placeholder="再次输入密码" /></Form.Item>
      <Button type="primary" htmlType="submit" loading={authSubmitting} block>创建总控账号并登录</Button>
    </Form> : <Form form={loginForm} layout="vertical" onFinish={() => void submitLogin()}>
      <Title level={5}>登录</Title>
      <Form.Item name="username" label="账号" rules={[{ required: true, message: '请输入账号' }]}><Input prefix={<UserOutlined />} autoComplete="username" placeholder="请输入账号" /></Form.Item>
      <Form.Item name="password" label="密码" rules={[{ required: true, message: '请输入密码' }]}><Input.Password prefix={<LockOutlined />} autoComplete="current-password" placeholder="请输入密码" /></Form.Item>
      <Button type="primary" htmlType="submit" loading={authSubmitting} block>登录</Button>
    </Form>}
  </Card></div>;

  return <Layout className="app-shell" style={sidebarCssVars(uiTheme)}>
    <Sider width={256} collapsedWidth={72} collapsed={sidebarCollapsed} className="app-sider">
      <div className="brand"><BrandLogo />{!sidebarCollapsed && <div><div className="brand-title">频道运营中心</div><div className="brand-caption">CATEGORY CONSOLE</div></div>}</div>
      {!sidebarCollapsed && <div className="nav-label">工作区</div>}
      <nav className={`workspace-nav${sidebarCollapsed ? ' collapsed' : ''}`}>
        <Tooltip title={sidebarCollapsed ? '分类管理' : undefined} placement="right">
          <button
            type="button"
            className={`workspace-nav-item${activeMenu === 'categories' && !activeCategoryId ? ' active' : ''}`}
            onClick={openCategoryOverview}
          >
            <AppstoreOutlined />
            {!sidebarCollapsed && <span>分类管理</span>}
          </button>
        </Tooltip>
        {!sidebarCollapsed && (
          <CategoryTreeNav
            primaryCategories={primaryCategories}
            childrenOf={secondaryCategories}
            activeCategoryId={activeCategoryId}
            expandedIds={expandedPrimaryIds}
            onToggle={togglePrimaryNav}
            onSelect={selectCategory}
            onCreatePrimary={() => openCategory()}
          />
        )}
        <div className="workspace-nav-modules">
          <Tooltip title={sidebarCollapsed ? '生成日志' : undefined} placement="right">
            <button
              type="button"
              className={`workspace-nav-item${activeMenu === 'generation-logs' ? ' active' : ''}`}
              onClick={() => void openGenerationTasks('queue', 1, logsPageSize)}
            >
              <FileSearchOutlined />
              {!sidebarCollapsed && <span>生成日志</span>}
            </button>
          </Tooltip>
          {currentUser.isSuperAdmin && (
            <Tooltip title={sidebarCollapsed ? '用户管理' : undefined} placement="right">
              <button
                type="button"
                className={`workspace-nav-item${activeMenu === 'users' ? ' active' : ''}`}
                onClick={() => setActiveMenu('users')}
              >
                <TeamOutlined />
                {!sidebarCollapsed && <span>用户管理</span>}
              </button>
            </Tooltip>
          )}
        </div>
      </nav>
      <div className="sider-bottom"><Button type="text" icon={<SettingOutlined />} block={!sidebarCollapsed} onClick={() => void openSystemSettings()}>{!sidebarCollapsed && '系统设置'}</Button><Button type="text" icon={sidebarCollapsed ? <MenuUnfoldOutlined /> : <MenuFoldOutlined />} onClick={() => setSidebarCollapsed((value) => !value)} /></div>
    </Sider>
    <Layout className="app-main">
      <Header className="app-header"><div><Text className="header-kicker">{activeMenu === 'categories' ? '分类管理' : activeMenu === 'settings' ? '系统配置' : '工作区'}</Text><Title level={3} className="header-title">{activeMenu === 'categories' ? (activeCategory?.name ?? '分类管理') : activeMenu === 'users' ? '用户管理' : activeMenu === 'generation-logs' ? '生成日志' : '系统设置'}</Title></div><Space>{currentUser.isSuperAdmin && <Select className="tenant-select" value={activeWorkspaceId} onChange={switchWorkspace} options={users.map((user) => ({ value: user.workspaceId, label: user.isSuperAdmin ? `${user.displayName} · 总控` : user.displayName }))} placeholder="查看用户数据" />}<Button icon={<BellOutlined />} type="text" /><Avatar size={34} style={{ background: '#dbe7ff', color: '#246bfe' }}>{currentUser.displayName.slice(0, 1).toUpperCase()}</Avatar><div className="header-user"><Text strong>{currentUser.displayName}</Text><Text type="secondary">{currentUser.isSuperAdmin ? '总控账号' : '个人账号'}</Text></div><Tooltip title="退出登录"><Button icon={<LogoutOutlined />} type="text" onClick={() => void signOut()} /></Tooltip></Space></Header>
      <Content className="app-content">
        {activeMenu === 'categories' ? (
          loading ? <div className="loading-state"><Spin /></div> : !activeCategory ? (
            <CategoryOverview
              primaryCategories={primaryCategories}
              childrenOf={secondaryCategories}
              onSelectCategory={selectCategory}
              onCreatePrimary={() => openCategory()}
              onEditCategory={openCategory}
              onDeleteCategory={confirmRemoveCategory}
            />
          ) : activeCategory.parentId && parentCategory ? (
            <SecondaryCategoryWorkspace
              key={activeCategory.id}
              category={activeCategory}
              parent={parentCategory}
              primaryCategories={primaryCategories}
              childrenOf={secondaryCategories}
              onSelectCategory={selectCategory}
              onOpenOverview={openCategoryOverview}
              onEditCategory={openCategory}
              onDeleteCategory={confirmRemoveCategory}
              onEditResource={openResourceEditor}
              onPreviewPost={setPreviewPost}
              onProductionChanged={() => refresh()}
              postsTick={postsTick}
            />
          ) : activeCategory.parentId ? (
            <Card className="workspace-card" bordered={false}>
              <Empty description="找不到上级分类" image={Empty.PRESENTED_IMAGE_SIMPLE}>
                <Button onClick={openCategoryOverview}>返回分类管理</Button>
              </Empty>
            </Card>
          ) : (
            <PrimaryCategoryWorkspace
              category={activeCategory}
              primaryCategories={primaryCategories}
              childrenOf={secondaryCategories}
              onSelectCategory={selectCategory}
              onOpenOverview={openCategoryOverview}
              onEditCategory={openCategory}
              onDeleteCategory={confirmRemoveCategory}
              onEditResource={openResourceEditor}
              onPreviewPost={setPreviewPost}
            />
          )
        ) : activeMenu === 'users' ? <Card className="workspace-card tenant-management-card" bordered={false}>
          <div className="table-heading"><div><Title level={5}>用户列表</Title><Text type="secondary">每个用户使用自己的账号密码登录，并拥有完全隔离的数据</Text></div><Space><Tag color="purple">总控视图</Tag><Button type="primary" icon={<UserAddOutlined />} onClick={openCreateUser}>新建用户</Button></Space></div>
          <Table<UserAccount> rowKey="id" dataSource={users} pagination={false} columns={[{ title: '用户', key: 'user', render: (_, user) => <Space><span className="category-dot" style={{ background: user.workspaceId === activeWorkspaceId ? '#246bfe' : '#b7c0cf' }} /><div><Text strong>{user.displayName}</Text><div className="muted">@{user.username}</div></div>{user.workspaceId === activeWorkspaceId && <Tag color="blue">正在查看</Tag>}</Space> }, { title: '账号类型', key: 'type', render: (_, user) => <Tag color={user.isSuperAdmin ? 'purple' : 'default'}>{user.isSuperAdmin ? '总控' : '普通用户'}</Tag> }, { title: '状态', dataIndex: 'status', key: 'status', render: (value: string) => <Tag color={value === 'ACTIVE' ? 'success' : 'default'}>{value === 'ACTIVE' ? '启用' : '停用'}</Tag> }, { title: '操作', key: 'actions', render: (_, user) => <Space><Button type="link" icon={<EditOutlined />} onClick={() => openEditUser(user)}>编辑</Button><Button type="link" disabled={user.workspaceId === activeWorkspaceId} onClick={() => { switchWorkspace(user.workspaceId); setActiveMenu('categories'); }}>查看数据</Button><Popconfirm title={`永久删除用户“${user.displayName}”？`} description="该用户的账号、分类、全部资源和 AI 产物都会永久删除，无法恢复。" okText="永久删除" cancelText="取消" okButtonProps={{ danger: true }} onConfirm={() => void removeUser(user)}><Button type="link" danger icon={<DeleteOutlined />} disabled={user.id === currentUser.id || user.isSuperAdmin}>删除</Button></Popconfirm></Space> }]} />
        </Card> : activeMenu === 'generation-logs' ? <AiTaskLogPanel view={aiTaskView} tasks={aiTasks} summary={aiTaskSummary} loading={logsLoading} retrying={logsRetrying} retryingTaskId={retryingTaskId} deleting={logsDeleting} page={logsPage} pageSize={logsPageSize} total={logsTotal} onViewChange={(view) => void openGenerationTasks(view, 1, logsPageSize)} onRefresh={() => void openGenerationTasks(aiTaskView, logsPage, logsPageSize)} onPageChange={(page, pageSize) => void openGenerationTasks(aiTaskView, page, pageSize)} onRetry={retryFailedTasks} onDelete={(tasks) => void deleteTaskLogs(tasks)} onClear={() => void clearTaskLogs()} /> : (
          <SystemSettingsPanel
            canEditAppearance={currentUser.isSuperAdmin}
            canEditAi
            canEditMedia={currentUser.isSuperAdmin}
            theme={uiTheme}
            aiSettings={aiSettings}
            mediaSettings={mediaSettings}
            aiLoading={aiSettingsLoading}
            mediaLoading={mediaLoading}
            appearanceSaving={appearanceSaving}
            mediaSaving={mediaSaving}
            mediaTesting={mediaTesting}
            onThemeChange={setUiTheme}
            onSaveAppearance={(theme) => void submitAppearance(theme)}
            onSaveAi={(values) => void submitAiSettings(values)}
            onSaveMedia={submitMediaSettings}
            onTestMedia={testMediaConnection}
            onCreateAiKey={addAiKey}
            onUpdateAiKey={editAiKey}
            onDeleteAiKey={removeAiKey}
          />
        )}
      </Content>
    </Layout>
    <Modal
      title={editingCategory ? `编辑${editingCategory.parentId ? '二级' : '一级'}分类` : isSecondaryCategoryForm ? '新建二级分类' : '新建一级分类'}
      open={categoryModalOpen}
      onCancel={() => setCategoryModalOpen(false)}
      onOk={() => submitCategory()}
      okText="保存"
      cancelText="取消"
      width={640}
      styles={{ body: { maxHeight: '70vh', overflowY: 'auto' } }}
    >
      <Form form={categoryForm} layout="vertical" className="category-form">
        <Form.Item name="parentId" label="上级分类" extra="不选择表示一级分类；选择后创建二级分类">
          <Select allowClear placeholder="作为一级分类" disabled={Boolean(editingCategory)} options={primaryCategories.map((item) => ({ value: item.id, label: item.name }))} />
        </Form.Item>
        <Form.Item name="name" label="分类名称" rules={[{ required: true, message: '请输入分类名称' }]}>
          <Input placeholder="例如：科技资讯" maxLength={40} />
        </Form.Item>
        <Form.Item name="description" label="描述" extra="给人看的说明，不会进入生成提示词">
          <Input.TextArea placeholder="用于区分内容方向" rows={2} maxLength={120} />
        </Form.Item>
        {isSecondaryCategoryForm ? (
          <>
            <Form.Item
              name="contentPrompt"
              label="领域策略"
              extra="只约束本二级分类。禁写、受众、语气继承一级，这里不能放宽。"
            >
              <Input.TextArea placeholder={secondaryPromptPlaceholder} rows={7} maxLength={1200} showCount />
            </Form.Item>
            <Form.Item name="contentFormat" label="默认体裁" extra="生产页会套用此体裁；系统格式（纯文本、字数、禁 Markdown）不可覆盖">
              <Select
                options={contentFormats.map((item) => ({ value: item.value, label: `${item.label} · ${item.hint}` }))}
              />
            </Form.Item>
            <Form.Item
              name="publishIntervalHours"
              label="发送间隔（小时）"
              extra="0 表示仅手动发布。每轮向本分类全部未收录且启用的频道各发送 1 条不同的未发帖；已收录频道仅接收广告池帖子。"
            >
              <InputNumber min={0} max={168} style={{ width: '100%' }} />
            </Form.Item>
          </>
        ) : (
          <Form.Item
            name="contentPrompt"
            label="内容策略"
            extra="人设、受众、语气、禁写、结构。所有二级分类都会继承；禁写不可被二级放宽。"
          >
            <Input.TextArea placeholder={primaryPromptPlaceholder} rows={8} maxLength={1200} showCount />
          </Form.Item>
        )}
        <Form.Item name="color" label="标识颜色"><Input type="color" className="color-input" /></Form.Item>
        <Form.Item name="status" label="状态">
          <Select options={[{ value: 'RUNNING', label: '运行中' }, { value: 'PAUSED', label: '已暂停' }, { value: 'DRAFT', label: '草稿' }]} />
        </Form.Item>
      </Form>
    </Modal>
    <Drawer title={<Space>{editorMeta?.icon}<span>{editorCategory?.name} / {editorMeta?.label}</span></Space>} width={560} open={Boolean(resourceEditor)} onClose={closeResourceEditor} destroyOnClose>
      {editorCategory && resourceEditor && editorMeta && <div className="resource-editor"><div className="editor-context"><Text type="secondary">资源仅属于当前分类，切换分类后不会看到其他分类的资源。</Text><Button type="link" size="small" icon={<PlusOutlined />} onClick={() => { resourceForm.resetFields(); setResourceEditingId(undefined); resourceForm.setFieldsValue(resourceEditor.type === 'button-templates' ? { status: 'ACTIVE', silent: false, templateButtons: [{ label: '查看详情', url: 'https://example.com', sortOrder: 0 }] } : resourceEditor.type === 'channels' ? { status: 'ACTIVE', isCollected: false } : { status: 'ACTIVE' }); }}>新增</Button></div><List className="resource-list" dataSource={editorResources} locale={{ emptyText: <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={editorMeta.empty} /> }} renderItem={(resource) => <List.Item actions={[<Tooltip title="编辑" key="edit"><Button type="text" icon={<EditOutlined />} onClick={() => openResourceEditor(editorCategory, resourceEditor.type, resource.id)} /></Tooltip>, <Popconfirm key="delete" title="确认删除此资源？" onConfirm={() => void removeResource(resourceEditor.type, resource.id)} okText="删除" cancelText="取消"><Button type="text" danger icon={<DeleteOutlined />} /></Popconfirm>]}><List.Item.Meta avatar={<Avatar shape="square" style={{ background: `${editorMeta.color}18`, color: editorMeta.color }}>{editorMeta.icon}</Avatar>} title={<Space>{resourceTitle(resource, resourceEditor.type)}{statusTag(resource.status)}</Space>} description={resourceSummary(resource, resourceEditor.type)} /></List.Item>} /></div>}
{editorMeta && <Form form={resourceForm} layout="vertical" className="resource-form" onFinish={() => void submitResource()}><div className="form-divider">{resourceEditingId ? '编辑资源' : '新增资源'}</div><Form.Item name="name" label="名称" rules={[{ required: true, message: '请输入名称' }]}><Input placeholder={`输入${editorMeta.label}名称`} /></Form.Item>{resourceEditor?.type === 'bots' && <><Text type="secondary">保存时会连接 Telegram 自动验证 Token，并读取真实机器人用户名。</Text><Form.Item name="username" label="用户名"><Input addonBefore="@" placeholder="验证后自动获取" disabled /></Form.Item><Form.Item name="token" label="Bot Token" extra={resourceEditingId ? '留空表示使用原 Token 重新验证' : 'Token 只发送到服务端，不会在列表中显示'} rules={resourceEditingId ? undefined : [{ required: true, message: '请输入 Bot Token' }]}><Input.Password placeholder="请输入 Bot Token" /></Form.Item></>}{resourceEditor?.type === 'channels' && <><Text type="secondary">保存时会校验当前分类的机器人是否为该频道管理员；成功后可继续新增下一条。</Text><Form.Item name="chatId" label="频道标识" extra="支持 -100 开头的 Chat ID、@公开频道用户名或 t.me/公开频道用户名" rules={[{ required: true, message: '请输入频道标识' }]}><Input placeholder="-1001234567890、@channel 或 https://t.me/channel" /></Form.Item><Form.Item name="username" label="频道用户名"><Input addonBefore="@" placeholder="channel_name" /></Form.Item><Form.Item name="accountKey" label="所属账号"><Input placeholder="输入所属账号" maxLength={120} /></Form.Item><Form.Item name="isCollected" label="广告池收录" valuePropName="checked" extra="已收录频道仅接收广告池帖子；未收录频道仅接收普通帖子。"><Switch checkedChildren="已收录" unCheckedChildren="未收录" /></Form.Item></>}{resourceEditor?.type === 'button-templates' && <><Form.Item name="description" label="描述"><Input placeholder="模板用途说明" /></Form.Item><Form.Item name="silent" label="静默发送" valuePropName="checked" extra="开启后发到频道不弹系统通知，订阅者仍能看到帖子。"><Switch /></Form.Item><div className="form-divider">模板按钮</div><Row gutter={8} style={{ marginBottom: 8 }}><Col span={7}><Text type="secondary">按钮文字</Text></Col><Col span={12}><Text type="secondary">跳转链接</Text></Col><Col span={3}><Text type="secondary">排序</Text></Col><Col span={2} /></Row><Form.List name="templateButtons" rules={[{ validator: async (_, value) => { if (!value?.length) throw new Error('至少添加一个按钮'); } }]}>{(fields, { add, remove }, { errors }) => <>{fields.map((field, index) => <Row gutter={8} key={field.key} align="middle"><Col span={7}><Form.Item name={[field.name, 'label']} rules={[{ required: true, message: '请输入文字' }]}><Input placeholder="查看详情" /></Form.Item></Col><Col span={12}><Form.Item name={[field.name, 'url']} rules={[{ required: true, type: 'url', message: '请输入有效链接' }]}><Input placeholder="https://example.com" /></Form.Item></Col><Col span={3}><Form.Item name={[field.name, 'sortOrder']}><InputNumber min={0} placeholder={String(index)} style={{ width: '100%' }} /></Form.Item></Col><Col span={2}><Button type="text" danger icon={<DeleteOutlined />} disabled={fields.length === 1} onClick={() => remove(field.name)} /></Col></Row>)}<Form.ErrorList errors={errors} /><Button type="dashed" icon={<PlusOutlined />} onClick={() => add({ label: '', url: '', sortOrder: fields.length })} block>新增一行按钮</Button></>}</Form.List><TemplateSendPreview /></>}{resourceEditor?.type !== 'bots' && <Form.Item name="status" label="状态"><Select options={[{ value: 'ACTIVE', label: '启用' }, { value: 'INACTIVE', label: '停用' }, { value: 'PENDING', label: '待验证' }]} /></Form.Item>}<Button type="primary" htmlType="submit" block loading={resourceSaving}>{resourceEditor?.type === 'bots' ? '验证并保存机器人' : resourceEditor?.type === 'channels' && !resourceEditingId ? '校验并保存频道' : `保存${editorMeta.label}`}</Button></Form>}
    </Drawer>
    <Modal
      title="Telegram 帖子预览"
      open={Boolean(previewPost)}
      onCancel={() => setPreviewPost(null)}
      footer={(
        <Space>
          <Button onClick={() => setPreviewPost(null)}>关闭</Button>
          {previewPost?.kind !== 'ad' && (previewPost?.publishedAt || previewPost?.deliveryStatus === 'SENT') ? null : previewPost?.channels.length ? (
            <Popconfirm
              title={previewPost.kind === 'ad' && previewPost.publishedAt ? '再次发到频道？' : '发布到频道？'}
              description={previewPost.kind === 'ad'
                ? `将发到 ${previewPost.channels.length} 个已收录且启用的频道。`
                : previewPost.assignedChannel && previewPost.channels.some((channel) => channel.id === previewPost.assignedChannel?.id)
                  ? `将发送到已分配频道“${previewPost.assignedChannel.name}”，成功后不可再次发送。`
                  : '将按轮转顺序分配到 1 个未收录且启用的频道，成功后不可再次发送。'}
              okText="发布"
              cancelText="取消"
              onConfirm={() => void publishPreview()}
            >
              <Button type="primary" icon={<SendOutlined />} loading={previewPublishing}>发布到频道</Button>
            </Popconfirm>
          ) : (
            <Button type="primary" icon={<SendOutlined />} disabled>发布到频道</Button>
          )}
        </Space>
      )}
      width={560}
      destroyOnClose
    >
      {previewPost && <div style={{ background: '#e6ebee', padding: 20, borderRadius: 12 }}><div style={{ maxWidth: 440, margin: '0 auto', background: '#fff', borderRadius: 12, overflow: 'hidden', boxShadow: '0 2px 8px rgba(0,0,0,.12)' }}>{previewPost.thumbnailUrl && <img src={previewPost.thumbnailUrl} alt={previewPost.title} style={{ width: '100%', maxHeight: 300, objectFit: 'cover', display: 'block' }} />}<div style={{ padding: 14 }}><Text strong>{previewPost.title}</Text><Typography.Paragraph style={{ whiteSpace: 'pre-wrap', margin: '10px 0 12px' }}>{previewPost.content}</Typography.Paragraph>{previewPost.buttons.length > 0 && <><Space size={8} wrap>{previewPost.silent ? <Tag>静默发送</Tag> : null}</Space><TelegramButtonGrid buttons={previewPost.buttons} size="middle" /></>}<div style={{ marginTop: 10, textAlign: 'right' }}><Text type="secondary" style={{ fontSize: 12 }}>{new Date(previewPost.createdAt).toLocaleString()}</Text></div></div></div>{previewPost.kind === 'ad' ? (previewPost.channels.length > 0 && <div style={{ marginTop: 12, textAlign: 'center' }}><Text type="secondary">目标频道：</Text>{previewPost.channels.map((channel) => <Tag key={channel.chatId}>{channel.username ? `@${channel.username.replace(/^@/, '')}` : channel.name}</Tag>)}</div>) : <div style={{ marginTop: 12, textAlign: 'center' }}><Text type="secondary">目标频道：</Text><Tag>{previewPost.assignedChannel ? (previewPost.assignedChannel.username ? `@${previewPost.assignedChannel.username.replace(/^@/, '')}` : previewPost.assignedChannel.name) : previewPost.publishedAt ? '历史数据未记录频道' : '发布时按轮转顺序分配'}</Tag></div>}</div>}
    </Modal>
    <Modal title={editingUser ? '编辑用户' : '新建用户'} open={userModalOpen} onCancel={() => { setUserModalOpen(false); setEditingUser(null); }} onOk={() => void submitUser()} okText={editingUser ? '保存' : '创建'} cancelText="取消">
      <Form form={userForm} layout="vertical">
        <Form.Item name="displayName" label="显示名称" rules={[{ required: true, message: '请输入显示名称' }]}><Input placeholder="例如：内容运营 A" maxLength={80} /></Form.Item>
        <Form.Item name="username" label="登录账号" rules={[{ required: true, pattern: /^[a-zA-Z0-9_.-]{3,40}$/, message: '请输入 3-40 位有效账号' }]}><Input autoComplete="off" placeholder="operator_a" /></Form.Item>
        <Form.Item
          name="password"
          label={editingUser ? '新密码' : '初始密码'}
          rules={editingUser
            ? [{
                validator: async (_, value: string | undefined) => {
                  if (!value) return;
                  if (value.length < 8) throw new Error('密码至少 8 位');
                },
              }]
            : [{ required: true, min: 8, message: '密码至少 8 位' }]}
          extra={editingUser ? '不修改请留空。重置后该用户需重新登录。' : undefined}
        >
          <Input.Password autoComplete="new-password" placeholder={editingUser ? '不修改请留空' : '至少 8 位'} />
        </Form.Item>
        <Text type="secondary">{editingUser ? '登录账号修改后立即生效。只改密码不会影响该用户的分类和内容。' : '创建后，该用户只能看到自己的分类和资源。'}</Text>
      </Form>
    </Modal>
  </Layout>;
}
