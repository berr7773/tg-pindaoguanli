import { useEffect, useState } from 'react';
import { Button, Card, Col, Form, Input, InputNumber, Modal, Popconfirm, Row, Select, Space, Statistic, Switch, Table, Tag, Typography } from 'antd';
import { EditOutlined, PlusOutlined, DeleteOutlined } from '@ant-design/icons';
import type { AiApiKey, AiImageProtocol, AiKeyKind, AiSettings, AiTextProtocol, MediaLibraryInput, MediaLibrarySettings, UiTheme } from '../types';
import { uiThemePresets } from '../uiTheme';

const { Text, Title } = Typography;
const hexPattern = /^#[0-9a-fA-F]{6}$/;

type AppearanceValues = UiTheme;
type AiValues = { thumbnailWidth: number; thumbnailHeight: number };
type AiKeyValues = {
  protocol: AiTextProtocol | AiImageProtocol;
  model: string;
  apiUrl: string;
  apiKey?: string;
  maxConcurrency: number;
  status: 'ACTIVE' | 'INACTIVE';
};

type AiKeyWrite = {
  kind: AiKeyKind;
  protocol: AiApiKey['protocol'];
  model: string;
  apiUrl: string;
  apiKey: string;
  maxConcurrency: number;
  status: 'ACTIVE' | 'INACTIVE';
};

type AiKeyPatch = {
  protocol?: AiApiKey['protocol'];
  model?: string;
  apiUrl?: string;
  apiKey?: string;
  maxConcurrency?: number;
  status?: 'ACTIVE' | 'INACTIVE';
};

const textProtocolOptions: Array<{ value: AiTextProtocol; label: string }> = [
  { value: 'OPENAI_CHAT', label: 'OpenAI Chat 兼容' },
  { value: 'ANTHROPIC_MESSAGES', label: 'Anthropic Messages' },
  { value: 'GOOGLE_GEMINI', label: 'Google Gemini' },
];
const imageProtocolOptions: Array<{ value: AiImageProtocol; label: string }> = [
  { value: 'OPENAI_IMAGES', label: '通用同步图片（OpenAI / TokenHub）' },
  { value: 'GOOGLE_GEMINI', label: 'Google Gemini' },
  { value: 'ALIYUN_DASHSCOPE', label: '阿里云 DashScope 异步' },
];
const textProtocolLabel = Object.fromEntries(textProtocolOptions.map((item) => [item.value, item.label])) as Record<AiTextProtocol, string>;
const imageProtocolLabel = Object.fromEntries(imageProtocolOptions.map((item) => [item.value, item.label])) as Record<AiImageProtocol, string>;

function textEndpointHint(protocol: AiTextProtocol) {
  if (protocol === 'ANTHROPIC_MESSAGES') return '填写完整 Messages 地址，例如 https://api.anthropic.com/v1/messages。';
  if (protocol === 'GOOGLE_GEMINI') return '填写包含模型路径的完整 generateContent 地址；地址中的模型应与上方模型名称一致。';
  return '填写完整 Chat Completions 地址，例如 https://api.openai.com/v1/chat/completions。';
}

function imageEndpointHint(protocol: AiImageProtocol) {
  if (protocol === 'ALIYUN_DASHSCOPE') return '填写完整 DashScope 图片提交地址；异步查询地址会从其中的 /api/v1/ 路径生成。';
  if (protocol === 'GOOGLE_GEMINI') return '填写支持图片输出的完整 generateContent 地址；地址中的模型应与上方模型名称一致。';
  return '适用于返回 data[].url 或 data[].b64_json 的同步接口，包括 OpenAI Images 与腾讯 TokenHub Seedream；请填写厂商提供的完整地址。';
}

type Props = {
  canEditAppearance: boolean;
  canEditAi: boolean;
  canEditMedia: boolean;
  theme: UiTheme;
  aiSettings?: AiSettings;
  mediaSettings?: MediaLibrarySettings;
  aiLoading?: boolean;
  mediaLoading?: boolean;
  appearanceSaving?: boolean;
  mediaSaving?: boolean;
  mediaTesting?: boolean;
  onThemeChange: (theme: UiTheme) => void;
  onSaveAppearance: (theme: UiTheme) => void;
  onSaveAi: (values: AiValues) => void;
  onSaveMedia: (values: MediaLibraryInput) => Promise<void>;
  onTestMedia: (values: MediaLibraryInput) => Promise<void>;
  onCreateAiKey: (values: AiKeyWrite) => Promise<void>;
  onUpdateAiKey: (keyId: string, values: AiKeyPatch) => Promise<void>;
  onDeleteAiKey: (keyId: string) => Promise<void>;
};

function HexColorField({ value, onChange, disabled }: { value?: string; onChange?: (hex: string) => void; disabled?: boolean }) {
  const hex = hexPattern.test(value ?? '') ? String(value).toLowerCase() : '#000000';
  const [text, setText] = useState(hex);
  useEffect(() => { setText(hex); }, [hex]);
  return (
    <div className="hex-color-field">
      <input
        type="color"
        className="hex-color-swatch"
        value={hex}
        disabled={disabled}
        aria-label="选择颜色"
        onChange={(event) => onChange?.(event.target.value.toLowerCase())}
      />
      <Input
        value={text}
        disabled={disabled}
        maxLength={7}
        spellCheck={false}
        className="hex-color-text"
        onChange={(event) => {
          const next = event.target.value.trim();
          setText(next);
          if (hexPattern.test(next)) onChange?.(next.toLowerCase());
        }}
        onBlur={() => setText(hex)}
      />
    </div>
  );
}

function readTheme(values: Partial<AppearanceValues>, fallback: UiTheme): UiTheme | null {
  const sidebarBg = values.sidebarBg ?? fallback.sidebarBg;
  const sidebarText = values.sidebarText ?? fallback.sidebarText;
  const sidebarAccent = values.sidebarAccent ?? fallback.sidebarAccent;
  if (![sidebarBg, sidebarText, sidebarAccent].every((item) => hexPattern.test(item))) return null;
  return { sidebarBg: sidebarBg.toLowerCase(), sidebarText: sidebarText.toLowerCase(), sidebarAccent: sidebarAccent.toLowerCase() };
}

export default function SystemSettingsPanel({
  canEditAppearance,
  canEditAi,
  canEditMedia,
  theme,
  aiSettings,
  mediaSettings,
  aiLoading,
  mediaLoading,
  appearanceSaving,
  mediaSaving,
  mediaTesting,
  onThemeChange,
  onSaveAppearance,
  onSaveAi,
  onSaveMedia,
  onTestMedia,
  onCreateAiKey,
  onUpdateAiKey,
  onDeleteAiKey,
}: Props) {
  const [appearanceForm] = Form.useForm<AppearanceValues>();
  const [aiForm] = Form.useForm<AiValues>();
  const [mediaForm] = Form.useForm<MediaLibraryInput>();
  const [keyForm] = Form.useForm<AiKeyValues>();
  const [editingKey, setEditingKey] = useState<AiApiKey | null>(null);
  const [editorKind, setEditorKind] = useState<AiKeyKind>('TEXT');
  const [keyModalOpen, setKeyModalOpen] = useState(false);
  const [keySaving, setKeySaving] = useState(false);
  const protocol = Form.useWatch('protocol', keyForm) ?? (editorKind === 'IMAGE' ? 'OPENAI_IMAGES' : 'OPENAI_CHAT');

  useEffect(() => {
    if (!aiSettings) return;
    aiForm.setFieldsValue({
      thumbnailWidth: aiSettings.thumbnailWidth,
      thumbnailHeight: aiSettings.thumbnailHeight,
    });
  }, [aiForm, aiSettings]);

  useEffect(() => {
    mediaForm.setFieldsValue({
      enabled: mediaSettings?.enabled ?? false,
      endpoint: mediaSettings?.endpoint ?? '',
      region: mediaSettings?.region || 'auto',
      bucket: mediaSettings?.bucket ?? '',
      accessKeyId: '',
      secretAccessKey: '',
      publicBaseUrl: mediaSettings?.publicBaseUrl ?? '',
      forcePathStyle: mediaSettings?.forcePathStyle ?? false,
    });
  }, [mediaForm, mediaSettings]);

  function openKeyEditor(kind: AiKeyKind, key?: AiApiKey) {
    setEditorKind(kind);
    setEditingKey(key ?? null);
    keyForm.resetFields();
    keyForm.setFieldsValue({
      protocol: key?.protocol ?? (kind === 'IMAGE' ? 'OPENAI_IMAGES' : 'OPENAI_CHAT'),
      model: key?.model ?? '',
      apiUrl: key?.apiUrl ?? '',
      apiKey: undefined,
      maxConcurrency: key?.maxConcurrency ?? 1,
      status: key?.status ?? 'ACTIVE',
    });
    setKeyModalOpen(true);
  }

  async function submitKey() {
    const values = await keyForm.validateFields();
    if (!editingKey && !values.apiKey) return;
    setKeySaving(true);
    try {
      if (editingKey) {
        await onUpdateAiKey(editingKey.id, {
          protocol: values.protocol,
          model: values.model,
          apiUrl: values.apiUrl,
          apiKey: values.apiKey || undefined,
          maxConcurrency: values.maxConcurrency,
          status: values.status,
        });
      } else {
        await onCreateAiKey({
          kind: editorKind,
          protocol: values.protocol,
          model: values.model,
          apiUrl: values.apiUrl,
          apiKey: values.apiKey!,
          maxConcurrency: values.maxConcurrency,
          status: values.status,
        });
      }
      setKeyModalOpen(false);
    } finally {
      setKeySaving(false);
    }
  }

  async function submitMedia(values: MediaLibraryInput) {
    await onSaveMedia({
      ...values,
      accessKeyId: values.accessKeyId?.trim() || undefined,
      secretAccessKey: values.secretAccessKey?.trim() || undefined,
      publicBaseUrl: values.publicBaseUrl?.trim() || '',
      region: values.region?.trim() || 'auto',
    });
  }

  async function testMedia() {
    const values = await mediaForm.validateFields();
    await onTestMedia({
      ...values,
      accessKeyId: values.accessKeyId?.trim() || undefined,
      secretAccessKey: values.secretAccessKey?.trim() || undefined,
      publicBaseUrl: values.publicBaseUrl?.trim() || '',
      region: values.region?.trim() || 'auto',
    });
  }

  const textKeys = (aiSettings?.keys ?? []).filter((key) => key.kind !== 'IMAGE');
  const imageKeys = (aiSettings?.keys ?? []).filter((key) => key.kind === 'IMAGE');
  function protocolName(kind: AiKeyKind, value: string) {
    if (kind === 'IMAGE') return imageProtocolLabel[value as AiImageProtocol] ?? value;
    return textProtocolLabel[value as AiTextProtocol] ?? value;
  }
  const keyColumns = (kind: AiKeyKind) => {
    return [
      { title: '协议', key: 'protocol', width: 180, render: (_: unknown, key: AiApiKey) => <Tag>{protocolName(kind, key.protocol)}</Tag> },
      { title: '模型', dataIndex: 'model', key: 'model', width: 180, ellipsis: true },
      { title: '完整接口地址', dataIndex: 'apiUrl', key: 'apiUrl', ellipsis: true },
      { title: 'API Key', dataIndex: 'keyHint', key: 'keyHint', width: 140 },
      { title: '并发上限', dataIndex: 'maxConcurrency', key: 'maxConcurrency', width: 100 },
      { title: '运行中', dataIndex: 'runningCount', key: 'runningCount', width: 90 },
      { title: '剩余额度', dataIndex: 'availableConcurrency', key: 'availableConcurrency', width: 100 },
      { title: '状态', dataIndex: 'status', key: 'status', width: 90, render: (status: AiApiKey['status']) => <Tag color={status === 'ACTIVE' ? 'success' : 'default'}>{status === 'ACTIVE' ? '启用' : '停用'}</Tag> },
      { title: '接收任务', key: 'toggle', width: 100, render: (_: unknown, key: AiApiKey) => <Switch size="small" checked={key.status === 'ACTIVE'} disabled={!canEditAi} onChange={(checked) => void onUpdateAiKey(key.id, { status: checked ? 'ACTIVE' : 'INACTIVE' }).catch(() => undefined)} /> },
      { title: '操作', key: 'actions', width: 110, render: (_: unknown, key: AiApiKey) => <Space size={0}><Button type="text" icon={<EditOutlined />} disabled={!canEditAi} onClick={() => openKeyEditor(kind, key)} /><Popconfirm title={kind === 'IMAGE' ? '删除这个图片接口？' : '删除这个文本接口？'} description={key.runningCount > 0 ? '该接口仍有运行任务，暂时不能删除。' : '删除后不可恢复，历史任务仍保留脱敏记录。'} okText="删除" cancelText="取消" okButtonProps={{ danger: true }} disabled={key.runningCount > 0} onConfirm={() => onDeleteAiKey(key.id).catch(() => undefined)}><Button type="text" danger icon={<DeleteOutlined />} disabled={!canEditAi || key.runningCount > 0} /></Popconfirm></Space> },
    ];
  };

  return (
    <div className="system-settings">
      <Card className="workspace-card" bordered={false}>
        <div className="table-heading">
          <div>
            <Title level={5}>外观 · 左侧栏</Title>
            <Text type="secondary">调整侧栏背景、文字和强调色。保存后对所有账号生效。</Text>
          </div>
        </div>
        <Form
          form={appearanceForm}
          layout="vertical"
          className="system-settings-form"
          initialValues={theme}
          disabled={!canEditAppearance}
          onValuesChange={(_, values) => {
            const next = readTheme(values, theme);
            if (next) onThemeChange(next);
          }}
          onFinish={(values) => {
            const next = readTheme(values, theme);
            if (next) onSaveAppearance(next);
          }}
        >
          <div className="theme-presets">
            {uiThemePresets.map((preset) => (
              <button
                type="button"
                key={preset.name}
                className="theme-preset"
                disabled={!canEditAppearance}
                onClick={() => {
                  appearanceForm.setFieldsValue(preset.theme);
                  onThemeChange(preset.theme);
                }}
              >
                <span className="theme-preset-swatch" style={{ background: preset.theme.sidebarBg, borderColor: preset.theme.sidebarAccent }}>
                  <i style={{ background: preset.theme.sidebarAccent }} />
                </span>
                {preset.name}
              </button>
            ))}
          </div>
          <Row gutter={16}>
            <Col xs={24} md={8}>
              <Form.Item name="sidebarBg" label="侧栏背景">
                <HexColorField />
              </Form.Item>
            </Col>
            <Col xs={24} md={8}>
              <Form.Item name="sidebarText" label="文字颜色">
                <HexColorField />
              </Form.Item>
            </Col>
            <Col xs={24} md={8}>
              <Form.Item name="sidebarAccent" label="强调色">
                <HexColorField />
              </Form.Item>
            </Col>
          </Row>
          {canEditAppearance && <Button type="primary" htmlType="submit" loading={appearanceSaving}>保存外观</Button>}
          {!canEditAppearance && <Text type="secondary">只有总控账号可以修改系统外观。</Text>}
        </Form>
      </Card>
      <Card className="workspace-card" bordered={false} loading={mediaLoading}>
        <div className="table-heading">
          <div>
            <Title level={5}>图库 · Cloudflare R2</Title>
            <Text type="secondary">所有用户共用这一套连接。启用后，各用户新生成的配图都写入同一个 R2 存储桶。</Text>
          </div>
          <Tag color={mediaSettings?.enabled ? 'success' : 'default'}>{mediaSettings?.enabled ? '已启用' : mediaSettings?.configured ? '已保存未启用' : '未配置'}</Tag>
        </div>
        <Form form={mediaForm} layout="vertical" className="system-settings-form" disabled={!canEditMedia} onFinish={(values) => void submitMedia(values)}>
          <Form.Item name="enabled" label="启用图库" valuePropName="checked" extra="关闭后，所有用户改回使用服务器环境里的存储。">
            <Switch checkedChildren="启用" unCheckedChildren="关闭" />
          </Form.Item>
          <Form.Item
            name="endpoint"
            label="R2 接口地址"
            extra="填写 32 位 Cloudflare 账号 ID，或完整地址，例如 https://<account-id>.r2.cloudflarestorage.com。"
            rules={[{
              required: true,
              validator: (_, value) => {
                const text = String(value ?? '').trim();
                if (/^[a-f0-9]{32}$/i.test(text) || /^https:\/\/[^/\s]+\/?$/i.test(text)) return Promise.resolve();
                return Promise.reject(new Error('填写 32 位账号 ID，或 https 开头的 R2 接口地址'));
              },
            }]}
          >
            <Input placeholder="https://<account-id>.r2.cloudflarestorage.com" autoComplete="off" spellCheck={false} />
          </Form.Item>
          <Row gutter={16}>
            <Col xs={24} md={8}>
              <Form.Item name="region" label="区域" rules={[{ required: true, message: '请输入区域' }]}>
                <Input placeholder="auto" autoComplete="off" />
              </Form.Item>
            </Col>
            <Col xs={24} md={16}>
              <Form.Item name="bucket" label="存储桶" rules={[{ required: true, message: '请输入存储桶' }, { pattern: /^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/, message: '使用 3 到 63 位小写字母、数字或连字符' }]}>
                <Input placeholder="tg-media" autoComplete="off" spellCheck={false} />
              </Form.Item>
            </Col>
          </Row>
          <Form.Item name="accessKeyId" label="Access Key ID" extra={mediaSettings?.accessKeyHint ? `当前：${mediaSettings.accessKeyHint}；留空表示不更换` : undefined} rules={mediaSettings?.configured ? [] : [{ required: true, message: '请输入 Access Key ID' }]}>
            <Input autoComplete="off" spellCheck={false} placeholder={mediaSettings?.configured ? '留空保持现有 Access Key' : '请输入 Access Key ID'} />
          </Form.Item>
          <Form.Item name="secretAccessKey" label="Secret Access Key" extra={mediaSettings?.secretHint ? `当前：${mediaSettings.secretHint}；留空表示不更换` : undefined} rules={mediaSettings?.configured ? [] : [{ required: true, message: '请输入 Secret Access Key' }]}>
            <Input.Password autoComplete="new-password" placeholder={mediaSettings?.configured ? '留空保持现有 Secret' : '请输入 Secret Access Key'} />
          </Form.Item>
          <Form.Item name="publicBaseUrl" label="公开访问地址" extra="选填。自定义域名或 r2.dev 地址，供需要外链时使用。配图仍由系统从存储桶读取。" rules={[{ pattern: /^$|^https:\/\/[^/\s]+/i, message: '公开地址必须使用 https' }]}>
            <Input placeholder="https://media.example.com" autoComplete="off" spellCheck={false} />
          </Form.Item>
          <Form.Item name="forcePathStyle" label="路径风格地址" valuePropName="checked" extra="Cloudflare R2 通常保持关闭。">
            <Switch />
          </Form.Item>
          {canEditMedia && (
            <Space>
              <Button type="primary" htmlType="submit" loading={mediaSaving}>保存图库</Button>
              <Button htmlType="button" loading={mediaTesting} onClick={() => void testMedia().catch(() => undefined)}>测试连接</Button>
            </Space>
          )}
          {!canEditMedia && <Text type="secondary">只有总控账号可以修改图库。当前配置对所有用户生效。</Text>}
        </Form>
      </Card>
      <Card className="workspace-card" bordered={false} loading={aiLoading}>
        <div className="table-heading">
          <div>
            <Title level={5}>图片生成参数</Title>
            <Text type="secondary">模型与接口协议在每条 AI 接口配置中单独设置，这里只控制生成图片的目标比例。</Text>
          </div>
          <Space>
            <Tag color={aiSettings?.hasTextKey ? 'success' : 'warning'}>{aiSettings?.hasTextKey ? '文本接口已启用' : '未配置文本接口'}</Tag>
            <Tag color={aiSettings?.hasImageKey ? 'success' : 'warning'}>{aiSettings?.hasImageKey ? '图片接口已启用' : '未配置图片接口'}</Tag>
          </Space>
        </div>
        <Form form={aiForm} layout="vertical" className="system-settings-form" disabled={!canEditAi} onFinish={onSaveAi}>
            <Row gutter={16}>
              <Col xs={24} md={12}>
                <Form.Item name="thumbnailWidth" label="缩略图宽度（px）" rules={[{ required: true, message: '请输入宽度' }]}>
                  <InputNumber min={256} max={4096} step={1} style={{ width: '100%' }} />
                </Form.Item>
              </Col>
              <Col xs={24} md={12}>
                <Form.Item name="thumbnailHeight" label="缩略图高度（px）" rules={[{ required: true, message: '请输入高度' }]}>
                  <InputNumber min={256} max={4096} step={1} style={{ width: '100%' }} />
                </Form.Item>
              </Col>
            </Row>
            <Text type="secondary">新任务会根据宽高比例向图片接口请求横图、竖图或方图。已有图片不会被重新处理。</Text>
            <div style={{ marginTop: 20 }}>
              <Space>
                <Button type="primary" htmlType="submit" loading={aiLoading}>保存图片参数</Button>
              </Space>
            </div>
        </Form>
      </Card>
      <Card className="workspace-card" bordered={false} loading={aiLoading}>
        <div className="table-heading">
          <div>
            <Title level={5}>AI 接口管理</Title>
            <Text type="secondary">文本和图片分开保存。两边各自填写协议、地址、模型和密钥，并发互不影响，可以同时生成内容。</Text>
          </div>
        </div>
        <Row gutter={[16, 16]} className="ai-key-summary">
          <Col xs={12} md={6}><Statistic title="运行中" value={aiSettings?.summary.runningCount ?? 0} /></Col>
          <Col xs={12} md={6}><Statistic title="排队中" value={aiSettings?.summary.queuedCount ?? 0} /></Col>
        </Row>
        <div className="ai-key-section">
          <div className="table-heading">
            <div>
              <Title level={5}>文本接口</Title>
              <Text type="secondary">用于标题和正文。只填写文本模型的完整接口。</Text>
            </div>
            {canEditAi && <Button type="primary" icon={<PlusOutlined />} onClick={() => openKeyEditor('TEXT')}>新增文本接口</Button>}
          </div>
          <Table<AiApiKey>
            rowKey="id"
            size="small"
            pagination={false}
            dataSource={textKeys}
            locale={{ emptyText: '还没有文本接口' }}
            columns={keyColumns('TEXT')}
            scroll={{ x: 1180 }}
          />
        </div>
        <div className="ai-key-section">
          <div className="table-heading">
            <div>
              <Title level={5}>图片接口</Title>
              <Text type="secondary">用于配图。只填写图片模型的完整接口，可以和文本接口同时工作。</Text>
            </div>
            {canEditAi && <Button type="primary" icon={<PlusOutlined />} onClick={() => openKeyEditor('IMAGE')}>新增图片接口</Button>}
          </div>
          <Table<AiApiKey>
            rowKey="id"
            size="small"
            pagination={false}
            dataSource={imageKeys}
            locale={{ emptyText: '还没有图片接口' }}
            columns={keyColumns('IMAGE')}
            scroll={{ x: 1180 }}
          />
        </div>
      </Card>
      <Modal title={editingKey ? (editorKind === 'IMAGE' ? '编辑图片接口' : '编辑文本接口') : (editorKind === 'IMAGE' ? '新增图片接口' : '新增文本接口')} width={560} open={keyModalOpen} okText="保存" cancelText="取消" confirmLoading={keySaving} onOk={() => void submitKey()} onCancel={() => setKeyModalOpen(false)} destroyOnHidden forceRender>
        <Form form={keyForm} layout="vertical" initialValues={{ protocol: 'OPENAI_CHAT', maxConcurrency: 1, status: 'ACTIVE' }}>
          <Form.Item name="protocol" label="接口协议" rules={[{ required: true, message: '请选择接口协议' }]}>
            <Select options={(editorKind === 'IMAGE' ? imageProtocolOptions : textProtocolOptions) as Array<{ value: AiKeyValues['protocol']; label: string }>} />
          </Form.Item>
          <Form.Item name="model" label="模型" rules={[{ required: true, message: '请输入模型' }]}>
            <Input placeholder={editorKind === 'IMAGE'
              ? (protocol === 'ALIYUN_DASHSCOPE' ? 'qwen-image-3.0-pro' : protocol === 'GOOGLE_GEMINI' ? 'gemini-2.5-flash-image' : 'gpt-image-1')
              : (protocol === 'ANTHROPIC_MESSAGES' ? 'claude-sonnet-4-5' : protocol === 'GOOGLE_GEMINI' ? 'gemini-2.5-flash' : 'gpt-4.1-mini')} />
          </Form.Item>
          <Form.Item name="apiUrl" label="完整接口地址" extra={editorKind === 'IMAGE' ? imageEndpointHint(protocol as AiImageProtocol) : textEndpointHint(protocol as AiTextProtocol)} rules={[{ required: true, type: 'url', message: '请输入有效的 HTTPS 地址' }, { pattern: /^https:\/\//, message: '接口地址必须使用 HTTPS' }]}>
            <Input placeholder={editorKind === 'IMAGE'
              ? (protocol === 'ALIYUN_DASHSCOPE' ? 'https://dashscope.aliyuncs.com/api/v1/services/aigc/image-generation/generation' : protocol === 'GOOGLE_GEMINI' ? 'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash-image:generateContent' : 'https://api.openai.com/v1/images/generations')
              : (protocol === 'ANTHROPIC_MESSAGES' ? 'https://api.anthropic.com/v1/messages' : protocol === 'GOOGLE_GEMINI' ? 'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent' : 'https://api.openai.com/v1/chat/completions')} />
          </Form.Item>
          <Form.Item name="apiKey" label="API Key" extra={editingKey ? `当前：${editingKey.keyHint}；留空表示不更换` : undefined} rules={editingKey ? [] : [{ required: true, message: '请输入 API Key' }]}>
            <Input.Password autoComplete="new-password" placeholder={editingKey ? '留空保持现有密钥' : '请输入 API Key'} />
          </Form.Item>
          <Form.Item name="maxConcurrency" label="最大并发数" rules={[{ required: true, message: '请输入并发数' }]}>
            <InputNumber min={1} max={100} precision={0} style={{ width: '100%' }} />
          </Form.Item>
          <Form.Item name="status" label="启用状态" valuePropName="checked" getValueFromEvent={(checked: boolean) => checked ? 'ACTIVE' : 'INACTIVE'} getValueProps={(value: AiKeyValues['status']) => ({ checked: value === 'ACTIVE' })}>
            <Switch checkedChildren="启用" unCheckedChildren="停用" />
          </Form.Item>
        </Form>
      </Modal>
    </div>
  );
}
