import { useEffect, useState } from 'react';
import { Button, Card, Col, Form, Input, InputNumber, Modal, Popconfirm, Row, Space, Statistic, Switch, Table, Tag, Typography } from 'antd';
import { EditOutlined, PlusOutlined, DeleteOutlined } from '@ant-design/icons';
import type { AiApiKey, AiSettings, UiTheme } from '../types';
import { uiThemePresets } from '../uiTheme';

const { Text, Title } = Typography;
const hexPattern = /^#[0-9a-fA-F]{6}$/;

type AppearanceValues = UiTheme;
type AiValues = { textModel: string; imageModel: string; thumbnailWidth: number; thumbnailHeight: number };
type AiKeyValues = { textBaseUrl: string; imageBaseUrl: string; apiKey?: string; maxConcurrency: number; status: 'ACTIVE' | 'INACTIVE' };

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
  onCreateAiKey: (values: { textBaseUrl: string; imageBaseUrl: string; apiKey: string; maxConcurrency: number; status: 'ACTIVE' | 'INACTIVE' }) => Promise<void>;
  onUpdateAiKey: (keyId: string, values: { textBaseUrl?: string; imageBaseUrl?: string; apiKey?: string; maxConcurrency: number; status: 'ACTIVE' | 'INACTIVE' }) => Promise<void>;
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

  useEffect(() => {
    if (!aiSettings) return;
    aiForm.setFieldsValue({
      textModel: aiSettings.textModel,
      imageModel: aiSettings.imageModel,
      thumbnailWidth: aiSettings.thumbnailWidth,
      thumbnailHeight: aiSettings.thumbnailHeight,
    });
  }, [aiForm, aiSettings]);

  function openKeyEditor(key?: AiApiKey) {
    setEditingKey(key ?? null);
    keyForm.resetFields();
    keyForm.setFieldsValue({ textBaseUrl: key?.textBaseUrl ?? '', imageBaseUrl: key?.imageBaseUrl ?? '', apiKey: undefined, maxConcurrency: key?.maxConcurrency ?? 1, status: key?.status ?? 'ACTIVE' });
    setKeyModalOpen(true);
  }

  async function submitKey() {
    const values = await keyForm.validateFields();
    if (!editingKey && !values.apiKey) return;
    setKeySaving(true);
    try {
      if (editingKey) await onUpdateAiKey(editingKey.id, values);
      else await onCreateAiKey({ textBaseUrl: values.textBaseUrl, imageBaseUrl: values.imageBaseUrl, apiKey: values.apiKey!, maxConcurrency: values.maxConcurrency, status: values.status });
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
            <Title level={5}>公共模型配置</Title>
            <Text type="secondary">当前租户的所有 API Key 共用以下模型和缩略图尺寸。</Text>
          </div>
          <Tag color={aiSettings?.hasApiKey ? 'success' : 'warning'}>{aiSettings?.hasApiKey ? '已有可用 Key' : '暂无可用 Key'}</Tag>
        </div>
        <Form form={aiForm} layout="vertical" className="system-settings-form" disabled={!canEditAi} onFinish={onSaveAi}>
            <Row gutter={16}>
              <Col span={12}>
                <Form.Item name="textModel" label="文本模型" rules={[{ required: true, message: '请输入文本模型' }]}>
                  <Input placeholder="qwen3.8-flash" />
                </Form.Item>
              </Col>
              <Col span={12}>
                <Form.Item name="imageModel" label="图片模型" rules={[{ required: true, message: '请输入图片模型' }]}>
                  <Input placeholder="qwen-image-3.0" />
                </Form.Item>
              </Col>
            </Row>
            <Row gutter={16}>
              <Col span={12}>
                <Form.Item name="thumbnailWidth" label="缩略图宽度（px）" rules={[{ required: true, message: '请输入宽度' }]}>
                  <InputNumber min={256} max={4096} step={1} style={{ width: '100%' }} />
                </Form.Item>
              </Col>
              <Col span={12}>
                <Form.Item name="thumbnailHeight" label="缩略图高度（px）" rules={[{ required: true, message: '请输入高度' }]}>
                  <InputNumber min={256} max={4096} step={1} style={{ width: '100%' }} />
                </Form.Item>
              </Col>
            </Row>
            <Text type="secondary">新生成的缩略图使用此尺寸。已有图片不会被重新处理。Qwen 图片模型建议总像素不低于 512×512。</Text>
            <div style={{ marginTop: 20 }}>
              <Space>
                <Button type="primary" htmlType="submit" loading={aiLoading}>保存公共配置</Button>
              </Space>
            </div>
        </Form>
      </Card>
      <Card className="workspace-card" bordered={false} loading={aiLoading}>
        <div className="table-heading">
          <div>
            <Title level={5}>API Key 管理</Title>
            <Text type="secondary">每条 Key 分别配置文本与图片接口地址，两类任务共享该 Key 的并发额度；密钥仅在服务端保存。</Text>
          </div>
          {canEditAi && <Button type="primary" icon={<PlusOutlined />} onClick={() => openKeyEditor()}>新增 Key</Button>}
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
          locale={{ emptyText: '还没有 API Key' }}
          columns={[
            { title: '文本接口地址', dataIndex: 'textBaseUrl', key: 'textBaseUrl', width: 280, ellipsis: true },
            { title: '图片接口地址', dataIndex: 'imageBaseUrl', key: 'imageBaseUrl', width: 280, ellipsis: true },
            { title: 'API Key', dataIndex: 'keyHint', key: 'keyHint' },
            { title: '并发上限', dataIndex: 'maxConcurrency', key: 'maxConcurrency', width: 110 },
            { title: '运行中', dataIndex: 'runningCount', key: 'runningCount', width: 90 },
            { title: '剩余额度', dataIndex: 'availableConcurrency', key: 'availableConcurrency', width: 100 },
            { title: '状态', dataIndex: 'status', key: 'status', width: 100, render: (status: AiApiKey['status']) => <Tag color={status === 'ACTIVE' ? 'success' : 'default'}>{status === 'ACTIVE' ? '启用' : '停用'}</Tag> },
            { title: '接收任务', key: 'toggle', width: 100, render: (_, key) => <Switch size="small" checked={key.status === 'ACTIVE'} disabled={!canEditAi} onChange={(checked) => void onUpdateAiKey(key.id, { maxConcurrency: key.maxConcurrency, status: checked ? 'ACTIVE' : 'INACTIVE' }).catch(() => undefined)} /> },
            { title: '操作', key: 'actions', width: 120, render: (_, key) => <Space size={0}><Button type="text" icon={<EditOutlined />} disabled={!canEditAi} onClick={() => openKeyEditor(key)} /><Popconfirm title="删除这个 API Key？" description={key.runningCount > 0 ? '该 Key 仍有运行任务，暂时不能删除。' : '删除后不可恢复，历史任务仍保留脱敏记录。'} okText="删除" cancelText="取消" okButtonProps={{ danger: true }} disabled={key.runningCount > 0} onConfirm={() => onDeleteAiKey(key.id).catch(() => undefined)}><Button type="text" danger icon={<DeleteOutlined />} disabled={!canEditAi || key.runningCount > 0} /></Popconfirm></Space> },
          ]}
          scroll={{ x: 1250 }}
        />
      </Card>
      <Modal title={editingKey ? '编辑 API Key' : '新增 API Key'} open={keyModalOpen} okText="保存" cancelText="取消" confirmLoading={keySaving} onOk={() => void submitKey()} onCancel={() => setKeyModalOpen(false)} destroyOnHidden forceRender>
        <Form form={keyForm} layout="vertical" initialValues={{ maxConcurrency: 1, status: 'ACTIVE' }}>
          <Form.Item name="textBaseUrl" label="文本接口地址（OpenAI 兼容）" rules={[{ required: true, type: 'url', message: '请输入有效的 HTTPS 地址' }, { pattern: /^https:\/\//, message: '接口地址必须使用 HTTPS' }]}>
            <Input placeholder="https://example.com/compatible-mode/v1" />
          </Form.Item>
          <Form.Item name="imageBaseUrl" label="图片接口地址" extra="可与文本地址相同；系统会自动转换为图片异步任务接口。" rules={[{ required: true, type: 'url', message: '请输入有效的 HTTPS 地址' }, { pattern: /^https:\/\//, message: '接口地址必须使用 HTTPS' }]}>
            <Input placeholder="https://example.com/compatible-mode/v1" />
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
