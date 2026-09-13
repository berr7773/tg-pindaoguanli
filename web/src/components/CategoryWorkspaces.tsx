import { useEffect, useRef, useState } from 'react';
import { Alert, App, Avatar, Breadcrumb, Button, Card, Col, Empty, List, Pagination, Popconfirm, Row, Select, Space, Spin, Table, Tag, Typography } from 'antd';
import type { ColumnsType } from 'antd/es/table';
import { BookOutlined, CheckCircleOutlined, ClockCircleOutlined, DeleteOutlined, EditOutlined, FileSearchOutlined, NotificationOutlined, PlusOutlined, SendOutlined, TeamOutlined, ThunderboltOutlined } from '@ant-design/icons';
import { deleteComposedPost, describePublishResult, getAiWorkspace, getComposedPosts, publishComposedPost } from '../api';
import type { AiWorkspace, Bot, ButtonTemplate, Category, Channel, ComposedPost, PublishSchedule, ResourceType } from '../types';
import { contentFormatLabel } from '../contentPrompt';
import AdPoolPanel from './AdPoolPanel';
import AiProductionPanel from './AiProductionPanel';
import { previewTemplateButtons, resourceList, resourceMeta, resourceSummary, statusTag } from './categoryDisplay';
import { TelegramButtonGrid } from './TelegramButtonGrid';

const { Text, Title } = Typography;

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
      width: 210,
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
  secondaryItems,
  primaryCategories,
  childrenOf,
  onSelectCategory,
  onOpenOverview,
  onEditCategory,
  onDeleteCategory,
  onEditResource,
}: SharedProps & { secondaryItems: Category[]; childrenOf: (id: string) => Category[] }) {
  const childColumns: ColumnsType<Category> = [
    {
      title: '二级分类',
      key: 'name',
      render: (_, item) => (
        <div className="category-cell">
          <span className="category-dot" style={{ background: item.color }} />
          <div>
            <Text strong>{item.name}</Text>
            <div className="muted">{item.description || contentFormatLabel(item.contentFormat)}</div>
          </div>
        </div>
      ),
    },
    { title: '频道', key: 'channels', width: 110, render: (_, item) => <Text>{item.channels.length} 个</Text> },
    { title: '状态', key: 'status', width: 110, render: (_, item) => statusTag(item.status) },
    {
      title: '',
      key: 'actions',
      width: 210,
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
          <div className="workspace-caption">一级分类 · 配置机器人、按钮模板，以及所有二级共用的内容策略</div>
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
      <Card
        className="workspace-panel"
        title="二级分类"
        extra={<Button type="link" icon={<PlusOutlined />} onClick={() => onEditCategory(undefined, category.id)}>新增</Button>}
      >
        {secondaryItems.length === 0 ? (
          <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="还没有二级分类。二级分类用来管理频道和内容生产。">
            <Button type="primary" icon={<PlusOutlined />} onClick={() => onEditCategory(undefined, category.id)}>新增二级分类</Button>
          </Empty>
        ) : (
          <Table
            className="clickable-rows"
            rowKey="id"
            columns={childColumns}
            dataSource={secondaryItems}
            pagination={false}
            onRow={(item) => ({ onClick: () => onSelectCategory(item.id) })}
          />
        )}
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

function scheduleSummary(schedule?: PublishSchedule | null) {
  if (!schedule || schedule.intervalHours <= 0) return '自动发送已关闭，只手动发布。';
  const last = schedule.lastPublishedAt ? new Date(schedule.lastPublishedAt).toLocaleString() : '尚未发送';
  const next = schedule.nextEligibleAt ? new Date(schedule.nextEligibleAt).toLocaleString() : '现在';
  return `每 ${schedule.intervalHours} 小时自动发最早一条未发帖 · 上次 ${last} · 下一次最早 ${next}`;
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
  onProductionChanged: () => void;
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
  const [postLibraryTab, setPostLibraryTab] = useState<'pending' | 'sent' | 'ads'>('pending');
  const [postCounts, setPostCounts] = useState({ pending: 0, sent: 0 });
  const [postSchedule, setPostSchedule] = useState<PublishSchedule>();
  const [publishingId, setPublishingId] = useState<string>();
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
    onProductionChanged();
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
    if (!post.channels.length) {
      message.warning('还没有绑定频道，无法发布');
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

  const botNames = parent.bots.map((item) => item.name).join('、') || '未配置';
  const templateNames = parent.buttonTemplates.map((item) => item.name).join('、') || '未配置';
  const missingBot = parent.bots.length === 0;

  const channelColumns: ColumnsType<Channel> = [
    {
      title: '名称',
      key: 'name',
      render: (_, item) => <Text strong>{item.name || item.username || item.chatId}</Text>,
    },
    {
      title: '标识',
      key: 'identity',
      render: (_, item) => <Text type="secondary">{item.username ? `@${item.username.replace(/^@/, '')}` : item.chatId}</Text>,
    },
    { title: '状态', key: 'status', width: 110, render: (_, item) => statusTag(item.status) },
    {
      title: '',
      key: 'actions',
      width: 90,
      render: (_, item) => (
        <Button type="link" size="small" icon={<EditOutlined />} onClick={() => onEditResource(category, 'channels', item.id)}>编辑</Button>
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
                {view === 'posts' && postLibraryTab === 'ads'
                  ? `广告帖发到本分类 ${category.channels.length} 个频道，使用每条广告自己的按钮。`
                  : `将发到 ${category.channels.length} 个频道 · 使用一级「${parent.name}」的按钮模板${view === 'posts' ? ` · ${scheduleSummary(postSchedule ?? { intervalHours: category.publishIntervalHours ?? 0, lastPublishedAt: null, nextEligibleAt: null })}` : ''}`}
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
                      <button type="button" role="tab" aria-selected={postLibraryTab === 'ads'} className={postLibraryTab === 'ads' ? 'active' : ''} onClick={() => setPostLibraryTab('ads')}>
                        <NotificationOutlined />广告池
                      </button>
                    </div>
                    {postLibraryTab === 'ads' ? (
                      <AdPoolPanel category={category} onPreview={onPreviewPost} refreshToken={postsTick} />
                    ) : (
                    <>
                    {hasPosts && category.channels.length === 0 && (
                      <Alert type="warning" showIcon className="workspace-alert" message="已有帖子，但还没有绑定频道，无法发布。" action={<Button size="small" onClick={() => setView('channels')}>去频道页绑定</Button>} />
                    )}
                    <List
                      loading={postsLoading}
                      dataSource={posts}
                      locale={{ emptyText: postSendStatus === 'sent'
                        ? <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="还没有已发送的帖子。" />
                        : <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="还没有待发送的帖子。配图完成后会自动进入。"><Button type="primary" onClick={() => setView('produce')}>去内容生产</Button></Empty> }}
                      renderItem={(post) => (
                        <List.Item actions={[<Space key="actions" size={0} wrap={false}>
                          {post.channels.length === 0
                            ? <Button type="link" icon={<SendOutlined />} onClick={() => void publishPost(post)}>{postSendStatus === 'sent' ? '再次发布' : '发布'}</Button>
                            : <Popconfirm title={postSendStatus === 'sent' ? '再次发到频道？' : '发布到频道？'} description={`将用一级「${parent.name}」的机器人发到 ${post.channels.length} 个频道。`} okText="发布" cancelText="取消" onConfirm={() => void publishPost(post)}>
                              <Button type="link" icon={<SendOutlined />} loading={publishingId === post.id}>{postSendStatus === 'sent' ? '再次发布' : '发布'}</Button>
                            </Popconfirm>}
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
                              {postSendStatus === 'pending' ? <Tag color="processing">待发送</Tag> : <Tag color="success">已发送</Tag>}
                            </Space>}
                          />
                        </List.Item>
                      )}
                    />
                    {postTotal > 0 && <Pagination style={{ marginTop: 16, textAlign: 'right' }} current={postPage} pageSize={postPageSize} total={postTotal} showSizeChanger pageSizeOptions={[10, 20, 50]} showTotal={(total) => `共 ${total} 篇`} onChange={(page, pageSize) => void loadPosts(page, pageSize)} />}
                    </>
                    )}
                  </>
                )}
                {view === 'channels' && (
                  <>
                    {hasPosts && category.channels.length === 0 && (
                      <Alert type="warning" showIcon className="workspace-alert" message="已有帖子，但还没有绑定频道，无法发布。" />
                    )}
                    {category.channels.length === 0 ? (
                      <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="还没有频道。">
                        <Button type="primary" icon={<PlusOutlined />} onClick={() => onEditResource(category, 'channels')}>添加频道</Button>
                      </Empty>
                    ) : (
                      <>
                        <div className="results-toolbar">
                          <Button type="primary" icon={<PlusOutlined />} onClick={() => onEditResource(category, 'channels')}>添加频道</Button>
                        </div>
                        <Table rowKey="id" columns={channelColumns} dataSource={category.channels} pagination={false} />
                      </>
                    )}
                  </>
                )}
              </Card>
            </div>
          )}
        </>
      )}
    </div>
  );
}
