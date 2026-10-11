import { useEffect, useState } from 'react';
import { Button, Card, Col, Form, Input, InputNumber, Modal, Popconfirm, Row, Select, Space, Statistic, Switch, Table, Tag, Typography } from 'antd';
import { EditOutlined, PlusOutlined, DeleteOutlined } from '@ant-design/icons';
import type { AiApiKey, AiImageProtocol, AiSettings, AiTextProtocol, UiTheme } from '../types';
import { uiThemePresets } from '../uiTheme';

const { Text, Title } = Typography;
const hexPattern = /^#[0-9a-fA-F]{6}$/;

type AppearanceValues = UiTheme;
type AiValues = { thumbnailWidth: number; thumbnailHeight: number };
type AiKeyValues = {
  textProtocol: AiTextProtocol;
  textModel: string;
  textApiUrl: string;
  textApiKey?: string;
  imageProtocol: AiImageProtocol;
  imageModel: string;
  imageApiUrl: string;
  imageApiKey?: string;
  maxConcurrency: number;
  status: 'ACTIVE' | 'INACTIVE';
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
  theme: UiTheme;
  aiSettings?: AiSettings;
  aiLoading?: boolean;
  appearanceSaving?: boolean;
  onThemeChange: (theme: UiTheme) => void;
  onSaveAppearance: (theme: UiTheme) => void;
  onSaveAi: (values: AiValues) => void;
  onCreateAiKey: (values: { textProtocol: AiTextProtocol; textModel: string; textApiUrl: string; textApiKey: string; imageProtocol: AiImageProtocol; imageModel: string; imageApiUrl: string; imageApiKey: string; maxConcurrency: number; status: 'ACTIVE' | 'INACTIVE' }) => Promise<void>;
  onUpdateAiKey: (keyId: string, values: { textProtocol?: AiTextProtocol; textModel?: string; textApiUrl?: string; textApiKey?: string; imageProtocol?: AiImageProtocol; imageModel?: string; imageApiUrl?: string; imageApiKey?: string; maxConcurrency: number; status: 'ACTIVE' | 'INACTIVE' }) => Promise<void>;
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
  theme,
  aiSettings,
  aiLoading,
  appearanceSaving,
  onThemeChange,
  onSaveAppearance,
  onSaveAi,
  onCreateAiKey,
  onUpdateAiKey,
  onDeleteAiKey,
}: Props) {
  const [appearanceForm] = Form.useForm<AppearanceValues>();
  const [aiForm] = Form.useForm<AiValues>();
  const [keyForm] = Form.useForm<AiKeyValues>();
  const [editingKey, setEditingKey] = useState<AiApiKey | null>(null);
  const [keyModalOpen, setKeyModalOpen] = useState(false);
  const [keySaving, setKeySaving] = useState(false);
  const textProtocol = Form.useWatch('textProtocol', keyForm) ?? 'OPENAI_CHAT';
  const imageProtocol = Form.useWatch('imageProtocol', keyForm) ?? 'OPENAI_IMAGES';

  useEffect(() => {
    if (!aiSettings) return;
    aiForm.setFieldsValue({
      thumbnailWidth: aiSettings.thumbnailWidth,
      thumbnailHeight: aiSettings.thumbnailHeight,
    });
  }, [aiForm, aiSettings]);

  function openKeyEditor(key?: AiApiKey) {
    setEditingKey(key ?? null);
    keyForm.resetFields();
    keyForm.setFieldsValue({
      textProtocol: key?.textProtocol ?? 'OPENAI_CHAT',
      textModel: key?.textModel ?? '',
      textApiUrl: key?.textApiUrl ?? '',
      textApiKey: undefined,
      imageProtocol: key?.imageProtocol ?? 'OPENAI_IMAGES',
      imageModel: key?.imageModel ?? '',
      imageApiUrl: key?.imageApiUrl ?? '',
      imageApiKey: undefined,
      maxConcurrency: key?.maxConcurrency ?? 1,
      status: key?.status ?? 'ACTIVE',
    });
    setKeyModalOpen(true);
  }

  async function submitKey() {
    const values = await keyForm.validateFields();
    if (!editingKey && (!values.textApiKey || !values.imageApiKey)) return;
    setKeySaving(true);
    try {
      if (editingKey) await onUpdateAiKey(editingKey.id, values);
      else await onCreateAiKey({
        textProtocol: values.textProtocol,
        textModel: values.textModel,
        textApiUrl: values.textApiUrl,
        textApiKey: values.textApiKey!,
        imageProtocol: values.imageProtocol,
        imageModel: values.imageModel,
        imageApiUrl: values.imageApiUrl,
        imageApiKey: values.imageApiKey!,
        maxConcurrency: values.maxConcurrency,
        status: values.status,
      });
      setKeyModalOpen(false);
    } finally {
      setKeySaving(false);
    }
  }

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
      <Card className="workspace-card" bordered={false} loading={aiLoading}>
        <div className="table-heading">
          <div>
            <Title level={5}>图片生成参数</Title>
            <Text type="secondary">模型与接口协议在每条 AI 接口配置中单独设置，这里只控制生成图片的目标比例。</Text>
          </div>
          <Tag color={aiSettings?.hasApiKey ? 'success' : 'warning'}>{aiSettings?.hasApiKey ? '已有可用 Key' : '暂无可用 Key'}</Tag>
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
            <Text type="secondary">每条配置分别选择文本和图片协议，并设置各自的完整地址、模型与 Key；兼容协议可对接不同厂商。</Text>
          </div>
          {canEditAi && <Button type="primary" icon={<PlusOutlined />} onClick={() => openKeyEditor()}>新增接口</Button>}
        </div>
        <Row gutter={[16, 16]} className="ai-key-summary">
          <Col xs={12} md={5}><Statistic title="Key 总数" value={aiSettings?.summary.totalKeys ?? 0} /></Col>
          <Col xs={12} md={5}><Statistic title="已启用" value={aiSettings?.summary.activeKeys ?? 0} /></Col>
          <Col xs={12} md={5}><Statistic title="总并发" value={aiSettings?.summary.totalConcurrency ?? 0} /></Col>
          <Col xs={12} md={5}><Statistic title="运行中" value={aiSettings?.summary.runningCount ?? 0} /></Col>
          <Col xs={12} md={4}><Statistic title="排队中" value={aiSettings?.summary.queuedCount ?? 0} /></Col>
        </Row>
        <Table<AiApiKey>
          rowKey="id"
          size="small"
          pagination={false}
          dataSource={aiSettings?.keys ?? []}
          locale={{ emptyText: '还没有 AI 接口配置' }}
          columns={[
            { title: '文本协议 / 模型', key: 'textAdapter', width: 210, render: (_, key) => <div><Tag>{textProtocolLabel[key.textProtocol]}</Tag><div style={{ marginTop: 6 }}>{key.textModel}</div></div> },
            { title: '文本完整接口地址', dataIndex: 'textApiUrl', key: 'textApiUrl', width: 300, ellipsis: true },
            { title: '文本 API Key', dataIndex: 'textKeyHint', key: 'textKeyHint', width: 140 },
            { title: '图片协议 / 模型', key: 'imageAdapter', width: 220, render: (_, key) => <div><Tag>{imageProtocolLabel[key.imageProtocol]}</Tag><div style={{ marginTop: 6 }}>{key.imageModel}</div></div> },
            { title: '图片完整接口地址', dataIndex: 'imageApiUrl', key: 'imageApiUrl', width: 320, ellipsis: true },
            { title: '图片 API Key', dataIndex: 'imageKeyHint', key: 'imageKeyHint', width: 140 },
            { title: '并发上限', dataIndex: 'maxConcurrency', key: 'maxConcurrency', width: 110 },
            { title: '运行中', dataIndex: 'runningCount', key: 'runningCount', width: 90 },
            { title: '剩余额度', dataIndex: 'availableConcurrency', key: 'availableConcurrency', width: 100 },
            { title: '状态', dataIndex: 'status', key: 'status', width: 100, render: (status: AiApiKey['status']) => <Tag color={status === 'ACTIVE' ? 'success' : 'default'}>{status === 'ACTIVE' ? '启用' : '停用'}</Tag> },
            { title: '接收任务', key: 'toggle', width: 100, render: (_, key) => <Switch size="small" checked={key.status === 'ACTIVE'} disabled={!canEditAi} onChange={(checked) => void onUpdateAiKey(key.id, { maxConcurrency: key.maxConcurrency, status: checked ? 'ACTIVE' : 'INACTIVE' }).catch(() => undefined)} /> },
            { title: '操作', key: 'actions', width: 120, render: (_, key) => <Space size={0}><Button type="text" icon={<EditOutlined />} disabled={!canEditAi} onClick={() => openKeyEditor(key)} /><Popconfirm title="删除这个 AI 接口？" description={key.runningCount > 0 ? '该接口仍有运行任务，暂时不能删除。' : '删除后不可恢复，历史任务仍保留脱敏记录。'} okText="删除" cancelText="取消" okButtonProps={{ danger: true }} disabled={key.runningCount > 0} onConfirm={() => onDeleteAiKey(key.id).catch(() => undefined)}><Button type="text" danger icon={<DeleteOutlined />} disabled={!canEditAi || key.runningCount > 0} /></Popconfirm></Space> },
          ]}
          scroll={{ x: 2050 }}
        />
      </Card>
      <Modal title={editingKey ? '编辑 AI 接口' : '新增 AI 接口'} width={720} open={keyModalOpen} okText="保存" cancelText="取消" confirmLoading={keySaving} onOk={() => void submitKey()} onCancel={() => setKeyModalOpen(false)} destroyOnHidden forceRender>
        <Form form={keyForm} layout="vertical" initialValues={{ textProtocol: 'OPENAI_CHAT', imageProtocol: 'OPENAI_IMAGES', maxConcurrency: 1, status: 'ACTIVE' }}>
          <Title level={5}>文本接口</Title>
          <Row gutter={16}>
            <Col xs={24} md={12}>
              <Form.Item name="textProtocol" label="接口协议" rules={[{ required: true, message: '请选择文本接口协议' }]}>
                <Select options={textProtocolOptions} />
              </Form.Item>
            </Col>
            <Col xs={24} md={12}>
              <Form.Item name="textModel" label="文本模型" rules={[{ required: true, message: '请输入文本模型' }]}>
                <Input placeholder={textProtocol === 'ANTHROPIC_MESSAGES' ? 'claude-sonnet-4-5' : textProtocol === 'GOOGLE_GEMINI' ? 'gemini-2.5-flash' : 'gpt-4.1-mini'} />
              </Form.Item>
            </Col>
          </Row>
          <Form.Item name="textApiUrl" label="文本完整接口地址" extra={textEndpointHint(textProtocol)} rules={[{ required: true, type: 'url', message: '请输入有效的 HTTPS 地址' }, { pattern: /^https:\/\//, message: '接口地址必须使用 HTTPS' }]}>
            <Input placeholder={textProtocol === 'ANTHROPIC_MESSAGES' ? 'https://api.anthropic.com/v1/messages' : textProtocol === 'GOOGLE_GEMINI' ? 'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent' : 'https://api.openai.com/v1/chat/completions'} />
          </Form.Item>
          <Form.Item name="textApiKey" label="文本 API Key" extra={editingKey ? `当前：${editingKey.textKeyHint}；留空表示不更换` : undefined} rules={editingKey ? [] : [{ required: true, message: '请输入文本 API Key' }]}>
            <Input.Password autoComplete="new-password" placeholder={editingKey ? '留空保持现有文本密钥' : '请输入文本 API Key'} />
          </Form.Item>
          <Title level={5}>图片接口</Title>
          <Row gutter={16}>
            <Col xs={24} md={12}>
              <Form.Item name="imageProtocol" label="接口协议" rules={[{ required: true, message: '请选择图片接口协议' }]}>
                <Select options={imageProtocolOptions} />
              </Form.Item>
            </Col>
            <Col xs={24} md={12}>
              <Form.Item name="imageModel" label="图片模型" rules={[{ required: true, message: '请输入图片模型' }]}>
                <Input placeholder={imageProtocol === 'ALIYUN_DASHSCOPE' ? 'qwen-image-3.0-pro' : imageProtocol === 'GOOGLE_GEMINI' ? 'gemini-2.5-flash-image' : 'gpt-image-1'} />
              </Form.Item>
            </Col>
          </Row>
          <Form.Item name="imageApiUrl" label="图片完整接口地址" extra={imageEndpointHint(imageProtocol)} rules={[{ required: true, type: 'url', message: '请输入有效的 HTTPS 地址' }, { pattern: /^https:\/\//, message: '接口地址必须使用 HTTPS' }]}>
            <Input placeholder={imageProtocol === 'ALIYUN_DASHSCOPE' ? 'https://dashscope.aliyuncs.com/api/v1/services/aigc/image-generation/generation' : imageProtocol === 'GOOGLE_GEMINI' ? 'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash-image:generateContent' : 'https://api.openai.com/v1/images/generations'} />
          </Form.Item>
          <Form.Item name="imageApiKey" label="图片 API Key" extra={editingKey ? `当前：${editingKey.imageKeyHint}；留空表示不更换` : undefined} rules={editingKey ? [] : [{ required: true, message: '请输入图片 API Key' }]}>
            <Input.Password autoComplete="new-password" placeholder={editingKey ? '留空保持现有图片密钥' : '请输入图片 API Key'} />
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
