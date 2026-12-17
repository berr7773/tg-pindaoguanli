import { useEffect, useState } from 'react';
import { Alert, App, Button, Input, InputNumber, List, Popconfirm, Select, Space, Spin, Tag, Typography } from 'antd';
import { CloseOutlined, DeleteOutlined, PlusOutlined, ReloadOutlined } from '@ant-design/icons';
import { clearChannelCleanupLogs, createAdBlockRule, deleteAdBlockRule, getChannelCleanup, reconnectChannelCleanup, saveChannelCleanupMode, saveCleanupLogRetention, updateAdBlockRule } from '../api';
import type { AdBlockMatchType, AdCleanupMode, ChannelCleanupSettings } from '../types';

const { Text } = Typography;

const modeOptions: Array<{ value: AdCleanupMode; label: string }> = [
  { value: 'OFF', label: '关闭' },
  { value: 'OBSERVE', label: '只记录' },
  { value: 'DELETE', label: '自动删除' },
];

const matchOptions: Array<{ value: AdBlockMatchType; label: string }> = [
  { value: 'BUTTON_URL', label: '按钮链接' },
  { value: 'KEYWORD', label: '关键词' },
  { value: 'AUTHOR_SIGNATURE', label: '署名' },
  { value: 'FULL_TEXT', label: '整段文本' },
];

const actionLabels: Record<ChannelCleanupSettings['logs'][number]['action'], string> = {
  OBSERVED: '已记录',
  DELETED: '已删除',
  FAILED: '失败',
  PENDING: '稍后重试',
};

export function ChannelCleanupPanel({ categoryId, library = false, parentName, onOpenLibrary }: { categoryId: string; library?: boolean; parentName?: string; onOpenLibrary?: () => void }) {
  const { message } = App.useApp();
  const [settings, setSettings] = useState<ChannelCleanupSettings>();
  const [loading, setLoading] = useState(false);
  const [matchType, setMatchType] = useState<AdBlockMatchType>('BUTTON_URL');
  const [pattern, setPattern] = useState('');
  const [retentionDays, setRetentionDays] = useState<number | null>(30);
  const [saving, setSaving] = useState(false);

  async function load() {
    setLoading(true);
    try {
      const next = await getChannelCleanup(categoryId);
      setSettings(next);
      setRetentionDays(next.logRetentionDays);
    } catch (error) {
      message.error(error instanceof Error ? error.message : '广告清理加载失败');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void load();
    // Reload when the open category changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [categoryId]);

  async function changeMode(mode: AdCleanupMode) {
    setSaving(true);
    try {
      setSettings(await saveChannelCleanupMode(categoryId, mode));
      message.success(mode === 'OFF' ? '广告清理已关闭' : mode === 'OBSERVE' ? '已改为只记录，不会删除' : '已改为自动删除命中的新帖');
    } catch (error) {
      message.error(error instanceof Error ? error.message : '清理模式保存失败');
    } finally {
      setSaving(false);
    }
  }

  async function reconnect() {
    setSaving(true);
    try {
      const next = await reconnectChannelCleanup(categoryId);
      setSettings(next);
      if (next.webhookReady) message.success('机器人已开始接收频道新帖');
      else message.warning(next.webhookMessage || 'webhook 仍未就绪');
    } catch (error) {
      message.error(error instanceof Error ? error.message : '重新连接失败');
    } finally {
      setSaving(false);
    }
  }

  async function addRule() {
    const value = pattern.trim();
    if (value.length < 2) {
      message.warning('规则至少 2 个字符，优先填写广告按钮里的链接');
      return;
    }
    setSaving(true);
    try {
      await createAdBlockRule(categoryId, { matchType, pattern: value });
      setPattern('');
      await load();
      message.success('规则已添加');
    } catch (error) {
      message.error(error instanceof Error ? error.message : '规则添加失败');
    } finally {
      setSaving(false);
    }
  }

  async function toggleRule(ruleId: string, enabled: boolean) {
    try {
      await updateAdBlockRule(categoryId, ruleId, { enabled });
      await load();
    } catch (error) {
      message.error(error instanceof Error ? error.message : '规则更新失败');
    }
  }

  async function saveRetention() {
    if (retentionDays == null || !Number.isInteger(retentionDays) || retentionDays < 1 || retentionDays > 3650) {
      message.warning('自动清理天数请填写 1 到 3650 的整数');
      return;
    }
    setSaving(true);
    try {
      const next = await saveCleanupLogRetention(categoryId, retentionDays);
      setSettings(next);
      setRetentionDays(next.logRetentionDays);
      message.success(`已处理记录将在 ${next.logRetentionDays} 天后自动清理`);
    } catch (error) {
      message.error(error instanceof Error ? error.message : '自动清理天数保存失败');
    } finally {
      setSaving(false);
    }
  }

  async function clearLogs() {
    setSaving(true);
    try {
      const next = await clearChannelCleanupLogs(categoryId);
      setSettings(next);
      setRetentionDays(next.logRetentionDays);
      message.success('已处理记录已清空');
    } catch (error) {
      message.error(error instanceof Error ? error.message : '日志清理失败');
    } finally {
      setSaving(false);
    }
  }

  async function removeRule(ruleId: string) {
    try {
      await deleteAdBlockRule(categoryId, ruleId);
      await load();
      message.success('规则已删除');
    } catch (error) {
      message.error(error instanceof Error ? error.message : '规则删除失败');
    }
  }

  return (
    <section className="channel-cleanup">
      <div className="channel-cleanup-toolbar">
        <Text strong>{library ? '广告清理规则库' : '广告清理'}</Text>
        {!library && <Select aria-label="广告清理模式" value={settings?.mode ?? 'OFF'} options={modeOptions} disabled={!settings || saving} onChange={(mode: AdCleanupMode) => void changeMode(mode)} />}
        <Button icon={<ReloadOutlined />} loading={loading || saving} onClick={() => void reconnect()}>重新连接</Button>
        {!library && onOpenLibrary && <Button type="link" onClick={onOpenLibrary}>编辑规则库</Button>}
      </div>
      <Text type="secondary">
        {library
          ? '规则放在这一级分类下，所有二级分类共用。每个二级分类自己选择关闭、只记录或自动删除。打开后，该分类下所有启用的频道都会清理，已收录和未收录都生效。本系统发出的帖子会跳过。'
          : `规则库在一级「${parentName ?? '上级分类'}」，下面的二级分类共用。打开后，这个分类下所有启用的频道都会按规则清理，已收录和未收录都生效。`}
      </Text>
      {settings && !settings.webhookReady && <Alert type="warning" showIcon className="workspace-alert" message={settings.webhookMessage || '机器人还收不到频道新帖'} />}
      {library && (
        <>
          <div className="channel-cleanup-rule-form">
            <Select aria-label="规则类型" value={matchType} options={matchOptions} onChange={setMatchType} />
            <Input value={pattern} maxLength={300} placeholder={matchType === 'BUTTON_URL' ? '例如 t.me/spam_bot 或广告域名' : matchType === 'FULL_TEXT' ? '与广告正文一致的整段文字' : '广告里的固定词或署名'} onChange={(event) => setPattern(event.target.value)} onPressEnter={() => void addRule()} />
            <Button type="primary" icon={<PlusOutlined />} loading={saving} onClick={() => void addRule()}>添加规则</Button>
          </div>
          {loading && !settings ? <div className="channel-cleanup-rules"><Spin size="small" /></div> : (settings?.rules.length ?? 0) === 0 ? (
            <Text type="secondary" className="channel-cleanup-empty">还没有规则。没有规则时不会删除任何帖子。</Text>
          ) : (
            <div className="channel-cleanup-rules">
              {matchOptions.map((option) => {
                const rules = (settings?.rules ?? []).filter((rule) => rule.matchType === option.value);
                if (!rules.length) return null;
                return (
                  <div key={option.value} className="channel-cleanup-rule-group">
                    <Text type="secondary">{option.label}</Text>
                    <div className="channel-cleanup-rule-chips">
                      {rules.map((rule) => (
                        <span key={rule.id} className={rule.enabled ? 'channel-cleanup-chip' : 'channel-cleanup-chip off'}>
                          <button type="button" title={rule.enabled ? '点击停用' : '点击启用'} onClick={() => void toggleRule(rule.id, !rule.enabled)}>{rule.pattern}</button>
                          <Popconfirm title="删除这条规则？" okText="删除" cancelText="取消" okButtonProps={{ danger: true }} onConfirm={() => void removeRule(rule.id)}>
                            <button type="button" aria-label={`删除 ${rule.pattern}`}><CloseOutlined /></button>
                          </Popconfirm>
                        </span>
                      ))}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </>
      )}
      {settings && (
        <div className="channel-cleanup-log-bar">
          <div>
            <Text type="secondary">{library ? '最近处理（全部二级分类）' : '最近处理'}</Text>
            <Text type="secondary" className="channel-cleanup-log-note">已处理记录超过填写的天数后自动删除。网络中断会按 1 分钟起拉开间隔重试，最多 8 次；权限不足不再重试。等待重试的记录会保留。</Text>
          </div>
          <Space wrap>
            <InputNumber
              aria-label="日志自动清理天数"
              min={1}
              max={3650}
              precision={0}
              value={retentionDays}
              addonAfter="天"
              onChange={(value) => setRetentionDays(typeof value === 'number' ? value : null)}
            />
            <Button loading={saving} disabled={retentionDays == null} onClick={() => void saveRetention()}>保存周期</Button>
            <Popconfirm
              title={library ? '清空这一级下面的已处理记录？' : '清空这个分类的已处理记录？'}
              description="等待重试的记录会保留。"
              okText="清空"
              cancelText="取消"
              okButtonProps={{ danger: true }}
              onConfirm={() => void clearLogs()}
            >
              <Button danger icon={<DeleteOutlined />} disabled={saving || !(settings.logs.some((item) => item.action !== 'PENDING'))}>清空日志</Button>
            </Popconfirm>
          </Space>
        </div>
      )}
      {(settings?.logs.length ?? 0) > 0 && (
        <List
          className="channel-cleanup-log"
          size="small"
          dataSource={settings?.logs ?? []}
          renderItem={(item) => (
            <List.Item>
              <Space size={8} wrap>
                <Text type="secondary">{new Date(item.createdAt).toLocaleString()}</Text>
                <Text>{item.channelName || item.chatId}</Text>
                <Tag color={item.action === 'DELETED' ? 'success' : item.action === 'FAILED' ? 'error' : 'default'}>{actionLabels[item.action]}</Tag>
                <Text type="secondary">{item.reason}</Text>
                {item.snippet ? <Text>{item.snippet}</Text> : null}
              </Space>
            </List.Item>
          )}
        />
      )}
    </section>
  );
}
