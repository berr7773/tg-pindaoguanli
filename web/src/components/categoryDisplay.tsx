import { Tag } from 'antd';
import { BlockOutlined, RobotOutlined, TeamOutlined } from '@ant-design/icons';
import type { Bot, ButtonTemplate, Category, Channel, ResourceRecord, ResourceStatus, ResourceType } from '../types';

export const resourceMeta: Array<{ type: ResourceType; label: string; icon: React.ReactNode; empty: string; color: string }> = [
  { type: 'bots', label: '机器人', icon: <RobotOutlined />, empty: '未配置机器人', color: '#246bfe' },
  { type: 'channels', label: '频道', icon: <TeamOutlined />, empty: '未配置频道', color: '#0e9f6e' },
  { type: 'button-templates', label: '按钮模板', icon: <BlockOutlined />, empty: '未配置模板', color: '#d97706' },
];

const statusLabels: Record<string, string> = {
  ACTIVE: '启用', INACTIVE: '停用', PENDING: '待验证', ERROR: '异常', RUNNING: '运行中',
};

export function statusTag(status: ResourceStatus | Category['status']) {
  const color = status === 'ACTIVE' || status === 'RUNNING' ? 'success' : status === 'ERROR' ? 'error' : status === 'PENDING' ? 'warning' : 'default';
  return <Tag color={color}>{statusLabels[status] ?? (status === 'PAUSED' ? '已暂停' : '草稿')}</Tag>;
}

export function resourceList(category: Category, type: ResourceType): ResourceRecord[] {
  if (type === 'bots') return category.bots;
  if (type === 'channels') return category.channels;
  return category.buttonTemplates;
}

export function resourceTitle(resource: ResourceRecord, type: ResourceType) {
  if (type === 'channels') {
    const item = resource as Channel;
    return item.name || item.username || item.chatId;
  }
  return resource.name;
}

export function previewTemplateButtons(template: ButtonTemplate) {
  return [...template.buttons]
    .sort((left, right) => (left.sortOrder ?? 0) - (right.sortOrder ?? 0))
    .filter((button, index) => {
      const label = button.label?.trim() ?? '';
      if (!label) return false;
      if (/^\d+$/.test(label) && Number(label) === (button.sortOrder ?? index)) return false;
      return true;
    });
}

export function resourceSummary(resource: ResourceRecord, type: ResourceType) {
  if (type === 'bots') {
    const item = resource as Bot;
    if (item.username) return `@${item.username.replace(/^@/, '')}`;
    if (item.tokenHint) return 'Token 已保存';
    return '未验证';
  }
  if (type === 'channels') {
    const item = resource as Channel;
    const identity = item.username ? `@${item.username.replace(/^@/, '')}` : item.chatId;
    return `${identity}${item.accountKey ? ` · 所属账号：${item.accountKey}` : ''} · ${item.isCollected ? '已收录' : '未收录'}`;
  }
  const item = resource as ButtonTemplate;
  const bits = [`${previewTemplateButtons(item).length} 个按钮`];
  if (item.description) bits.unshift(item.description);
  if (item.silent) bits.push('静默发送');
  return bits.join(' · ');
}
