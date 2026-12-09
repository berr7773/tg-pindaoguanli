import { useEffect, useRef, useState } from 'react';
import { Alert, App, Avatar, Breadcrumb, Button, Card, Checkbox, Col, Empty, Form, Input, InputNumber, List, Modal, Pagination, Popconfirm, Row, Select, Space, Spin, Switch, Table, Tag, Tooltip, Typography } from 'antd';
import type { ColumnsType } from 'antd/es/table';
import { BookOutlined, CheckCircleOutlined, ClockCircleOutlined, DeleteOutlined, EditOutlined, FileSearchOutlined, PlusOutlined, ReloadOutlined, SearchOutlined, SendOutlined, TeamOutlined, ThunderboltOutlined, UserAddOutlined } from '@ant-design/icons';
import { deleteComposedPost, describePublishResult, getAiWorkspace, getComposedPosts, promoteChannelAdmin, publishComposedPost, saveResource } from '../api';
import type { AiWorkspace, Bot, ButtonTemplate, Category, Channel, ChannelAdminPermissions, ComposedPost, PublishSchedule, ResourceStatus, ResourceType } from '../types';
import { contentFormatLabel } from '../contentPrompt';
import AdPoolPanel from './AdPoolPanel';
import AiProductionPanel from './AiProductionPanel';
import { ChannelCleanupPanel } from './ChannelCleanupPanel';
import { previewTemplateButtons, resourceList, resourceMeta, resourceSummary, statusTag } from './categoryDisplay';
import { TelegramButtonGrid } from './TelegramButtonGrid';

const { Text, Title } = Typography;

type ChannelAdminFormValues = ChannelAdminPermissions & { userId: string };
const channelAdminDefaults: ChannelAdminFormValues = {
  userId: '',
  isAnonymous: false,
  canPostMessages: true,
  canEditMessages: true,
  canDeleteMessages: false,
  canChangeInfo: false,
  canInviteUsers: false,
  canRestrictMembers: false,
  canManageVideoChats: false,
  canPostStories: false,
  canEditStories: false,
  canDeleteStories: false,
  canManageDirectMessages: false,
  canSendWelcomeMessages: false,
  canPromoteMembers: false,
};

const channelAdminPermissionOptions: Array<{ key: keyof ChannelAdminPermissions; label: string }> = [
  { key: 'canPostMessages', label: '发布消息' },
  { key: 'canEditMessages', label: '编辑消息' },
  { key: 'canDeleteMessages', label: '删除消息' },
  { key: 'canChangeInfo', label: '更改频道信息' },
  { key: 'canInviteUsers', label: '邀请用户' },
  { key: 'canRestrictMembers', label: '封禁成员' },
  { key: 'canManageVideoChats', label: '管理视频聊天' },
  { key: 'canPostStories', label: '发布动态' },
  { key: 'canEditStories', label: '编辑动态' },
  { key: 'canDeleteStories', label: '删除动态' },
  { key: 'canManageDirectMessages', label: '管理频道私信' },
  { key: 'canSendWelcomeMessages', label: '发送欢迎消息' },
  { key: 'canPromoteMembers', label: '添加其他管理员' },
  { key: 'isAnonymous', label: '匿名管理员' },
];

type SharedProps = {
  category: Category;
  primaryCategories: Category[];
  onSelectCategory: (id: string) => void;
  onOpenOverview: () => void;
  onEditCategory: (category?: Category, parentId?: string) => void;
  onDeleteCategory: (category: Category) => void;
  onEditResource: (category: Category, type: ResourceType, resourceId?: string) => void;
};

export function CategoryOverview({
  primaryCategories,
  childrenOf,
  onSelectCategory,
  onCreatePrimary,
  onEditCategory,
  onDeleteCategory,
}: {
  primaryCategories: Category[];
  childrenOf: (parentId: string) => Category[];
  onSelectCategory: (id: string) => void;
  onCreatePrimary: () => void;
  onEditCategory: (category?: Category, parentId?: string) => void;
  onDeleteCategory: (category: Category) => void;
}) {
  const columns: ColumnsType<Category> = [
    {
      title: '一级分类',
      key: 'name',
      render: (_, item) => (
        <div className="category-cell">
          <span className="category-dot" style={{ background: item.color }} />
          <div>
            <Text strong>{item.name}</Text>
            <div className="muted">{item.description || '机器人、按钮模板与内容策略'}</div>
          </div>
        </div>
      ),
    },
    {
      title: '二级分类',
      key: 'children',
      width: 110,
      render: (_, item) => <Text>{childrenOf(item.id).length} 个</Text>,
    },
    { title: '状态', key: 'status', width: 110, render: (_, item) => statusTag(item.status) },
    {
      title: '',
      key: 'actions',
      width: 320,
      render: (_, item) => (
        <Space onClick={(event) => event.stopPropagation()}>
          <Button type="link" size="small" onClick={() => onSelectCategory(item.id)}>进入</Button>
          <Button type="link" size="small" icon={<EditOutlined />} onClick={() => onEditCategory(item)}>编辑</Button>
          <Button type="link" size="small" danger icon={<DeleteOutlined />} onClick={() => onDeleteCategory(item)}>删除</Button>
        </Space>
      ),
    },
  ];

  return (
    <div className="category-workspace">
      <Breadcrumb className="workspace-breadcrumb" items={[{ title: '分类管理' }]} />
      <div className="page-toolbar">
        <div>
          <Title level={4}>分类管理</Title>
          <div className="workspace-caption">先建一级分类，再在一级下面挂二级频道线</div>
        </div>
        <Button type="primary" icon={<PlusOutlined />} onClick={onCreatePrimary}>新建一级分类</Button>
      </div>
      {primaryCategories.length === 0 ? (
        <Card className="workspace-card" bordered={false}>
          <Empty description="还没有一级分类" image={Empty.PRESENTED_IMAGE_SIMPLE}>
            <Button type="primary" icon={<PlusOutlined />} onClick={onCreatePrimary}>新建一级分类</Button>
          </Empty>
        </Card>
      ) : (
        <Card className="workspace-panel" bordered={false}>
          <Table
            className="clickable-rows"
            rowKey="id"
            columns={columns}
            dataSource={primaryCategories}
            pagination={false}
            onRow={(item) => ({ onClick: () => onSelectCategory(item.id) })}
          />
        </Card>
      )}
    </div>
  );
}

function groupedCategoryOptions(primaryCategories: Category[], childrenOf: (id: string) => Category[]) {
  return primaryCategories.map((item) => ({
    label: item.name,
    options: [
      { value: item.id, label: `${item.name}（一级）` },
      ...childrenOf(item.id).map((child) => ({ value: child.id, label: child.name })),
    ],
  }));
}

function ResourcePreview({
  category,
  type,
  onEdit,
}: {
  category: Category;
  type: ResourceType;
  onEdit: (resourceId?: string) => void;
}) {
  const meta = resourceMeta.find((item) => item.type === type)!;
  const resources = resourceList(category, type);
  if (resources.length === 0) {
    return (
      <button type="button" className="resource-empty" onClick={() => onEdit()}>
        <span className="resource-empty-title">{meta.empty}</span>
        <span>点击添加</span>
      </button>
    );
  }

  function activate(resourceId: string) {
    onEdit(resourceId);
  }

  return (
    <div className="resource-tiles">
      {resources.map((resource) => {
        const template = type === 'button-templates' ? resource as ButtonTemplate : null;
        const buttons = template ? previewTemplateButtons(template) : [];
        return (
          <div
            key={resource.id}
            className={`resource-tile${template ? ' is-template' : ' is-bot'}`}
            role="button"
            tabIndex={0}
            onClick={() => activate(resource.id)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' || event.key === ' ') {
                event.preventDefault();
                activate(resource.id);
              }
            }}
          >
            <div className="resource-tile-head">
              <span className={`resource-tile-avatar ${type === 'bots' ? 'bot' : 'template'}`}>{meta.icon}</span>
              <span className="resource-tile-copy">
                <span className="resource-tile-name">{resource.name}</span>
                <span className="resource-tile-meta">{resourceSummary(resource, type)}</span>
              </span>
              {statusTag(resource.status)}
            </div>
            {template ? (
              buttons.length > 0 ? (
                <div className="resource-template-preview">
                  <TelegramButtonGrid buttons={buttons} interactive={false} />
                </div>
              ) : (
                <span className="resource-tile-meta">还没有按钮</span>
              )
            ) : null}
          </div>
        );
      })}
    </div>
  );
}

export function PrimaryCategoryWorkspace({
  category,
  primaryCategories,
  childrenOf,
  onSelectCategory,
  onOpenOverview,
  onEditCategory,
  onDeleteCategory,
  onEditResource,
  onPreviewPost,
}: SharedProps & { childrenOf: (id: string) => Category[]; onPreviewPost: (post: ComposedPost | null) => void }) {
  return (
    <div className="category-workspace">
      <Breadcrumb
        className="workspace-breadcrumb"
        items={[
          { title: <button type="button" className="breadcrumb-link" onClick={onOpenOverview}>分类管理</button> },
          { title: category.name },
        ]}
      />
      <div className="page-toolbar">
        <div>
          <Space align="center" size={10}>
            <span className="category-dot lg" style={{ background: category.color }} />
            <Title level={4}>{category.name}</Title>
            {statusTag(category.status)}
          </Space>
          <div className="workspace-caption">一级分类 · 配置机器人、按钮模板，以及所有二级共用的广告池</div>
        </div>
        <Space wrap>
          <Select
            className="workspace-mobile-switch"
            value={category.id}
            onChange={onSelectCategory}
            options={groupedCategoryOptions(primaryCategories, childrenOf)}
          />
          <Button icon={<PlusOutlined />} onClick={() => onEditCategory(undefined, category.id)}>新增二级分类</Button>
          <Button icon={<EditOutlined />} onClick={() => onEditCategory(category)}>编辑</Button>
          <Button danger icon={<DeleteOutlined />} onClick={() => onDeleteCategory(category)}>删除</Button>
        </Space>
      </div>
      {category.description && <Text type="secondary" className="workspace-description">{category.description}</Text>}
      <Row gutter={[16, 16]}>
        {resourceMeta.filter((meta) => meta.type !== 'channels').map((meta) => (
          <Col xs={24} md={12} key={meta.type}>
            <Card
              className="workspace-panel resource-card"
              title={<Space size={8}>{meta.icon}<span>{meta.label}</span><span className="resource-card-count">{resourceList(category, meta.type).length}</span></Space>}
              extra={(
                <Space size={4}>
                  <Button type="link" size="small" icon={<PlusOutlined />} onClick={() => onEditResource(category, meta.type)}>新增</Button>
                  <Button type="link" size="small" icon={<EditOutlined />} onClick={() => onEditResource(category, meta.type)}>管理</Button>
                </Space>
              )}
            >
              <ResourcePreview category={category} type={meta.type} onEdit={(resourceId) => onEditResource(category, meta.type, resourceId)} />
            </Card>
          </Col>
        ))}
      </Row>
      <ChannelCleanupPanel categoryId={category.id} library />
      <Card className="workspace-panel" title="广告池">
        <AdPoolPanel category={category} onPreview={onPreviewPost} />
      </Card>
    </div>
  );
}

type SecondaryView = 'produce' | 'posts' | 'channels';

function landingView(workspace: AiWorkspace, channelCount: number): SecondaryView {
  const hasTitles = workspace.titles.length > 0;
  const hasArticles = workspace.articles.length > 0;
  const hasThumbs = workspace.thumbnails.some((item) => item.status === 'COMPLETED');
  const hasPending = [...workspace.titles, ...workspace.articles, ...workspace.thumbnails].some((item) => item.status === 'QUEUED' || item.status === 'RUNNING');
  if (!hasTitles || !hasArticles || !hasThumbs || hasPending) return 'produce';
  return channelCount === 0 ? 'channels' : 'posts';
}

function ChannelPushTtl({ channel, saving, onCommit }: { channel: Channel; saving: boolean; onCommit: (channel: Channel, minutes: number | null) => void }) {
  const draft = useRef<number | null>(channel.pushTtlMinutes);
  const [value, setValue] = useState<number | null>(channel.pushTtlMinutes);
  useEffect(() => {
    draft.current = channel.pushTtlMinutes;
    setValue(channel.pushTtlMinutes);
  }, [channel.id, channel.pushTtlMinutes]);
  return (
    <Space size={6} className="channel-push-ttl">
      <InputNumber
        min={1}
        max={1440}
        precision={0}
        value={value}
        placeholder="关闭"
        disabled={saving}
        onChange={(next) => {
          const parsed = typeof next === 'number' ? next : null;
          draft.current = parsed;
          setValue(parsed);
        }}
        onBlur={() => onCommit(channel, draft.current)}
        onPressEnter={() => onCommit(channel, draft.current)}
      />
      <Text type="secondary">分钟后自毁</Text>
    </Space>
  );
}

function scheduleSummary(schedule?: PublishSchedule | null) {
  if (!schedule || schedule.intervalHours <= 0) return '自动发送已关闭，只手动发布。';
  const last = schedule.lastPublishedAt ? new Date(schedule.lastPublishedAt).toLocaleString() : '尚未发送';
  const next = schedule.nextEligibleAt ? new Date(schedule.nextEligibleAt).toLocaleString() : '现在';
  return `每 ${schedule.intervalHours} 小时为全部未收录且启用的频道各发送 1 条未发帖 · 上轮 ${last} · 下一轮 ${next}`;
}

export function SecondaryCategoryWorkspace({
  category,
  parent,
  primaryCategories,
  childrenOf,
  onSelectCategory,
  onOpenOverview,
  onEditCategory,
  onDeleteCategory,
  onEditResource,
  onPreviewPost,
  onProductionChanged,
  postsTick = 0,
}: SharedProps & {
  parent: Category;
  childrenOf: (id: string) => Category[];
  onPreviewPost: (post: ComposedPost | null) => void;
  onProductionChanged: () => void | Promise<void>;
  postsTick?: number;
}) {
  const { message } = App.useApp();
  const [view, setView] = useState<SecondaryView>('produce');
  const [landingReady, setLandingReady] = useState(false);
  const [hasPosts, setHasPosts] = useState(false);
  const [posts, setPosts] = useState<ComposedPost[]>([]);
  const [postsLoading, setPostsLoading] = useState(false);
  const [postPage, setPostPage] = useState(1);
  const [postPageSize, setPostPageSize] = useState(10);
  const [postTotal, setPostTotal] = useState(0);
  const [postSendStatus, setPostSendStatus] = useState<'pending' | 'sent'>('pending');
  const [postLibraryTab, setPostLibraryTab] = useState<'pending' | 'sent'>('pending');
  const [postCounts, setPostCounts] = useState({ pending: 0, sent: 0 });
  const [postSchedule, setPostSchedule] = useState<PublishSchedule>();
  const [publishingId, setPublishingId] = useState<string>();
  const [channelCollectionStatus, setChannelCollectionStatus] = useState<'collected' | 'uncollected'>('collected');
  const [channelFilters, setChannelFilters] = useState<{ name: string; identity: string; accountKey: string; status: ResourceStatus | 'ALL' }>({ name: '', identity: '', accountKey: '', status: 'ALL' });
  const [channelSavingId, setChannelSavingId] = useState<string>();
  const [cleanupSavingId, setCleanupSavingId] = useState<string>();
  const [replaceSavingId, setReplaceSavingId] = useState<string>();
  const [ttlSavingId, setTtlSavingId] = useState<string>();
  const [channelAdminTarget, setChannelAdminTarget] = useState<Channel>();
  const [channelAdminSaving, setChannelAdminSaving] = useState(false);
  const [channelAdminForm] = Form.useForm<ChannelAdminFormValues>();
  const viewRef = useRef(view);
  viewRef.current = view;
  const postPageRef = useRef(postPage);
  postPageRef.current = postPage;
  const postPageSizeRef = useRef(postPageSize);
  postPageSizeRef.current = postPageSize;
  const postSendStatusRef = useRef(postSendStatus);
  postSendStatusRef.current = postSendStatus;

  async function loadPosts(page = 1, pageSize = postPageSizeRef.current, silent = false, sendStatus = postSendStatusRef.current) {
    if (!silent) setPostsLoading(true);
    try {
      const result = await getComposedPosts(category.id, page, pageSize, sendStatus);
      setPosts(result.data);
      setPostPage(result.pagination.page);
      setPostPageSize(result.pagination.pageSize);
      setPostTotal(result.pagination.total);
      setPostCounts(result.counts);
      setHasPosts(result.counts.pending + result.counts.sent > 0);
      setPostSchedule(result.schedule);
    } catch (error) {
      message.error(error instanceof Error ? error.message : '帖子库加载失败');
    } finally {
      if (!silent) setPostsLoading(false);
    }
  }

  useEffect(() => {
    let cancelled = false;
    setLandingReady(false);
    void getAiWorkspace(category.id).then((workspace) => {
      if (cancelled) return;
      setHasPosts(workspace.thumbnails.some((item) => item.status === 'COMPLETED'));
      setView(landingView(workspace, category.channels.length));
      setLandingReady(true);
    }).catch((error) => {
      if (cancelled) return;
      message.error(error instanceof Error ? error.message : '工作区加载失败');
      setView('produce');
      setLandingReady(true);
    });
    return () => { cancelled = true; };
  }, [category.id]);

  useEffect(() => {
    if (view === 'posts') {
      setPostSendStatus('pending');
      setPostLibraryTab('pending');
      void loadPosts(1, postPageSizeRef.current, false, 'pending');
    }
  }, [view, category.id]);

  useEffect(() => {
    if (viewRef.current === 'posts') void loadPosts(postPageRef.current, postPageSizeRef.current, true);
  }, [postsTick]);

  function handleProductionChanged() {
    void onProductionChanged();
    void getAiWorkspace(category.id).then((workspace) => {
      setHasPosts(workspace.thumbnails.some((item) => item.status === 'COMPLETED'));
    }).catch(() => undefined);
    if (viewRef.current === 'posts') void loadPosts(postPageRef.current, postPageSizeRef.current, true);
  }

  function handleThumbProgress() {
    if (viewRef.current === 'posts') void loadPosts(postPageRef.current, postPageSizeRef.current, true);
  }

  function switchPostStatus(next: 'pending' | 'sent') {
    setPostLibraryTab(next);
    setPostSendStatus(next);
    void loadPosts(1, postPageSizeRef.current, false, next);
  }

  async function publishPost(post: ComposedPost) {
    if (post.publishedAt || post.deliveryStatus === 'SENT') {
      message.warning('该帖子已经发送过，不能重复发送');
      return;
    }
    if (!post.channels.length) {
      message.warning('还没有未收录且启用的频道，无法发布普通帖子');
      setView('channels');
      return;
    }
    setPublishingId(post.id);
    try {
      const result = await publishComposedPost(category.id, post.id);
      const described = describePublishResult(result);
      if (described.type === 'success') message.success(described.text);
      else message.warning(described.text);
      const nextPage = postSendStatusRef.current === 'pending' && posts.length === 1 && postPage > 1 ? postPage - 1 : postPage;
      await loadPosts(nextPage, postPageSizeRef.current, true);
    } catch (error) {
      message.error(error instanceof Error ? error.message : '发布失败');
    } finally {
      setPublishingId(undefined);
    }
  }

  async function removePost(post: ComposedPost) {
    try {
      await deleteComposedPost(category.id, post.id);
      onPreviewPost(null);
      const nextPage = posts.length === 1 && postPage > 1 ? postPage - 1 : postPage;
      await loadPosts(nextPage, postPageSizeRef.current);
      message.success('帖子及其缩略图已永久删除');
    } catch (error) {
      message.error(error instanceof Error ? error.message : '帖子删除失败');
    }
  }

  async function setChannelCollected(channel: Channel, isCollected: boolean) {
    setChannelSavingId(channel.id);
    try {
      await saveResource<Channel>(category.id, 'channels', { isCollected }, channel.id);
      await onProductionChanged();
      message.success(isCollected ? '频道已收录，接收一级分类广告池的帖子' : '频道已移至未收录，仅接收普通帖子');
    } catch (error) {
      message.error(error instanceof Error ? error.message : '收录状态更新失败');
    } finally {
      setChannelSavingId(undefined);
    }
  }

  async function setChannelCleanup(channel: Channel, adCleanupEnabled: boolean) {
    setCleanupSavingId(channel.id);
    try {
      await saveResource<Channel>(category.id, 'channels', { adCleanupEnabled }, channel.id);
      await onProductionChanged();
      message.success(adCleanupEnabled ? '已开启该频道的广告清理' : '已关闭该频道的广告清理');
    } catch (error) {
      message.error(error instanceof Error ? error.message : '广告清理开关更新失败');
    } finally {
      setCleanupSavingId(undefined);
    }
  }

  async function setReplacePreviousPush(channel: Channel, replacePreviousPush: boolean) {
    setReplaceSavingId(channel.id);
    try {
      await saveResource<Channel>(category.id, 'channels', { replacePreviousPush }, channel.id);
      await onProductionChanged();
      message.success(replacePreviousPush ? '下次推送广告时会删除上一条' : '已关闭自动删除上一条推送');
    } catch (error) {
      message.error(error instanceof Error ? error.message : '推送删除开关更新失败');
    } finally {
      setReplaceSavingId(undefined);
    }
  }

  async function setPushTtl(channel: Channel, minutes: number | null) {
    const next = typeof minutes === 'number' && minutes >= 1 ? Math.min(1440, Math.round(minutes)) : null;
    if (next === (channel.pushTtlMinutes ?? null)) return;
    setTtlSavingId(channel.id);
    try {
      await saveResource<Channel>(category.id, 'channels', { pushTtlMinutes: next }, channel.id);
      await onProductionChanged();
      message.success(next ? `新推送的广告将在 ${next} 分钟后删除` : '已关闭推送自毁');
    } catch (error) {
      message.error(error instanceof Error ? error.message : '推送自毁时间更新失败');
    } finally {
      setTtlSavingId(undefined);
    }
  }

  function openChannelAdmin(channel: Channel) {
    setChannelAdminTarget(channel);
    channelAdminForm.setFieldsValue(channelAdminDefaults);
  }

  async function submitChannelAdmin(values: ChannelAdminFormValues) {
    if (!channelAdminTarget) return;
    const { userId, ...permissions } = values;
    const { isAnonymous: _, ...rights } = permissions;
    if (!Object.values(rights).some(Boolean)) {
      message.warning('至少选择一项管理员权限');
      return;
    }
    setChannelAdminSaving(true);
    try {
      await promoteChannelAdmin(category.id, channelAdminTarget.id, userId.trim(), permissions);
      message.success(`已将用户 ${userId.trim()} 添加为“${channelAdminTarget.name}”管理员`);
      setChannelAdminTarget(undefined);
      channelAdminForm.resetFields();
    } catch (error) {
      message.error(error instanceof Error ? error.message : '添加管理员失败');
    } finally {
      setChannelAdminSaving(false);
    }
  }

  const botNames = parent.bots.map((item) => item.name).join('、') || '未配置';
  const templateNames = parent.buttonTemplates.map((item) => item.name).join('、') || '未配置';
  const missingBot = parent.bots.length === 0;
  const channelCounts = {
    collected: category.channels.filter((item) => item.isCollected).length,
    uncollected: category.channels.filter((item) => !item.isCollected).length,
  };
  const filteredChannelTab = category.channels.filter((item) => item.isCollected === (channelCollectionStatus === 'collected'));
  const visibleChannels = filteredChannelTab.filter((item) => {
    const name = channelFilters.name.trim().toLocaleLowerCase();
    const identity = channelFilters.identity.trim().toLocaleLowerCase();
    const accountKey = channelFilters.accountKey.trim().toLocaleLowerCase();
    return (!name || item.name.toLocaleLowerCase().includes(name))
      && (!identity || `${item.username ?? ''} ${item.chatId}`.toLocaleLowerCase().includes(identity.replace(/^@/, '')))
      && (!accountKey || (item.accountKey ?? '').toLocaleLowerCase().includes(accountKey))
      && (channelFilters.status === 'ALL' || item.status === channelFilters.status);
  });
  const hasChannelFilters = Boolean(channelFilters.name.trim() || channelFilters.identity.trim() || channelFilters.accountKey.trim() || channelFilters.status !== 'ALL');
  const postTargetCount = category.channels.filter((item) => !item.isCollected && item.status === 'ACTIVE').length;

  const channelColumns: ColumnsType<Channel> = [
    {
      title: '名称',
      key: 'name',
      width: 180,
      render: (_, item) => <Text strong>{item.name || item.username || item.chatId}</Text>,
    },
    {
      title: '所属账号',
      dataIndex: 'accountKey',
      key: 'accountKey',
      width: 160,
      render: (value: Channel['accountKey']) => value || <Text type="secondary">-</Text>,
    },
    {
      title: '标识',
      key: 'identity',
      width: 180,
      render: (_, item) => <Text type="secondary">{item.username ? `@${item.username.replace(/^@/, '')}` : item.chatId}</Text>,
    },
    { title: '状态', key: 'status', width: 110, render: (_, item) => statusTag(item.status) },
    ...(channelCollectionStatus === 'collected' ? [{
      title: '广告清理',
      key: 'cleanup',
      width: 110,
      render: (_: unknown, item: Channel) => (
        <Switch checked={item.adCleanupEnabled} checkedChildren="开" unCheckedChildren="关" loading={cleanupSavingId === item.id} onChange={(checked) => void setChannelCleanup(item, checked)} />
      ),
    }, {
      title: <Tooltip title="只作用于广告池推送到这个频道的消息。开启删上一条后，下次推送新广告前会先删掉最近一条。分钟数是新广告的保留时间，留空表示不自毁。">推送处理</Tooltip>,
      key: 'pushLifetime',
      width: 230,
      render: (_: unknown, item: Channel) => (
        <div className="channel-push-controls">
          <Space size={8}>
            <Switch checked={item.replacePreviousPush} checkedChildren="开" unCheckedChildren="关" loading={replaceSavingId === item.id} onChange={(checked) => void setReplacePreviousPush(item, checked)} />
            <Text>删上一条</Text>
          </Space>
          <ChannelPushTtl channel={item} saving={ttlSavingId === item.id} onCommit={(target, minutes) => void setPushTtl(target, minutes)} />
        </div>
      ),
    }] : []),
    {
      title: '',
      key: 'actions',
      width: 210,
      render: (_, item) => (
        <Space size={0} wrap={false}>
          {item.isCollected ? (
            <Popconfirm title="将频道移至未收录？" description="此频道将接收普通帖子，并停止接收一级分类的广告池推送。" okText="移至未收录" cancelText="取消" onConfirm={() => void setChannelCollected(item, false)}>
              <Button type="link" size="small" icon={<ClockCircleOutlined />} loading={channelSavingId === item.id}>取消收录</Button>
            </Popconfirm>
          ) : (
            <Button type="link" size="small" icon={<CheckCircleOutlined />} loading={channelSavingId === item.id} onClick={() => void setChannelCollected(item, true)}>收录</Button>
          )}
          <Button type="link" size="small" icon={<UserAddOutlined />} onClick={() => openChannelAdmin(item)}>添加管理员</Button>
          <Button type="link" size="small" icon={<EditOutlined />} onClick={() => onEditResource(category, 'channels', item.id)}>编辑</Button>
        </Space>
      ),
    },
  ];

  return (
    <div className="category-workspace">
      <Breadcrumb
        className="workspace-breadcrumb"
        items={[
          { title: <button type="button" className="breadcrumb-link" onClick={onOpenOverview}>分类管理</button> },
          { title: <button type="button" className="breadcrumb-link" onClick={() => onSelectCategory(parent.id)}>{parent.name}</button> },
          { title: category.name },
        ]}
      />
      <div className="page-toolbar">
        <div>
          <Space align="center" size={10}>
            <span className="category-dot lg" style={{ background: category.color }} />
            <Title level={4}>{category.name}</Title>
            {statusTag(category.status)}
          </Space>
          <div className="workspace-caption">二级分类 · 属于「{parent.name}」· 默认体裁 {contentFormatLabel(category.contentFormat)}</div>
        </div>
        <Space wrap>
          <Select
            className="workspace-mobile-switch"
            value={category.id}
            onChange={onSelectCategory}
            options={groupedCategoryOptions(primaryCategories, childrenOf)}
          />
          <Button icon={<EditOutlined />} onClick={() => onEditCategory(category)}>编辑</Button>
          <Button danger icon={<DeleteOutlined />} onClick={() => onDeleteCategory(category)}>删除</Button>
        </Space>
      </div>
      {category.description && <Text type="secondary" className="workspace-description">{category.description}</Text>}
      <div className={`inherit-bar${missingBot ? ' warn' : ''}`}>
        <span>
          {missingBot
            ? `一级「${parent.name}」还没有机器人，添加频道前请先配置。`
            : `发布使用一级「${parent.name}」的机器人（${botNames}）和按钮模板（${templateNames}）。`}
        </span>
        <Button type="link" size="small" onClick={() => onSelectCategory(parent.id)}>查看一级分类</Button>
      </div>
      {!landingReady ? (
        <Card className="workspace-panel workspace-main-panel" bordered={false}>
          <div className="loading-state"><Spin /></div>
        </Card>
      ) : (
        <>
          <div className="workspace-switcher">
            <div className="workspace-switcher-group" role="tablist" aria-label="二级工作台">
              <button type="button" role="tab" aria-selected={view === 'produce'} className={view === 'produce' ? 'active' : ''} onClick={() => setView('produce')}>
                <ThunderboltOutlined />内容生产
              </button>
              <button type="button" role="tab" aria-selected={view === 'posts'} className={view === 'posts' ? 'active' : ''} onClick={() => setView('posts')}>
                <BookOutlined />帖子库
              </button>
              <button type="button" role="tab" aria-selected={view === 'channels'} className={view === 'channels' ? 'active' : ''} onClick={() => setView('channels')}>
                <TeamOutlined />频道
              </button>
            </div>
          </div>
          <div style={{ display: view === 'produce' ? undefined : 'none' }}>
            <Card className="workspace-panel workspace-main-panel" bordered={false}>
              <AiProductionPanel
                category={category}
                parent={parent}
                onChanged={handleProductionChanged}
                onThumbProgress={handleThumbProgress}
                onGoToPosts={() => setView('posts')}
              />
            </Card>
          </div>
          {view !== 'produce' && (
            <div className="workspace-delivery">
              <div className="publish-summary">
                {`普通帖子每轮为全部未收录且启用的频道各分配 1 条未发送帖子 · ${postTargetCount} 个目标频道 · 使用一级「${parent.name}」的按钮模板${view === 'posts' ? ` · ${scheduleSummary(postSchedule ?? { intervalHours: category.publishIntervalHours ?? 0, lastPublishedAt: null, nextEligibleAt: null })}` : ''}`}
              </div>
              <Card className="workspace-panel workspace-main-panel workspace-delivery-panel" bordered={false}>
                {view === 'posts' && (
                  <>
                    <div className="posts-status-tabs" role="tablist" aria-label="帖子库">
                      <button type="button" role="tab" aria-selected={postLibraryTab === 'pending'} className={postLibraryTab === 'pending' ? 'active' : ''} onClick={() => switchPostStatus('pending')}>
                        <ClockCircleOutlined />待发送<span className="posts-status-count">{postCounts.pending}</span>
                      </button>
                      <button type="button" role="tab" aria-selected={postLibraryTab === 'sent'} className={postLibraryTab === 'sent' ? 'active' : ''} onClick={() => switchPostStatus('sent')}>
                        <CheckCircleOutlined />已发送<span className="posts-status-count">{postCounts.sent}</span>
                      </button>
                    </div>
                    <>
                    {hasPosts && postTargetCount === 0 && (
                      <Alert type="warning" showIcon className="workspace-alert" message="没有未收录且启用的频道，无法发布普通帖子。" action={<Button size="small" onClick={() => setView('channels')}>查看频道</Button>} />
                    )}
                    <List
                      loading={postsLoading}
                      dataSource={posts}
                      locale={{ emptyText: postSendStatus === 'sent'
                        ? <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="还没有已发送的帖子。" />
                        : <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="还没有待发送的帖子。配图完成后会自动进入。"><Button type="primary" onClick={() => setView('produce')}>去内容生产</Button></Empty> }}
                      renderItem={(post) => (
                        <List.Item actions={[<Space key="actions" size={0} wrap={false}>
                          {!post.publishedAt && post.deliveryStatus !== 'SENT' && (post.deliveryStatus === 'SENDING'
                            ? <Button type="link" icon={<SendOutlined />} disabled>发送中</Button>
                            : post.channels.length === 0
                              ? <Button type="link" icon={<SendOutlined />} onClick={() => void publishPost(post)}>{post.deliveryStatus === 'FAILED' ? '重试发送' : '发布'}</Button>
                              : <Popconfirm
                                  title={post.deliveryStatus === 'FAILED' ? '重试发送？' : '发布到频道？'}
                                  description={post.assignedChannel && post.channels.some((channel) => channel.id === post.assignedChannel?.id)
                                    ? `将发送到已分配频道“${post.assignedChannel.name}”，成功后不可再次发送。`
                                    : `将按轮转顺序分配到 1 个未收录且启用的频道，成功后不可再次发送。`}
                                  okText="发布"
                                  cancelText="取消"
                                  onConfirm={() => void publishPost(post)}
                                >
                                  <Button type="link" icon={<SendOutlined />} loading={publishingId === post.id}>{post.deliveryStatus === 'FAILED' ? '重试发送' : '发布'}</Button>
                                </Popconfirm>)}
                          <Button type="link" icon={<BookOutlined />} onClick={() => onPreviewPost(post)}>预览</Button>
                          <Popconfirm title="永久删除这篇帖子？" description="内容和关联缩略图将一并删除，无法恢复。" okText="永久删除" cancelText="取消" okButtonProps={{ danger: true }} onConfirm={() => void removePost(post)}><Button type="link" danger icon={<DeleteOutlined />}>删除</Button></Popconfirm>
                        </Space>]}>
                          <List.Item.Meta
                            avatar={post.thumbnailUrl ? <Avatar shape="square" size={64} src={post.thumbnailUrl} /> : <Avatar shape="square" size={64} icon={<FileSearchOutlined />} />}
                            title={<Text strong>{post.title}</Text>}
                            description={<Space size={8} wrap>
                              <Text type="secondary">{new Date(postSendStatus === 'sent' && post.publishedAt ? post.publishedAt : post.createdAt).toLocaleString()}</Text>
                              <Text type="secondary">{post.buttons.length} 个按钮</Text>
                              {post.silent ? <Tag>静默发送</Tag> : null}
                              {post.publishedAt || post.deliveryStatus === 'SENT'
                                ? <Tag color="success">{post.assignedChannel ? `已发送至 ${post.assignedChannel.name}` : '历史已发送'}</Tag>
                                : post.deliveryStatus === 'FAILED'
                                  ? <Tag color="error">发送失败</Tag>
                                  : post.deliveryStatus === 'SENDING'
                                    ? <Tag color="processing">发送中</Tag>
                                    : <Tag color="processing">待发送</Tag>}
                              {!post.publishedAt && post.assignedChannel ? <Tag>{`已分配 ${post.assignedChannel.name}`}</Tag> : null}
                              {post.publishError ? <Text type="danger" title={post.publishError}>{post.publishError}</Text> : null}
                            </Space>}
                          />
                        </List.Item>
                      )}
                    />
                    {postTotal > 0 && <Pagination style={{ marginTop: 16, textAlign: 'right' }} current={postPage} pageSize={postPageSize} total={postTotal} showSizeChanger pageSizeOptions={[10, 20, 50]} showTotal={(total) => `共 ${total} 篇`} onChange={(page, pageSize) => void loadPosts(page, pageSize)} />}
                    </>
                  </>
                )}
                {view === 'channels' && (
                  <>
                    <div className="posts-status-tabs" role="tablist" aria-label="频道收录状态">
                      <button type="button" role="tab" aria-selected={channelCollectionStatus === 'collected'} className={channelCollectionStatus === 'collected' ? 'active' : ''} onClick={() => setChannelCollectionStatus('collected')}>
                        <CheckCircleOutlined />已收录<span className="posts-status-count">{channelCounts.collected}</span>
                      </button>
                      <button type="button" role="tab" aria-selected={channelCollectionStatus === 'uncollected'} className={channelCollectionStatus === 'uncollected' ? 'active' : ''} onClick={() => setChannelCollectionStatus('uncollected')}>
                        <ClockCircleOutlined />未收录<span className="posts-status-count">{channelCounts.uncollected}</span>
                      </button>
                    </div>
                    {hasPosts && category.channels.length === 0 && (
                      <Alert type="warning" showIcon className="workspace-alert" message="已有帖子，但还没有绑定频道，无法发布。" />
                    )}
                    {channelCollectionStatus === 'collected' && <ChannelCleanupPanel categoryId={category.id} parentName={parent.name} onOpenLibrary={() => onSelectCategory(parent.id)} />}
                    <div className="channel-filter-bar">
                      <Input allowClear prefix={<SearchOutlined />} placeholder="搜索名称" value={channelFilters.name} onChange={(event) => setChannelFilters((current) => ({ ...current, name: event.target.value }))} />
                      <Input allowClear prefix={<SearchOutlined />} placeholder="搜索标识" value={channelFilters.identity} onChange={(event) => setChannelFilters((current) => ({ ...current, identity: event.target.value }))} />
                      <Input allowClear prefix={<SearchOutlined />} placeholder="搜索所属账号" value={channelFilters.accountKey} onChange={(event) => setChannelFilters((current) => ({ ...current, accountKey: event.target.value }))} />
                      <Select aria-label="筛选频道状态" value={channelFilters.status} onChange={(status: ResourceStatus | 'ALL') => setChannelFilters((current) => ({ ...current, status }))} options={[{ value: 'ALL', label: '全部状态' }, { value: 'ACTIVE', label: '启用' }, { value: 'INACTIVE', label: '停用' }, { value: 'PENDING', label: '待验证' }, { value: 'ERROR', label: '异常' }]} />
                      <Button icon={<ReloadOutlined />} disabled={!hasChannelFilters} onClick={() => setChannelFilters({ name: '', identity: '', accountKey: '', status: 'ALL' })}>重置</Button>
                    </div>
                    <div className="results-toolbar">
                      <Button type="primary" icon={<PlusOutlined />} onClick={() => onEditResource(category, 'channels')}>添加频道</Button>
                    </div>
                    {visibleChannels.length === 0 ? (
                      <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={hasChannelFilters && filteredChannelTab.length > 0 ? '没有符合筛选条件的频道。' : channelCollectionStatus === 'collected' ? '还没有已收录的频道。' : '还没有未收录的频道。'}>
                        {hasChannelFilters && filteredChannelTab.length > 0
                          ? <Button icon={<ReloadOutlined />} onClick={() => setChannelFilters({ name: '', identity: '', accountKey: '', status: 'ALL' })}>重置筛选</Button>
                          : channelCollectionStatus === 'collected' && channelCounts.uncollected > 0
                          ? <Button onClick={() => setChannelCollectionStatus('uncollected')}>查看未收录频道</Button>
                          : <Button type="primary" icon={<PlusOutlined />} onClick={() => onEditResource(category, 'channels')}>添加频道</Button>}
                      </Empty>
                    ) : <Table rowKey="id" columns={channelColumns} dataSource={visibleChannels} pagination={false} scroll={{ x: 1290 }} />}
                  </>
                )}
              </Card>
            </div>
          )}
        </>
      )}
      <Modal
        title={channelAdminTarget ? `为“${channelAdminTarget.name}”添加管理员` : '添加管理员'}
        open={Boolean(channelAdminTarget)}
        okText="添加管理员"
        cancelText="取消"
        confirmLoading={channelAdminSaving}
        onOk={() => channelAdminForm.submit()}
        onCancel={() => { if (!channelAdminSaving) { setChannelAdminTarget(undefined); channelAdminForm.resetFields(); } }}
        destroyOnHidden
      >
        <Form form={channelAdminForm} layout="vertical" initialValues={channelAdminDefaults} onFinish={(values) => void submitChannelAdmin(values)}>
          <Form.Item name="userId" label="Telegram 用户 ID" extra="请输入数字用户 ID，不能使用 @用户名。" rules={[{ required: true, message: '请输入 Telegram 用户 ID' }, { pattern: /^[1-9]\d*$/, message: '用户 ID 必须为正整数' }]}>
            <Input inputMode="numeric" placeholder="例如：123456789" maxLength={16} />
          </Form.Item>
          <div className="form-divider">管理员权限</div>
          <div className="channel-admin-permissions">
            {channelAdminPermissionOptions.map((option) => (
              <Form.Item key={option.key} name={option.key} valuePropName="checked" noStyle>
                <Checkbox>{option.label}</Checkbox>
              </Form.Item>
            ))}
          </div>
        </Form>
      </Modal>
    </div>
  );
}
