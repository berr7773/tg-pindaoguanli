import { useEffect, useState } from 'react';
import { Alert, App, Avatar, Button, Col, Empty, Form, Input, InputNumber, List, Modal, Popconfirm, Row, Space, Switch, Tag, Typography } from 'antd';
import { DeleteOutlined, EditOutlined, NotificationOutlined, PlusOutlined, SaveOutlined, SendOutlined } from '@ant-design/icons';
import { createAdPost, deleteAdPost, describePublishResult, getAdPool, publishAdPost, saveAdPool, updateAdPost } from '../api';
import type { AdPoolSettings, AdPost, Category, ComposedPost } from '../types';
import { TelegramButtonGrid } from './TelegramButtonGrid';

const { Text, Paragraph } = Typography;

type AdFormValues = {
  name?: string;
  imageUrl: string;
  content: string;
  buttons: Array<{ label: string; url: string }>;
};

function toComposedPost(ad: AdPost, channels: ComposedPost['channels']): ComposedPost {
  return {
    id: ad.id,
    categoryId: ad.categoryId,
    title: ad.name,
    content: ad.content,
    thumbnailUrl: ad.imageUrl,
    buttons: ad.buttons,
    silent: false,
    channels,
    assignedChannel: null,
    deliveryStatus: ad.lastPublishedAt ? 'SENT' : 'UNSENT',
    publishError: null,
    publishAttemptCount: 0,
    createdAt: ad.createdAt,
    publishedAt: ad.lastPublishedAt,
    kind: 'ad',
  };
}

function poolSummary(pool: AdPoolSettings) {
  if (!pool.enabled) return '广告池自动推送已关闭，只手动发布。';
  const last = pool.lastPublishedAt ? new Date(pool.lastPublishedAt).toLocaleString() : '尚未推送';
  const next = pool.nextEligibleAt ? new Date(pool.nextEligibleAt).toLocaleString() : '现在';
  return `每 ${pool.intervalHours} 小时向本分类全部已收录且启用的频道推送同一条广告，按列表顺序循环 · 上次 ${last} · 下一次最早 ${next}`;
}

export default function AdPoolPanel({
  category,
  onPreview,
  refreshToken = 0,
}: {
  category: Category;
  onPreview: (post: ComposedPost) => void;
  refreshToken?: number;
}) {
  const { message } = App.useApp();
  const [loading, setLoading] = useState(false);
  const [savingPool, setSavingPool] = useState(false);
  const [savingPost, setSavingPost] = useState(false);
  const [publishingId, setPublishingId] = useState<string>();
  const [posts, setPosts] = useState<AdPost[]>([]);
  const [pool, setPool] = useState<AdPoolSettings>({ enabled: false, intervalHours: 168, lastPublishedAt: null, nextEligibleAt: null });
  const [intervalHoursDraft, setIntervalHoursDraft] = useState<number | null>(168);
  const [channels, setChannels] = useState<ComposedPost['channels']>([]);
  const [editorOpen, setEditorOpen] = useState(false);
  const [editing, setEditing] = useState<AdPost>();
  const [form] = Form.useForm<AdFormValues>();

  async function load() {
    setLoading(true);
    try {
      const result = await getAdPool(category.id);
      setPosts(result.data);
      setPool(result.pool);
      setIntervalHoursDraft(result.pool.intervalHours);
      setChannels(result.channels);
    } catch (error) {
      message.error(error instanceof Error ? error.message : '广告池加载失败');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void load();
  }, [category.id, category.channels, refreshToken]);

  async function changePool(input: { enabled?: boolean; intervalHours?: number }) {
    setSavingPool(true);
    try {
      const next = await saveAdPool(category.id, input);
      setPool(next);
      if (input.intervalHours !== undefined) {
        setIntervalHoursDraft(next.intervalHours);
        message.success(`推送频次已保存：每 ${next.intervalHours} 小时一次`);
      } else {
        message.success(next.enabled ? `已开启，每 ${next.intervalHours} 小时推送一次` : '已关闭自动推送');
      }
    } catch (error) {
      message.error(error instanceof Error ? error.message : '广告池设置保存失败');
    } finally {
      setSavingPool(false);
    }
  }

  function openEditor(post?: AdPost) {
    setEditing(post);
    form.resetFields();
    form.setFieldsValue(post ? {
      name: post.name,
      imageUrl: post.imageUrl,
      content: post.content,
      buttons: post.buttons.length ? post.buttons : [{ label: '', url: '' }],
    } : {
      name: '',
      imageUrl: '',
      content: '',
      buttons: [{ label: '了解详情', url: 'https://example.com' }],
    });
    setEditorOpen(true);
  }

  async function submitPost(values: AdFormValues) {
    setSavingPost(true);
    try {
      const buttons = (values.buttons ?? []).filter((item) => item.label?.trim() && item.url?.trim());
      const payload = { name: values.name, imageUrl: values.imageUrl, content: values.content, buttons };
      if (editing) await updateAdPost(category.id, editing.id, payload);
      else await createAdPost(category.id, payload);
      message.success(editing ? '广告帖已更新' : '已加入广告池');
      setEditorOpen(false);
      await load();
    } catch (error) {
      message.error(error instanceof Error ? error.message : '广告帖保存失败');
    } finally {
      setSavingPost(false);
    }
  }

  async function toggleStatus(post: AdPost) {
    try {
      const next = await updateAdPost(category.id, post.id, { status: post.status === 'ACTIVE' ? 'INACTIVE' : 'ACTIVE' });
      setPosts((current) => current.map((item) => (item.id === next.id ? next : item)));
    } catch (error) {
      message.error(error instanceof Error ? error.message : '状态更新失败');
    }
  }

  async function publish(post: AdPost) {
    if (!channels.length) {
      message.warning('还没有已收录且启用的频道，无法推送广告');
      return;
    }
    setPublishingId(post.id);
    try {
      const result = await publishAdPost(category.id, post.id);
      const described = describePublishResult(result);
      if (described.type === 'success') message.success(described.text);
      else message.warning(described.text);
      await load();
    } catch (error) {
      message.error(error instanceof Error ? error.message : '广告发布失败');
    } finally {
      setPublishingId(undefined);
    }
  }

  async function remove(post: AdPost) {
    try {
      await deleteAdPost(category.id, post.id);
      message.success('广告帖已删除');
      await load();
    } catch (error) {
      message.error(error instanceof Error ? error.message : '删除失败');
    }
  }

  const imageUrl = Form.useWatch('imageUrl', form);
  const content = Form.useWatch('content', form);
  const buttons = Form.useWatch('buttons', form) ?? [];
  const intervalHoursValid = intervalHoursDraft !== null && Number.isInteger(intervalHoursDraft) && intervalHoursDraft >= 1 && intervalHoursDraft <= 2160;
  const intervalHoursChanged = intervalHoursValid && intervalHoursDraft !== pool.intervalHours;

  return (
    <div className="ad-pool">
      <div className="ad-pool-settings">
        <div className="ad-pool-settings-copy">
          <Space align="center" size={8}>
            <NotificationOutlined />
            <Text strong>广告池推送</Text>
          </Space>
          <Paragraph type="secondary" style={{ margin: '6px 0 0' }}>{poolSummary(pool)}</Paragraph>
        </div>
        <Space size={16} wrap>
          <Space size={8}>
            <Text>开启</Text>
            <Switch checked={pool.enabled} loading={savingPool} onChange={(enabled) => void changePool({ enabled })} />
          </Space>
          <Space size={8}>
            <Text>每隔</Text>
            <InputNumber min={1} max={2160} precision={0} value={intervalHoursDraft} disabled={savingPool} onChange={setIntervalHoursDraft} />
            <Text>小时推送一次</Text>
            <Button icon={<SaveOutlined />} loading={savingPool} disabled={!intervalHoursChanged} onClick={() => { if (intervalHoursValid) void changePool({ intervalHours: intervalHoursDraft }); }}>保存频次</Button>
          </Space>
          <Button type="primary" icon={<PlusOutlined />} onClick={() => openEditor()}>新增广告帖</Button>
        </Space>
      </div>
      {pool.enabled && !loading && channels.length === 0 && (
        <Alert type="warning" showIcon className="workspace-alert" message="已开启自动推送，但还没有已收录且启用的频道。" />
      )}
      <List
        loading={loading}
        dataSource={posts}
        locale={{ emptyText: <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="广告池还是空的。填写图片地址、文案和按钮后即可保存。"><Button type="primary" icon={<PlusOutlined />} onClick={() => openEditor()}>新增广告帖</Button></Empty> }}
        renderItem={(post) => (
          <List.Item actions={[<Space key="actions" size={0} wrap={false}>
            <Button type="link" onClick={() => void toggleStatus(post)}>{post.status === 'ACTIVE' ? '停用' : '启用'}</Button>
            {channels.length === 0
              ? <Button type="link" icon={<SendOutlined />} onClick={() => void publish(post)}>立即推送</Button>
              : <Popconfirm title="推送到本分类已收录频道？" description={`将发到 ${channels.length} 个已收录且启用的频道。`} okText="推送" cancelText="取消" onConfirm={() => void publish(post)}>
                <Button type="link" icon={<SendOutlined />} loading={publishingId === post.id}>立即推送</Button>
              </Popconfirm>}
            <Button type="link" icon={<EditOutlined />} onClick={() => openEditor(post)}>编辑</Button>
            <Button type="link" onClick={() => onPreview(toComposedPost(post, channels))}>预览</Button>
            <Popconfirm title="永久删除这条广告？" okText="删除" cancelText="取消" okButtonProps={{ danger: true }} onConfirm={() => void remove(post)}>
              <Button type="link" danger icon={<DeleteOutlined />}>删除</Button>
            </Popconfirm>
          </Space>]}>
            <List.Item.Meta
              avatar={post.imageUrl ? <Avatar shape="square" size={64} src={post.imageUrl} /> : <Avatar shape="square" size={64} icon={<NotificationOutlined />} />}
              title={<Space size={8}><Text strong>{post.name}</Text>{post.status === 'ACTIVE' ? <Tag color="success">启用</Tag> : <Tag>停用</Tag>}<Tag color="gold">广告</Tag></Space>}
              description={<Space size={8} wrap>
                <Text type="secondary">{post.lastPublishedAt ? `上次推送 ${new Date(post.lastPublishedAt).toLocaleString()}` : '尚未推送'}</Text>
                <Text type="secondary">{post.buttons.length} 个按钮</Text>
              </Space>}
            />
          </List.Item>
        )}
      />
      <Modal
        title={editing ? '编辑广告帖' : '新增广告帖'}
        open={editorOpen}
        onCancel={() => setEditorOpen(false)}
        onOk={() => form.submit()}
        confirmLoading={savingPost}
        okText="保存到广告池"
        width={640}
        destroyOnClose
      >
        <Form form={form} layout="vertical" onFinish={(values) => void submitPost(values)}>
          <Form.Item name="name" label="内部名称" extra="只用于后台列表，不发到频道。留空则取文案第一行。">
            <Input placeholder="例如：九月活动" maxLength={80} />
          </Form.Item>
          <Form.Item name="imageUrl" label="图片地址" rules={[{ required: true, type: 'url', message: '请输入可访问的图片 URL' }]} extra="Telegram 需要能公开访问的 http(s) 图片。">
            <Input placeholder="https://example.com/ad.jpg" />
          </Form.Item>
          {imageUrl && /^https?:\/\//i.test(imageUrl) ? <img className="ad-pool-preview-image" src={imageUrl} alt="预览" /> : null}
          <Form.Item name="content" label="文案内容" rules={[{ required: true, message: '请输入文案' }]} extra="随图片作为说明发送，建议 1024 字以内。">
            <Input.TextArea rows={6} maxLength={4096} showCount placeholder="广告正文" />
          </Form.Item>
          <div className="form-divider">按钮</div>
          <Row gutter={8} style={{ marginBottom: 8 }}>
            <Col span={8}><Text type="secondary">按钮文字</Text></Col>
            <Col span={14}><Text type="secondary">跳转链接</Text></Col>
            <Col span={2} />
          </Row>
          <Form.List name="buttons">
            {(fields, { add, remove }) => (
              <>
                {fields.map((field) => (
                  <Row gutter={8} key={field.key} align="middle">
                    <Col span={8}><Form.Item name={[field.name, 'label']} rules={[{ required: true, message: '请输入文字' }]}><Input placeholder="了解详情" /></Form.Item></Col>
                    <Col span={14}><Form.Item name={[field.name, 'url']} rules={[{ required: true, type: 'url', message: '请输入有效链接' }]}><Input placeholder="https://example.com" /></Form.Item></Col>
                    <Col span={2}><Button type="text" danger icon={<DeleteOutlined />} onClick={() => remove(field.name)} /></Col>
                  </Row>
                ))}
                {fields.length < 12 && <Button type="dashed" icon={<PlusOutlined />} onClick={() => add({ label: '', url: '' })} block>新增一行按钮</Button>}
              </>
            )}
          </Form.List>
          {(content || buttons.some((item) => item?.label?.trim())) && (
            <div className="ad-pool-preview">
              <Text type="secondary">发送预览</Text>
              {content ? <Paragraph style={{ whiteSpace: 'pre-wrap', margin: '8px 0' }}>{content}</Paragraph> : null}
              <TelegramButtonGrid buttons={buttons} interactive={false} />
            </div>
          )}
        </Form>
      </Modal>
    </div>
  );
}
