import { useEffect, useMemo, useRef, useState } from 'react';
import { App, Button, Card, Col, Collapse, Empty, Form, Input, InputNumber, List, Pagination, Row, Space, Spin, Table, Tag, Tooltip, Typography } from 'antd';
import type { ColumnsType } from 'antd/es/table';
import { BookOutlined, FileTextOutlined, FormOutlined, PictureOutlined, ReloadOutlined, RetweetOutlined } from '@ant-design/icons';
import { generateArticles, generateThumbnails, generateTitles, getAiWorkspace, getComposedPosts, retryAiTasks, retryAiTitle } from '../api';
import { contentFormatLabel } from '../contentPrompt';
import { TelegramButtonGrid } from './TelegramButtonGrid';
import type { AiArticle, AiThumbnail, AiTitle, Category, ComposedPost } from '../types';

const ARCHIVED_PAGE_SIZE_OPTIONS = [10, 20, 50];
const FLOW_STEPS = [
  { title: '标题', hint: '选题出标题', icon: <FileTextOutlined /> },
  { title: '内容', hint: '按标题写正文', icon: <FormOutlined /> },
  { title: '配图', hint: '给正文配封面', icon: <PictureOutlined /> },
  { title: '已入库', hint: '完整帖进帖子库', icon: <BookOutlined /> },
] as const;

const { Text, Paragraph } = Typography;

type Props = {
  category: Category;
  parent?: Category;
  onChanged?: () => void;
  onThumbProgress?: () => void;
  onGoToPosts?: () => void;
};

function isPendingAi(item: { status: string }) {
  return item.status === 'QUEUED' || item.status === 'RUNNING';
}

function titleTaskTime(item: AiTitle) {
  const value = item.status === 'QUEUED'
    ? item.createdAt
    : item.status === 'RUNNING'
      ? item.startedAt || item.createdAt
      : item.finishedAt || item.updatedAt || item.createdAt;
  return new Date(value).toLocaleString();
}

function aiStatusTag(status: string, doneLabel = '已完成', errorMessage?: string | null) {
  if (status === 'COMPLETED') return <Tag color="success">{doneLabel}</Tag>;
  if (status === 'FAILED') return <Tooltip title={errorMessage || '生成失败'}><Tag color="error">失败</Tag></Tooltip>;
  if (status === 'QUEUED') return <Tag color="processing">排队中</Tag>;
  if (status === 'RUNNING') return <Tag color="processing">生成中</Tag>;
  return <Tag>{status}</Tag>;
}

function thumbStatusTag(thumb?: AiThumbnail) {
  if (!thumb) return <Tag>待配图</Tag>;
  if (thumb.status === 'COMPLETED') return <Tag color="success">已配图</Tag>;
  return aiStatusTag(thumb.status, '已配图', thumb.errorMessage);
}

export default function AiProductionPanel({ category, parent, onChanged, onThumbProgress, onGoToPosts }: Props) {
  const { message } = App.useApp();
  const [titles, setTitles] = useState<AiTitle[]>([]);
  const [articles, setArticles] = useState<AiArticle[]>([]);
  const [thumbnails, setThumbnails] = useState<AiThumbnail[]>([]);
  const [step, setStep] = useState(0);
  const [loading, setLoading] = useState(false);
  const [enqueueing, setEnqueueing] = useState(false);
  const [selectedTitleIds, setSelectedTitleIds] = useState<string[]>([]);
  const [selectedArticleIds, setSelectedArticleIds] = useState<string[]>([]);
  const [archivedPosts, setArchivedPosts] = useState<ComposedPost[]>([]);
  const [archivedPage, setArchivedPage] = useState(1);
  const [archivedPageSize, setArchivedPageSize] = useState(10);
  const [archivedTotal, setArchivedTotal] = useState(0);
  const [archivedLoading, setArchivedLoading] = useState(false);
  const [form] = Form.useForm<{ topic: string; count: number; instruction?: string }>();
  const onChangedRef = useRef(onChanged);
  onChangedRef.current = onChanged;
  const onThumbProgressRef = useRef(onThumbProgress);
  onThumbProgressRef.current = onThumbProgress;
  const pendingWatchRef = useRef(false);
  const pendingKindsRef = useRef({ titles: false, articles: false, thumbs: false });
  const stepRef = useRef(0);
  const archivedPageRef = useRef(1);
  const archivedPageSizeRef = useRef(10);
  stepRef.current = step;
  archivedPageRef.current = archivedPage;
  archivedPageSizeRef.current = archivedPageSize;

  const latestArticleByTitle = useMemo(() => {
    const map = new Map<string, AiArticle>();
    for (const item of [...articles].reverse()) map.set(item.titleId, item);
    return map;
  }, [articles]);
  const latestThumbByArticle = useMemo(() => {
    const map = new Map<string, AiThumbnail>();
    for (const item of thumbnails) {
      const current = map.get(item.articleId);
      if (!current || item.updatedAt > current.updatedAt) map.set(item.articleId, item);
    }
    return map;
  }, [thumbnails]);
  const articleStatusForTitle = (item: AiTitle) => latestArticleByTitle.get(item.id)?.status ?? item.articleStatus;
  const thumbnailStatusForArticle = (item: AiArticle) => latestThumbByArticle.get(item.id)?.status ?? item.thumbnailStatus;
  const unusedTitles = useMemo(() => titles.filter((item) => {
    if (item.status !== 'COMPLETED') return false;
    const articleStatus = articleStatusForTitle(item);
    return !articleStatus || articleStatus === 'FAILED';
  }), [titles, latestArticleByTitle]);
  const usedTitles = useMemo(() => titles.filter((item) => {
    const articleStatus = articleStatusForTitle(item);
    return articleStatus === 'QUEUED' || articleStatus === 'RUNNING' || articleStatus === 'COMPLETED';
  }), [titles, latestArticleByTitle]);
  const openTitles = useMemo(() => titles.filter((item) => !usedTitles.some((used) => used.id === item.id)), [titles, usedTitles]);
  const unusedArticles = useMemo(() => articles.filter((item) => item.status !== 'COMPLETED' || thumbnailStatusForArticle(item) !== 'COMPLETED'), [articles, latestThumbByArticle]);
  const usedArticles = useMemo(() => articles.filter((item) => item.status === 'COMPLETED' && thumbnailStatusForArticle(item) === 'COMPLETED'), [articles, latestThumbByArticle]);
  const selectableArticleIds = useMemo(() => unusedArticles.filter((item) => {
    if (item.status !== 'COMPLETED') return false;
    const thumbnailStatus = thumbnailStatusForArticle(item);
    return !thumbnailStatus || thumbnailStatus === 'FAILED';
  }).map((item) => item.id), [unusedArticles, latestThumbByArticle]);
  const retryableCount = useMemo(() => selectedArticleIds.filter((id) => {
    const article = articles.find((item) => item.id === id);
    return article ? thumbnailStatusForArticle(article) === 'FAILED' : false;
  }).length, [selectedArticleIds, articles, latestThumbByArticle]);
  const unusedThumbs = useMemo(() => thumbnails.filter((item) => item.status !== 'COMPLETED'), [thumbnails]);
  const usedThumbs = useMemo(() => thumbnails.filter((item) => item.status === 'COMPLETED'), [thumbnails]);
  const failedTitles = useMemo(() => titles.filter((item) => item.status === 'FAILED'), [titles]);
  const failedArticles = useMemo(() => articles.filter((item) => item.status === 'FAILED'), [articles]);
  const failedThumbnails = useMemo(() => thumbnails.filter((item) => item.status === 'FAILED'), [thumbnails]);
  const pendingItems = [...titles, ...articles, ...thumbnails].filter(isPendingAi);
  const hasPendingWork = pendingItems.length > 0;
  const queuedCount = pendingItems.filter((item) => item.status === 'QUEUED').length;
  const runningCount = pendingItems.filter((item) => item.status === 'RUNNING').length;

  const composeButtons = useMemo(
    () => (parent?.buttonTemplates ?? []).filter((item) => item.status === 'ACTIVE').flatMap((item) => item.buttons),
    [parent],
  );
  const parentStrategy = parent?.contentPrompt?.trim() || '';
  const categoryStrategy = category.contentPrompt?.trim() || '';
  const formatName = contentFormatLabel(category.contentFormat);

  async function load() {
    const workspace = await getAiWorkspace(category.id);
    setTitles(workspace.titles);
    setArticles(workspace.articles);
    setThumbnails(workspace.thumbnails);
    return workspace;
  }

  async function loadArchivedPosts(page = archivedPageRef.current, pageSize = archivedPageSizeRef.current) {
    setArchivedLoading(true);
    try {
      const result = await getComposedPosts(category.id, page, pageSize, 'all');
      setArchivedPosts(result.data);
      setArchivedPage(result.pagination.page);
      setArchivedPageSize(result.pagination.pageSize);
      setArchivedTotal(result.pagination.total);
    } catch (error) {
      message.error(error instanceof Error ? error.message : '已入库列表加载失败');
    } finally {
      setArchivedLoading(false);
    }
  }

  useEffect(() => {
    setLoading(true);
    void load().then((workspace) => {
      form.setFieldsValue({ topic: category.name });
      setSelectedTitleIds([]);
      setSelectedArticleIds([]);
      setArchivedPosts([]);
      setArchivedPage(1);
      setArchivedPageSize(10);
      setArchivedTotal(0);
      const pendingTitlesNow = workspace.titles.some(isPendingAi);
      const pendingArticlesNow = workspace.articles.some(isPendingAi);
      const pendingThumbsNow = workspace.thumbnails.some(isPendingAi);
      pendingWatchRef.current = pendingTitlesNow || pendingArticlesNow || pendingThumbsNow;
      pendingKindsRef.current = { titles: pendingTitlesNow, articles: pendingArticlesNow, thumbs: pendingThumbsNow };
      setStep(pendingThumbsNow ? 2 : pendingArticlesNow ? 1 : 0);
    }).catch((error) => {
      message.error(error instanceof Error ? error.message : 'AI 生产数据加载失败');
    }).finally(() => setLoading(false));
  }, [category.id]);

  useEffect(() => {
    if (!hasPendingWork) return;
    let cancelled = false;
    const timer = window.setInterval(() => {
      void getAiWorkspace(category.id).then((workspace) => {
        if (cancelled) return;
        setTitles(workspace.titles);
        setArticles(workspace.articles);
        setThumbnails(workspace.thumbnails);
        onThumbProgressRef.current?.();
        const titlesPending = workspace.titles.some(isPendingAi);
        const articlesPending = workspace.articles.some(isPendingAi);
        const thumbsPending = workspace.thumbnails.some(isPendingAi);
        if (pendingKindsRef.current.titles && !titlesPending) {
          const failed = workspace.titles.filter((item) => item.status === 'FAILED').length;
          const completed = workspace.titles.filter((item) => item.status === 'COMPLETED').length;
          if (failed) message.warning(`标题队列已结束：成功 ${completed} 个，失败 ${failed} 个`);
          else message.success(`标题已全部生成（${completed} 个）`);
          onChangedRef.current?.();
        }
        if (pendingKindsRef.current.articles && !articlesPending) {
          const failed = workspace.articles.filter((item) => item.status === 'FAILED').length;
          const completed = workspace.articles.filter((item) => item.status === 'COMPLETED').length;
          if (failed) message.warning(`内容队列已结束：成功 ${completed} 篇，失败 ${failed} 篇`);
          else message.success(`内容已全部生成（${completed} 篇）`);
          onChangedRef.current?.();
        }
        if (pendingKindsRef.current.thumbs && !thumbsPending) {
          const failed = workspace.thumbnails.filter((item) => item.status === 'FAILED').length;
          const completed = new Set(workspace.thumbnails.filter((item) => item.status === 'COMPLETED').map((item) => item.articleId)).size;
          if (failed) message.warning(`配图队列已结束：成功 ${completed} 篇，失败 ${failed} 张`);
          else message.success(`缩略图已全部生成（${completed} 篇）`);
          onChangedRef.current?.();
          if (stepRef.current === 3) void loadArchivedPosts();
        }
        pendingKindsRef.current = { titles: titlesPending, articles: articlesPending, thumbs: thumbsPending };
        pendingWatchRef.current = titlesPending || articlesPending || thumbsPending;
      }).catch(() => undefined);
    }, 2000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [category.id, hasPendingWork, message]);

  function goStep(next: number) {
    setStep(next);
    if (next === 1) setSelectedTitleIds(unusedTitles.map((item) => item.id));
    if (next === 2) setSelectedArticleIds(selectableArticleIds);
    if (next === 3) void loadArchivedPosts(1, archivedPageSizeRef.current);
  }

  async function createTitles() {
    const values = await form.validateFields();
    setEnqueueing(true);
    try {
      const nextTitles = await generateTitles(category.id, values);
      pendingKindsRef.current.titles = true;
      pendingWatchRef.current = true;
      setTitles((current) => [...nextTitles, ...current]);
      message.success(`已加入后台队列 ${nextTitles.length} 个`);
    } catch (error) {
      message.error(error instanceof Error ? error.message : '标题排队失败');
    } finally {
      setEnqueueing(false);
      await load();
    }
  }

  async function retryTitle(titleId: string) {
    setEnqueueing(true);
    try {
      const next = await retryAiTitle(category.id, titleId);
      setTitles((current) => current.map((item) => item.id === titleId ? next : item));
      pendingKindsRef.current.titles = true;
      pendingWatchRef.current = true;
      message.success('标题已重新加入队列');
    } catch (error) {
      message.error(error instanceof Error ? error.message : '标题重试失败');
    } finally {
      setEnqueueing(false);
      await load();
    }
  }

  async function retryFailedBatch(stage: 'TITLE' | 'ARTICLE' | 'THUMBNAIL', ids: string[]) {
    if (!ids.length) return;
    setEnqueueing(true);
    try {
      const result = await retryAiTasks(ids.map((id) => ({ id, stage })));
      const label = stage === 'TITLE' ? '标题' : stage === 'ARTICLE' ? '正文' : '配图';
      if (result.retried) {
        if (stage === 'TITLE') pendingKindsRef.current.titles = true;
        else if (stage === 'ARTICLE') pendingKindsRef.current.articles = true;
        else pendingKindsRef.current.thumbs = true;
        pendingWatchRef.current = true;
      }
      if (!result.retried) message.info(`所选失败${label}的状态已变化，无需重复重试`);
      else if (result.skipped) message.warning(`${result.retried} 个失败${label}已重新排队，${result.skipped} 个状态已变化并跳过`);
      else message.success(`${result.retried} 个失败${label}已重新加入队列`);
    } catch (error) {
      message.error(error instanceof Error ? error.message : '批量重试失败');
    } finally {
      setEnqueueing(false);
      await load();
    }
  }

  async function createArticles(titleIds?: string[]) {
    const ids = (titleIds ?? selectedTitleIds).filter((id) => unusedTitles.some((item) => item.id === id));
    if (!ids.length) { message.warning('请先勾选未使用的标题'); return; }
    setEnqueueing(true);
    try {
      const next = await generateArticles(category.id, ids);
      if (!next.length) {
        setSelectedTitleIds([]);
        message.info('所选标题已存在排队中、生成中或已完成的内容任务，无需重复生成');
        await load();
        return;
      }
      pendingKindsRef.current.articles = true;
      pendingWatchRef.current = true;
      setArticles((current) => [...next, ...current]);
      setSelectedTitleIds([]);
      message.success(`已加入后台队列 ${next.length} 个`);
    } catch (error) {
      message.error(error instanceof Error ? error.message : '内容排队失败');
    } finally {
      setEnqueueing(false);
      await load();
    }
  }

  async function createThumbnails(articleIds?: string[]) {
    const ids = (articleIds ?? selectedArticleIds).filter((id) => selectableArticleIds.includes(id));
    if (!ids.length) { message.warning('请先勾选未配图或配图失败的内容'); return; }
    setEnqueueing(true);
    try {
      const next = await generateThumbnails(category.id, ids);
      if (!next.length) {
        setSelectedArticleIds([]);
        message.info('所选内容已存在排队中、生成中或已完成的配图任务，无需重复生成');
        await load();
        return;
      }
      pendingWatchRef.current = true;
      setThumbnails((current) => [...next, ...current]);
      pendingKindsRef.current.thumbs = true;
      pendingWatchRef.current = true;
      message.success(`已加入配图队列 ${next.length} 个，将逐张生成`);
    } catch (error) {
      message.error(error instanceof Error ? error.message : '缩略图排队失败');
    } finally {
      setEnqueueing(false);
      await load();
    }
  }

  async function createFullPipeline() {
    const values = await form.validateFields();
    setEnqueueing(true);
    try {
      const nextTitles = await generateTitles(category.id, { ...values, fullPipeline: true });
      pendingKindsRef.current.titles = true;
      pendingWatchRef.current = true;
      setTitles((current) => [...nextTitles, ...current]);
      message.success(`已加入完整生产队列 ${nextTitles.length} 个，关闭页面也会继续`);
    } catch (error) {
      message.error(error instanceof Error ? error.message : '一键生成排队失败');
    } finally {
      setEnqueueing(false);
      await load();
    }
  }

  const unusedTitleColumns: ColumnsType<AiTitle> = [
    { title: '标题', dataIndex: 'title', key: 'title', render: (value: string) => <Text strong>{value}</Text> },
    { title: '主题', dataIndex: 'topic', key: 'topic', width: 160, render: (value: string) => <Tag color="blue">{value}</Tag> },
    { title: '时间', key: 'time', width: 180, render: (_, item) => <Text type="secondary">{titleTaskTime(item)}</Text> },
    { title: '状态', key: 'status', width: 180, render: (_, item) => {
      if (item.status === 'FAILED') return <Space size={4}>{aiStatusTag(item.status, '已完成', item.errorMessage)}<Button type="link" size="small" loading={enqueueing} onClick={() => void retryTitle(item.id)}>重试标题</Button></Space>;
      if (item.status !== 'COMPLETED') return aiStatusTag(item.status, '已完成', item.errorMessage);
      const article = latestArticleByTitle.get(item.id);
      const articleStatus = article?.status ?? item.articleStatus;
      const articleErrorMessage = article?.errorMessage ?? item.articleErrorMessage;
      if (!articleStatus) return <Tag>待写</Tag>;
      if (articleStatus === 'FAILED') return <Space size={4}>{aiStatusTag('FAILED', '已完成', articleErrorMessage)}<Button type="link" size="small" loading={enqueueing} onClick={() => void createArticles([item.id])}>重试正文</Button></Space>;
      if (articleStatus === 'QUEUED' || articleStatus === 'RUNNING') return aiStatusTag(articleStatus, '已完成', articleErrorMessage);
      return <Tag>待写</Tag>;
    } },
  ];
  const usedTitleColumns: ColumnsType<AiTitle> = [
    { title: '标题', dataIndex: 'title', key: 'title', render: (value: string) => <Text type="secondary">{value}</Text> },
    { title: '主题', dataIndex: 'topic', key: 'topic', width: 160, render: (value: string) => <Tag>{value}</Tag> },
    { title: '时间', key: 'time', width: 180, render: (_, item) => <Text type="secondary">{titleTaskTime(item)}</Text> },
    { title: '内容', key: 'article', width: 130, render: (_, item) => {
      const articleStatus = articleStatusForTitle(item);
      if (articleStatus === 'QUEUED') return <Tag color="processing">内容排队中</Tag>;
      if (articleStatus === 'RUNNING') return <Tag color="processing">内容生成中</Tag>;
      return <Tag color="default">已生成内容</Tag>;
    } },
  ];
  const unusedContentColumns: ColumnsType<AiArticle> = [
    { title: '标题', dataIndex: 'title', key: 'title', width: 240, render: (value: string) => <Text strong>{value}</Text> },
    { title: '内容', dataIndex: 'content', key: 'content', render: (value: string, item) => item.status === 'COMPLETED' ? <Paragraph ellipsis={{ rows: 2 }} style={{ margin: 0, maxWidth: 520 }}>{value}</Paragraph> : <Text type="secondary">{item.status === 'FAILED' ? '生成失败' : '后台生成中'}</Text> },
    { title: '状态', key: 'status', width: 180, render: (_, item) => {
      if (item.status === 'FAILED') return aiStatusTag(item.status, '已完成', item.errorMessage);
      if (item.status !== 'COMPLETED') return aiStatusTag(item.status, '已完成', item.errorMessage);
      const thumb = latestThumbByArticle.get(item.id);
      const thumbnailStatus = thumb?.status ?? item.thumbnailStatus;
      const thumbnailErrorMessage = thumb?.errorMessage ?? item.thumbnailErrorMessage;
      if (thumbnailStatus === 'FAILED') return <Space size={4}>{aiStatusTag('FAILED', '已配图', thumbnailErrorMessage)}<Button type="link" size="small" loading={enqueueing} onClick={() => void createThumbnails([item.id])}>重试配图</Button></Space>;
      if (thumbnailStatus === 'QUEUED' || thumbnailStatus === 'RUNNING') return aiStatusTag(thumbnailStatus, '已配图', thumbnailErrorMessage);
      if (thumbnailStatus === 'COMPLETED') return <Tag color="success">已配图</Tag>;
      return <Tag>待配图</Tag>;
    } },
  ];
  const usedContentColumns: ColumnsType<AiArticle> = [
    { title: '标题', dataIndex: 'title', key: 'title', width: 240, render: (value: string) => <Text type="secondary">{value}</Text> },
    { title: '内容', dataIndex: 'content', key: 'content', render: (value: string) => <Paragraph ellipsis={{ rows: 2 }} type="secondary" style={{ margin: 0, maxWidth: 520 }}>{value}</Paragraph> },
    { title: '配图', key: 'thumb', width: 110, render: () => <Tag>已配图</Tag> },
  ];

  const counts = {
    titles: titles.length,
    articles: articles.length,
    thumbs: usedArticles.length,
    posts: usedArticles.length,
  };
  const queueHint = hasPendingWork
    ? `后台生成中：排队 ${queuedCount}，生成中 ${runningCount}。切换页面不影响。`
    : '';

  const flowHasData = [counts.titles > 0, counts.articles > 0, counts.thumbs > 0, counts.posts > 0 || archivedTotal > 0];

  return (
    <div className="ai-production">
      <div className="ai-production-toolbar">
        <Text type="secondary">{queueHint || '主按钮只做当前步。一键生成会连续做到配图入库。'}</Text>
        <Button icon={<ReloadOutlined />} onClick={() => { void load(); if (step === 3) void loadArchivedPosts(); }} loading={loading || archivedLoading}>刷新</Button>
      </div>
      <div className="ai-strategy-inherit">
        <Text strong>沿用分类策略</Text>
        <Text type="secondary">
          一级「{parent?.name ?? '未关联'}」· 二级「{category.name}」· 体裁 {formatName}。系统格式（纯文本、字数、禁 Markdown）不可覆盖。
        </Text>
        {parentStrategy ? <Paragraph ellipsis={{ rows: 2 }} className="ai-strategy-snippet">{parentStrategy}</Paragraph> : <Text type="secondary">一级尚未填写内容策略，仍会按系统格式和分类名生成。</Text>}
        {categoryStrategy ? <Paragraph ellipsis={{ rows: 2 }} className="ai-strategy-snippet">{categoryStrategy}</Paragraph> : null}
      </div>
      <nav className="ai-flow" aria-label="内容生产流程">
        {FLOW_STEPS.map((item, index) => (
          <div className="ai-flow-item" key={item.title}>
            {index > 0 && <div className={`ai-flow-connector${step >= index ? ' reached' : ''}`} aria-hidden="true" />}
            <button
              type="button"
              className={`ai-flow-step${step === index ? ' active' : ''}${flowHasData[index] && step !== index ? ' done' : ''}`}
              onClick={() => goStep(index)}
            >
              <span className="ai-flow-num">{index + 1}</span>
              <span className="ai-flow-copy">
                <span className="ai-flow-title">{item.icon}{item.title}</span>
                <span className="ai-flow-hint">{item.hint}</span>
              </span>
            </button>
          </div>
        ))}
      </nav>
      {step === 0 && (
        <Card size="small" className="ai-step-card">
          <Form form={form} layout="vertical" initialValues={{ topic: category.name, count: 5 }} onFinish={() => void createTitles()}>
            <Row gutter={16}>
              <Col xs={24} md={16}>
                <Form.Item name="topic" label="本期选题" rules={[{ required: true, message: '请输入本期选题' }]} extra="这一批标题和正文共用同一选题">
                  <Input placeholder="例如：本周 CDN 回源失败排查" maxLength={160} />
                </Form.Item>
              </Col>
              <Col xs={12} md={8}>
                <Form.Item name="count" label="数量" rules={[{ required: true }]}>
                  <InputNumber min={1} max={20} style={{ width: '100%' }} />
                </Form.Item>
              </Col>
            </Row>
            <Collapse
              ghost
              className="ai-override-collapse"
              items={[{
                key: 'override',
                label: '本期覆盖（可选）',
                children: (
                  <Form.Item name="instruction" extra="只作用于这一批，不能放宽一级禁写。受众、语气仍以一级为准。">
                    <Input.TextArea rows={3} maxLength={500} showCount placeholder="例如：只写控制台操作，不写原理；点名某个具体报错码" />
                  </Form.Item>
                ),
              }]}
            />
            <Space wrap>
              <Button type="primary" htmlType="submit" loading={enqueueing}>生成标题</Button>
              <Button onClick={() => void createFullPipeline()} loading={enqueueing}>一键生成到配图</Button>
              {failedTitles.length > 0 && <Button icon={<RetweetOutlined />} loading={enqueueing} onClick={() => void retryFailedBatch('TITLE', failedTitles.map((item) => item.id))}>批量重试失败标题 ({failedTitles.length})</Button>}
              {titles.length > 0 && <Button type="link" onClick={() => goStep(1)}>下一步：写内容</Button>}
            </Space>
          </Form>
          <Table className="ai-step-table" rowKey="id" size="small" columns={unusedTitleColumns} dataSource={openTitles} pagination={{ pageSize: 8 }} scroll={{ x: 900 }} locale={{ emptyText: <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="还没有未使用的标题" /> }} />
          {usedTitles.length > 0 && (
            <div className="ai-used-block">
              <Text type="secondary">已有内容任务（不可重复生成）</Text>
              <Table className="ai-step-table" rowKey="id" size="small" columns={usedTitleColumns} dataSource={usedTitles} pagination={{ pageSize: 8 }} scroll={{ x: 820 }} />
            </div>
          )}
        </Card>
      )}
      {step === 1 && (
        <Card size="small" className="ai-step-card">
          <div className="ai-action-bar">
            <Text>勾选未使用的标题后生成内容。已选 {selectedTitleIds.length} 个</Text>
            <Space wrap>
              <Button onClick={() => goStep(0)}>返回标题</Button>
              <Button type="primary" icon={<FileTextOutlined />} disabled={!selectedTitleIds.length} loading={enqueueing} onClick={() => void createArticles()}>生成内容</Button>
              {failedArticles.length > 0 && <Button icon={<RetweetOutlined />} loading={enqueueing} onClick={() => void retryFailedBatch('ARTICLE', failedArticles.map((item) => item.id))}>批量重试失败正文 ({failedArticles.length})</Button>}
              {articles.length > 0 && <Button type="link" onClick={() => goStep(2)}>下一步：配图</Button>}
            </Space>
          </div>
          {titles.length === 0 ? (
            <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="还没有标题，请先生成标题">
              <Button type="primary" onClick={() => goStep(0)}>去生成标题</Button>
            </Empty>
          ) : (
            <>
              <Table rowKey="id" size="small" columns={unusedTitleColumns} dataSource={openTitles} rowSelection={{ selectedRowKeys: selectedTitleIds, onChange: (keys) => setSelectedTitleIds(keys.map(String)), getCheckboxProps: (item) => ({ disabled: !unusedTitles.some((title) => title.id === item.id) }) }} pagination={{ pageSize: 8 }} scroll={{ x: 900 }} locale={{ emptyText: <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="未使用的标题已全部生成内容" /> }} />
              {usedTitles.length > 0 && (
                <div className="ai-used-block">
                  <Text type="secondary">已有内容任务（不可重复生成）</Text>
                  <Table rowKey="id" size="small" columns={usedTitleColumns} dataSource={usedTitles} pagination={{ pageSize: 8 }} scroll={{ x: 820 }} />
                </div>
              )}
            </>
          )}
        </Card>
      )}
      {step === 2 && (
        <Card size="small" className="ai-step-card">
          <div className="ai-action-bar">
            <Text>勾选未配图或配图失败的内容。排队中、生成中和已配图内容不可重复提交。已选 {selectedArticleIds.length} 篇</Text>
            <Space wrap>
              <Button onClick={() => goStep(1)}>返回内容</Button>
              <Button type="primary" icon={<PictureOutlined />} disabled={!selectedArticleIds.length} loading={enqueueing} onClick={() => void createThumbnails()}>{retryableCount ? '重试配图' : '生成缩略图'}</Button>
              {failedThumbnails.length > 0 && <Button icon={<RetweetOutlined />} loading={enqueueing} onClick={() => void retryFailedBatch('THUMBNAIL', failedThumbnails.map((item) => item.id))}>批量重试失败配图 ({failedThumbnails.length})</Button>}
              {usedArticles.length > 0 && <Button type="link" onClick={() => goStep(3)}>下一步：已入库</Button>}
            </Space>
          </div>
          {articles.length === 0 ? (
            <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="还没有内容，请先勾选标题生成内容">
              <Button type="primary" onClick={() => goStep(1)}>去生成内容</Button>
            </Empty>
          ) : (
            <>
              <Table
                rowKey="id"
                size="small"
                columns={unusedContentColumns}
                dataSource={unusedArticles}
                loading={false}
                rowSelection={{
                  selectedRowKeys: selectedArticleIds,
                  onChange: (keys) => setSelectedArticleIds(keys.map(String)),
                  getCheckboxProps: (item) => ({ disabled: !selectableArticleIds.includes(item.id) }),
                }}
                pagination={{ pageSize: 6 }}
                locale={{ emptyText: <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="未使用的内容都已配图" /> }}
              />
              {usedArticles.length > 0 && (
                <div className="ai-used-block">
                  <Text type="secondary">已使用内容（已配图，不可再勾选）</Text>
                  <Table rowKey="id" size="small" columns={usedContentColumns} dataSource={usedArticles} pagination={{ pageSize: 6 }} />
                </div>
              )}
              {unusedThumbs.length > 0 && (
                <div className="ai-results">
                  <Text strong>未完成配图（{unusedThumbs.length}）</Text>
                  <List
                    grid={{ gutter: 12, column: 3 }}
                    style={{ marginTop: 12 }}
                    dataSource={unusedThumbs}
                    renderItem={(item) => (
                      <List.Item>
                        <Card size="small">
                          <Space direction="vertical" size={4} style={{ width: '100%' }}>
                            {thumbStatusTag(item)}
                            <Text ellipsis>{item.articleTitle}</Text>
                            {item.status === 'FAILED' && (
                              <Button size="small" disabled={enqueueing} onClick={() => void createThumbnails([item.articleId])}>重试</Button>
                            )}
                          </Space>
                        </Card>
                      </List.Item>
                    )}
                  />
                </div>
              )}
              {usedThumbs.length > 0 && (
                <div className="ai-used-block ai-results">
                  <Text type="secondary">已使用配图（已进入帖子库）</Text>
                  <List
                    grid={{ gutter: 12, column: 3 }}
                    style={{ marginTop: 12 }}
                    dataSource={usedThumbs}
                    renderItem={(item) => (
                      <List.Item>
                        <Card size="small" cover={item.assetUrl ? <img className="ai-thumb-large" src={item.assetUrl} alt={item.articleTitle} /> : undefined}>
                          <Space direction="vertical" size={4} style={{ width: '100%' }}>
                            <Tag>已入库</Tag>
                            <Text type="secondary" ellipsis>{item.articleTitle}</Text>
                          </Space>
                        </Card>
                      </List.Item>
                    )}
                  />
                </div>
              )}
            </>
          )}
        </Card>
      )}
      {step === 3 && (
        <Card size="small" className="ai-step-card" loading={archivedLoading && archivedPosts.length === 0}>
          <div className="ai-action-bar">
            <Text>配图完成后自动进入帖子库，用一级分类的按钮模板发布。{archivedTotal > 0 ? `共 ${archivedTotal} 篇。` : ''}</Text>
            <Space wrap>
              <Button onClick={() => goStep(2)}>返回配图</Button>
              <Button type="primary" icon={<BookOutlined />} disabled={!archivedTotal && !usedArticles.length} onClick={() => onGoToPosts?.()}>去帖子库</Button>
            </Space>
          </div>
          {archivedTotal === 0 && !archivedLoading ? (
            <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="还没有完整帖子。配图完成后会自动入库。">
              <Button type="primary" onClick={() => goStep(2)}>去配图</Button>
            </Empty>
          ) : (
            <Spin spinning={archivedLoading}>
              {composeButtons.length === 0 && <Text type="secondary">一级分类还没有启用的按钮模板，成帖将不含按钮。</Text>}
              <div className="ai-compose-grid">
                {archivedPosts.map((post) => {
                  const buttons = post.buttons.length ? post.buttons : composeButtons;
                  return (
                    <div className="ai-compose-card" key={post.id}>
                      {post.thumbnailUrl ? <img src={post.thumbnailUrl} alt={post.title} /> : null}
                      <div className="ai-compose-body">
                        <Text strong>{post.title}</Text>
                        <Paragraph ellipsis={{ rows: 4 }}>{post.content}</Paragraph>
                        {buttons.length > 0 && (
                          <>
                            {post.silent ? <Tag>静默发送</Tag> : null}
                            <TelegramButtonGrid buttons={buttons} />
                          </>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
              {archivedTotal > 0 && (
                <Pagination
                  style={{ marginTop: 16, textAlign: 'right' }}
                  current={archivedPage}
                  pageSize={archivedPageSize}
                  total={archivedTotal}
                  showSizeChanger
                  pageSizeOptions={ARCHIVED_PAGE_SIZE_OPTIONS}
                  showTotal={(total) => `共 ${total} 篇`}
                  onChange={(page, pageSize) => void loadArchivedPosts(page, pageSize)}
                />
              )}
            </Spin>
          )}
        </Card>
      )}
    </div>
  );
}
