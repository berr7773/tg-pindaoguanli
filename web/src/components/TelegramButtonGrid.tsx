import { Button, Form, Space, Tag, Typography } from 'antd';

const { Text } = Typography;

type TelegramButton = { label: string; url?: string };

export function chunkTelegramButtons<T>(items: T[], size = 2): T[][] {
  const rows: T[][] = [];
  for (let index = 0; index < items.length; index += size) rows.push(items.slice(index, index + size));
  return rows;
}

export function TelegramButtonGrid({ buttons, size = 'small' }: { buttons: TelegramButton[]; size?: 'small' | 'middle' }) {
  const rows = chunkTelegramButtons(buttons.filter((button) => button.label?.trim()));
  if (!rows.length) return null;
  return (
    <div className="tg-button-grid">
      {rows.map((row, rowIndex) => (
        <div className={row.length === 1 ? 'tg-button-row tg-button-row-single' : 'tg-button-row'} key={rowIndex}>
          {row.map((button, index) => (
            <Button
              key={`${button.url ?? button.label}-${index}`}
              href={button.url && /^https?:\/\//i.test(button.url) ? button.url : undefined}
              target={button.url ? '_blank' : undefined}
              rel="noreferrer"
              block
              size={size}
              style={{ color: '#168acd' }}
            >
              {button.label}
            </Button>
          ))}
        </div>
      ))}
    </div>
  );
}

export function TemplateSendPreview() {
  const buttons = (Form.useWatch('templateButtons') as TelegramButton[] | undefined) ?? [];
  const silent = Boolean(Form.useWatch('silent'));
  return (
    <div className="tg-send-preview">
      <Space size={8} wrap>
        <Text type="secondary">发送效果</Text>
        {silent ? <Tag>静默发送</Tag> : null}
      </Space>
      {buttons.some((button) => button.label?.trim()) ? (
        <TelegramButtonGrid buttons={buttons} />
      ) : (
        <Text type="secondary">填写按钮后可预览一行两个的排列。</Text>
      )}
    </div>
  );
}
