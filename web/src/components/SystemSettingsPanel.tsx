import { useEffect, useState } from 'react';
import { Button, Card, Col, Form, Input, InputNumber, Row, Space, Tag, Typography } from 'antd';
import type { AiSettings, UiTheme } from '../types';
import { uiThemePresets } from '../uiTheme';

const { Text, Title } = Typography;
const hexPattern = /^#[0-9a-fA-F]{6}$/;

type AppearanceValues = UiTheme;
type AiValues = { baseUrl: string; apiKey?: string; textModel: string; imageModel: string; thumbnailWidth: number; thumbnailHeight: number };

type Props = {
  canEdit: boolean;
  theme: UiTheme;
  aiSettings?: AiSettings;
  aiLoading?: boolean;
  appearanceSaving?: boolean;
  onThemeChange: (theme: UiTheme) => void;
  onSaveAppearance: (theme: UiTheme) => void;
  onSaveAi: (values: AiValues) => void;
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
  canEdit,
  theme,
  aiSettings,
  aiLoading,
  appearanceSaving,
  onThemeChange,
  onSaveAppearance,
  onSaveAi,
}: Props) {
  const [appearanceForm] = Form.useForm<AppearanceValues>();
  const [aiForm] = Form.useForm<AiValues>();

  useEffect(() => {
    if (!aiSettings) return;
    aiForm.setFieldsValue({
      baseUrl: aiSettings.baseUrl,
      textModel: aiSettings.textModel,
      imageModel: aiSettings.imageModel,
      thumbnailWidth: aiSettings.thumbnailWidth,
      thumbnailHeight: aiSettings.thumbnailHeight,
      apiKey: undefined,
    });
  }, [aiForm, aiSettings]);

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
          disabled={!canEdit}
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
                disabled={!canEdit}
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
          {canEdit && <Button type="primary" htmlType="submit" loading={appearanceSaving}>保存外观</Button>}
          {!canEdit && <Text type="secondary">只有总控账号可以修改系统外观。</Text>}
        </Form>
      </Card>
      {canEdit && (
        <Card className="workspace-card" bordered={false} loading={aiLoading}>
          <div className="table-heading">
            <div>
              <Title level={5}>AI 与缩略图</Title>
              <Text type="secondary">OpenAI 兼容接口；API Key 只保存在服务端，不会返回到浏览器。</Text>
            </div>
            <Tag color={aiSettings?.hasApiKey ? 'success' : 'warning'}>{aiSettings?.hasApiKey ? '已配置密钥' : '未配置密钥'}</Tag>
          </div>
          <Form form={aiForm} layout="vertical" className="system-settings-form" onFinish={onSaveAi}>
            <Form.Item name="baseUrl" label="OpenAI 兼容地址" rules={[{ required: true, type: 'url', message: '请输入有效的 HTTPS 地址' }]}>
              <Input placeholder="https://example.com/compatible-mode/v1" />
            </Form.Item>
            <Form.Item name="apiKey" label="API Key" extra={aiSettings?.hasApiKey ? '已保存密钥；留空表示不修改' : '首次配置必须填写'}>
              <Input.Password autoComplete="new-password" placeholder={aiSettings?.hasApiKey ? '留空保持现有密钥' : '请输入 API Key'} />
            </Form.Item>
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
                <Button type="primary" htmlType="submit" loading={aiLoading}>保存 AI 配置</Button>
              </Space>
            </div>
          </Form>
        </Card>
      )}
    </div>
  );
}
