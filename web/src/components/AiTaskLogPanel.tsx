import { useEffect, useState } from 'react';
import type { Key } from 'react';
import { Button, Card, Pagination, Popconfirm, Space, Table, Tabs, Tag, Tooltip, Typography } from 'antd';
import { DeleteOutlined, ReloadOutlined, RetweetOutlined } from '@ant-design/icons';
import type { ColumnsType } from 'antd/es/table';
import type { AiTaskRecord, AiTaskSummary, AiTaskView } from '../types';

const { Text, Title } = Typography;

type Props = {
  view: AiTaskView;
  tasks: AiTaskRecord[];
  summary: AiTaskSummary;
  loading: boolean;
  retrying: boolean;
  retryingTaskId?: string;
  page: number;
  pageSize: number;
  total: number;
  deleting: boolean;
  onViewChange: (view: AiTaskView) => void;
  onRefresh: () => void;
  onPageChange: (page: number, pageSize: number) => void;
  onRetry: (tasks: AiTaskRecord[]) => Promise<boolean>;
  onDelete: (tasks: AiTaskRecord[]) => void;
  onClear: () => void;
};

const stageLabel: Record<AiTaskRecord['stage'], string> = {
  TITLE: '标题',
  ARTICLE: '正文',
  THUMBNAIL: '配图',
};

function formatTime(value: string | null) {
  return value ? new Date(value).toLocaleString() : '-';
}

function statusTag(status: AiTaskRecord['status']) {
  if (status === 'RUNNING') return <Tag color="processing">执行中</Tag>;
  if (status === 'QUEUED') return <Tag>排队中</Tag>;
  if (status === 'COMPLETED') return <Tag color="success">成功</Tag>;
  return <Tag color="error">失败</Tag>;
}

export default function AiTaskLogPanel({
  view,
  tasks,
  summary,
  loading,
  retrying,
  retryingTaskId,
  page,
  pageSize,
  total,
  deleting,
  onViewChange,
  onRefresh,
  onPageChange,
  onRetry,
  onDelete,
  onClear,
}: Props) {
  const [selectedRowKeys, setSelectedRowKeys] = useState<Key[]>([]);

  useEffect(() => {
    setSelectedRowKeys([]);
  }, [view, page]);

  const selectedTasks = tasks.filter((task) => selectedRowKeys.includes(`${task.stage}:${task.id}`));

  const queueColumns: ColumnsType<AiTaskRecord> = [
    { title: '顺序', dataIndex: 'queuePosition', width: 76, render: (position: number | null) => position ? <Text strong>#{position}</Text> : '-' },
    { title: '任务', key: 'task', render: (_, task) => <Space size={8}><Tag color="blue">{stageLabel[task.stage]}</Tag><Text ellipsis={{ tooltip: task.itemName }} style={{ maxWidth: 360 }}>{task.itemName}</Text></Space> },
    { title: '分类', dataIndex: 'categoryName', width: 150, ellipsis: true },
    { title: '状态', dataIndex: 'status', width: 100, render: statusTag },
    { title: 'API Key', dataIndex: 'aiKeyHint', width: 150, render: (value: string | null) => value ? <Text code>{value}</Text> : <Text type="secondary">待分配</Text> },
    { title: '尝试次数', dataIndex: 'attemptCount', width: 90 },
    { title: '提交时间', dataIndex: 'createdAt', width: 180, render: (value: string) => formatTime(value) },
    { title: '开始时间', dataIndex: 'startedAt', width: 180, render: formatTime },
  ];

  const completedColumns: ColumnsType<AiTaskRecord> = [
    { title: '完成时间', dataIndex: 'finishedAt', width: 180, render: formatTime },
    { title: '分类', dataIndex: 'categoryName', width: 150, ellipsis: true },
    { title: '类型', dataIndex: 'stage', width: 90, render: (stage: AiTaskRecord['stage']) => <Tag color="blue">{stageLabel[stage]}</Tag> },
    { title: '状态', dataIndex: 'status', width: 90, render: statusTag },
    { title: '对象', dataIndex: 'itemName', ellipsis: true },
    { title: '详情', dataIndex: 'message', ellipsis: true, render: (value: string | null, task) => <Tooltip title={value ?? undefined}><Text type={task.status === 'FAILED' ? 'danger' : 'secondary'}>{value || '生成完成'}</Text></Tooltip> },
    { title: 'API Key', dataIndex: 'aiKeyHint', width: 150, render: (value: string | null) => value ? <Text code>{value}</Text> : '-' },
    { title: '操作', key: 'actions', width: 100, fixed: 'right', render: (_, task) => task.status === 'FAILED' ? <Button type="link" size="small" icon={<RetweetOutlined />} loading={retrying && retryingTaskId === task.id} onClick={() => void onRetry([task])}>重试</Button> : null },
  ];

  return (
    <Card className="workspace-card ai-task-log" bordered={false}>
      <div className="table-heading">
        <div>
          <Title level={5}>AI 生成任务</Title>
          <Text type="secondary">排队任务按提交顺序执行；成功与失败记录分开管理，删除日志不会删除生成内容。</Text>
        </div>
        <Space wrap>
          {view !== 'queue' && (
            <>
              {view === 'failed' && (
                <Button
                  type="primary"
                  icon={<RetweetOutlined />}
                  disabled={!selectedTasks.length}
                  loading={retrying}
                  onClick={() => void onRetry(selectedTasks).then((succeeded) => { if (succeeded) setSelectedRowKeys([]); })}
                >
                  批量重试{selectedTasks.length ? ` (${selectedTasks.length})` : ''}
                </Button>
              )}
              <Popconfirm
                title={`删除选中的 ${selectedTasks.length} 条日志？`}
                description="只清除日志显示，不删除已生成的内容。"
                okText="删除"
                cancelText="取消"
                okButtonProps={{ danger: true }}
                disabled={!selectedTasks.length}
                onConfirm={() => {
                  onDelete(selectedTasks);
                  setSelectedRowKeys([]);
                }}
              >
                <Button danger icon={<DeleteOutlined />} disabled={!selectedTasks.length || retrying} loading={deleting}>
                  删除所选{selectedTasks.length ? ` (${selectedTasks.length})` : ''}
                </Button>
              </Popconfirm>
              <Popconfirm
                title="清空全部成功和失败日志？"
                description="只清除日志显示，不删除已生成的标题、正文、图片或帖子。"
                okText="清空日志"
                cancelText="取消"
                okButtonProps={{ danger: true }}
                onConfirm={onClear}
              >
                <Button danger icon={<DeleteOutlined />} disabled={retrying} loading={deleting}>一键清空日志</Button>
              </Popconfirm>
            </>
          )}
          <Button icon={<ReloadOutlined />} loading={loading} onClick={onRefresh}>刷新</Button>
        </Space>
      </div>
      <div className="ai-task-tabs">
        <Tabs
          activeKey={view}
          onChange={(key) => onViewChange(key as AiTaskView)}
          items={[
            { key: 'queue', label: `排队任务 ${summary.queued + summary.running}` },
            { key: 'success', label: `成功任务 ${summary.completed}` },
            { key: 'failed', label: `失败任务 ${summary.failed}` },
          ]}
        />
      </div>
      <Table<AiTaskRecord>
        rowKey={(task) => `${task.stage}:${task.id}`}
        loading={loading}
        dataSource={tasks}
        columns={view === 'queue' ? queueColumns : completedColumns}
        rowSelection={view === 'queue' ? undefined : { selectedRowKeys, onChange: setSelectedRowKeys, getCheckboxProps: () => ({ disabled: retrying || deleting }) }}
        pagination={false}
        scroll={{ x: view === 'queue' ? 1230 : 1180 }}
        locale={{ emptyText: view === 'queue' ? '当前没有排队任务' : view === 'success' ? '当前没有成功任务' : '当前没有失败任务' }}
      />
      <Pagination
        className="ai-task-pagination"
        current={page}
        pageSize={pageSize}
        total={total}
        showSizeChanger
        showTotal={(count) => `共 ${count} 条任务`}
        onChange={onPageChange}
      />
    </Card>
  );
}
