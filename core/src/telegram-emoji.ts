export type TelegramCustomEmoji = {
  type: 'custom_emoji';
  offset: number;
  length: number;
  custom_emoji_id: string;
};

const emojiIdPattern = /^[1-9]\d{0,19}$/;
const customEmojiPattern = /<tg-emoji\b([^>]*?)>([\s\S]*?)<\/tg-emoji>|\[([^\]\r\n]{0,32})\]\(tg:\/\/emoji\?id=([1-9]\d{0,19})\)/gi;

function validEmojiId(value: string) {
  return emojiIdPattern.test(value);
}

function decodeHtml(value: string) {
  return value
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&apos;|&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&#x([0-9a-f]+);/gi, (_, hex: string) => codePoint(Number.parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, decimal: string) => codePoint(Number(decimal)));
}

function codePoint(value: number) {
  if (!Number.isInteger(value) || value < 0 || value > 0x10ffff) return '';
  return String.fromCodePoint(value);
}

function attribute(source: string, name: string) {
  const match = new RegExp(`(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, 'i').exec(source);
  return decodeHtml(match?.[1] ?? match?.[2] ?? '');
}

function emojiIdFromReference(value: string) {
  return /(?:emoji:\/\/|tg:\/\/emoji\?id=)([1-9]\d{0,19})/i.exec(value)?.[1] ?? '';
}

function firstGrapheme(value: string) {
  if (!value) return '';
  if (typeof Intl !== 'undefined' && 'Segmenter' in Intl) {
    const segment = new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(value)[Symbol.iterator]().next().value?.segment;
    if (segment) return segment;
  }
  return [...value][0] ?? '';
}

function fallbackEmoji(inner: string) {
  const plain = decodeHtml(inner).replace(/<[^>]+>/g, '').trim();
  const grapheme = firstGrapheme(plain);
  if (!grapheme || grapheme.length > 16) return '⭐';
  return grapheme;
}

export function compileTelegramCustomEmoji(source: string) {
  const entities: TelegramCustomEmoji[] = [];
  let text = '';
  let cursor = 0;
  for (const match of source.matchAll(customEmojiPattern)) {
    const index = match.index ?? 0;
    const emojiId = match[4] || attribute(match[1] ?? '', 'emoji-id');
    text += source.slice(cursor, index);
    cursor = index + match[0].length;
    if (!validEmojiId(emojiId)) {
      text += match[0];
      continue;
    }
    const fallback = fallbackEmoji(match[4] ? (match[3] ?? '') : (match[2] ?? ''));
    entities.push({ type: 'custom_emoji', offset: text.length, length: fallback.length, custom_emoji_id: emojiId });
    text += fallback;
  }
  text += source.slice(cursor);
  return { text, entities };
}

function clipIndex(value: string, index: number) {
  let cut = Math.max(0, Math.min(index, value.length));
  if (cut > 0 && cut < value.length) {
    const code = value.charCodeAt(cut - 1);
    const next = value.charCodeAt(cut);
    if (code >= 0xd800 && code <= 0xdbff && next >= 0xdc00 && next <= 0xdfff) cut -= 1;
  }
  return cut;
}

export function prepareTelegramCaption(source: string, limit: number, marker = '\u2063') {
  const compiled = compileTelegramCustomEmoji(source);
  const room = Math.max(0, limit - marker.length);
  let text = compiled.text;
  let entities = compiled.entities;
  let truncated = false;
  if (text.length > room) {
    truncated = true;
    let cut = clipIndex(text, Math.max(0, room - 1));
    for (const entity of entities) {
      if (entity.offset < cut && entity.offset + entity.length > cut) cut = entity.offset;
    }
    text = `${text.slice(0, cut)}…`;
    entities = entities.filter((entity) => entity.offset + entity.length <= cut);
  }
  return { text: `${text}${marker}`, entities, truncated };
}

export function telegramClipboardToMarkup(html: string) {
  if (!/tg-emoji|data-document-id|document-id|emoji:\/\/|tg:\/\/emoji/i.test(html)) return null;
  const tokens: string[] = [];
  const keep = (id: string, inner: string) => {
    if (!validEmojiId(id)) return null;
    const token = `\u0000${tokens.length}\u0000`;
    tokens.push(`<tg-emoji emoji-id="${id}">${fallbackEmoji(inner)}</tg-emoji>`);
    return token;
  };
  let working = html.replace(/<tg-emoji\b([^>]*)>([\s\S]*?)<\/tg-emoji>/gi, (full, attrs: string, inner: string) => keep(attribute(attrs, 'emoji-id'), inner) ?? full);
  working = working.replace(/<img\b([^>]*)>/gi, (full, attrs: string) => {
    const id = attribute(attrs, 'data-document-id') || attribute(attrs, 'document-id') || emojiIdFromReference(attribute(attrs, 'src'));
    return keep(id, attribute(attrs, 'alt')) ?? full;
  });
  working = working.replace(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi, (full, attrs: string, inner: string) => keep(emojiIdFromReference(attribute(attrs, 'href')), inner) ?? full);
  if (!tokens.length) return null;
  working = working
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|h[1-6])>/gi, '\n')
    .replace(/<[^>]+>/g, '');
  working = decodeHtml(working).replace(/\u0000(\d+)\u0000/g, (_, index: string) => tokens[Number(index)] ?? '');
  return working.replace(/\n{3,}/g, '\n\n').trim();
}
