import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';

export const LOGIN_FAILURE_LIMIT = 8;
export const LOGIN_LOCK_MS = 15 * 60 * 1000;
const MAX_REDIRECTS = 3;

export class RestrictedUrlError extends Error {
  constructor(message = '地址不能指向内网、本机或云元数据') {
    super(message);
  }
}

export function isRestrictedAddress(address: string): boolean {
  const normalized = address.toLowerCase().replace(/^\[|\]$/g, '');
  const mapped = normalized.startsWith('::ffff:') ? normalized.slice('::ffff:'.length) : normalized;
  if (mapped.includes(':')) {
    return mapped === '::' || mapped === '::1' || mapped.startsWith('fe80:') || mapped.startsWith('fc') || mapped.startsWith('fd');
  }
  const parts = mapped.split('.').map((part) => Number(part));
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) return true;
  const [first, second] = parts;
  if (first === 0 || first === 10 || first === 127) return true;
  if (first === 169 && second === 254) return true;
  if (first === 172 && second >= 16 && second <= 31) return true;
  if (first === 192 && second === 168) return true;
  return false;
}

function decimalIp(hostname: string): string | null {
  if (!/^\d+$/.test(hostname)) return null;
  const value = Number(hostname);
  if (!Number.isSafeInteger(value) || value < 0 || value > 0xffffffff) return null;
  return [24, 16, 8, 0].map((shift) => (value >> shift) & 255).join('.');
}

async function assertPublicHost(hostname: string) {
  const host = hostname.replace(/^\[|\]$/g, '').toLowerCase().replace(/\.$/, '');
  if (!host || host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host === 'metadata.google.internal' || host === 'metadata.internal') {
    throw new RestrictedUrlError();
  }
  const dotted = decimalIp(host);
  if (dotted) {
    if (isRestrictedAddress(dotted)) throw new RestrictedUrlError();
    return;
  }
  if (isIP(host)) {
    if (isRestrictedAddress(host)) throw new RestrictedUrlError();
    return;
  }
  const records = await lookup(host, { all: true, verbatim: true }).catch(() => []);
  if (!records.length || records.some((record) => isRestrictedAddress(record.address))) throw new RestrictedUrlError(records.length ? undefined : '地址无法解析');
}

export async function assertPublicUrl(raw: string, httpsOnly: boolean): Promise<URL> {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new RestrictedUrlError('地址格式不正确');
  }
  if (url.username || url.password) throw new RestrictedUrlError('地址不能包含账号信息');
  if (httpsOnly) {
    if (url.protocol !== 'https:') throw new RestrictedUrlError('接口地址必须使用 https');
  } else if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new RestrictedUrlError('地址必须使用 http 或 https');
  }
  await assertPublicHost(url.hostname);
  return url;
}

export async function fetchCredentialed(raw: string, init: RequestInit = {}): Promise<Response> {
  const target = await assertPublicUrl(raw, true);
  const response = await fetch(target, { ...init, redirect: 'manual' });
  if (response.status >= 300 && response.status < 400) throw new RestrictedUrlError('接口地址不能跳转');
  return response;
}

export async function fetchPublic(raw: string, init: RequestInit = {}, httpsOnly = false): Promise<Response> {
  let current = await assertPublicUrl(raw, httpsOnly);
  for (let hop = 0; hop < MAX_REDIRECTS; hop += 1) {
    const response = await fetch(current, { ...init, redirect: 'manual' });
    if (![301, 302, 303, 307, 308].includes(response.status)) return response;
    const location = response.headers.get('location');
    if (!location) throw new RestrictedUrlError('地址跳转无效');
    current = await assertPublicUrl(new URL(location, current).toString(), httpsOnly);
  }
  throw new RestrictedUrlError('地址跳转过多');
}

export function topicLooksLikeUrl(topic: string): boolean {
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(topic) || /https?:\/\//i.test(topic) || /aHR0c(?:Dov|HM6)/.test(topic)) return true;
  const pieces = topic.match(/[A-Za-z0-9+/_-]{16,}/g) ?? [];
  return pieces.some((piece) => {
    try {
      const normalized = piece.replaceAll('-', '+').replaceAll('_', '/');
      const binary = atob(normalized.padEnd(Math.ceil(normalized.length / 4) * 4, '='));
      return /https?:\/\//i.test(binary);
    } catch {
      return false;
    }
  });
}

export function clientSource(forwardedFor: string | undefined, realIp: string | undefined): string {
  const candidates = [...(forwardedFor ?? '').split(','), realIp ?? ''].map((item) => item.trim()).filter(Boolean);
  for (const candidate of candidates) {
    const host = candidate.replace(/^\[|\]$/g, '');
    if (isIP(host) && !isRestrictedAddress(host)) return host;
  }
  return 'local';
}

export function loginLockActive(lockedUntil: string | null | undefined, nowMs: number): boolean {
  return Boolean(lockedUntil && Date.parse(lockedUntil) > nowMs);
}

export function nextLoginFailures(previous: { failures: number; windowStartedAt: string } | null, nowMs: number) {
  if (!previous || nowMs - Date.parse(previous.windowStartedAt) > LOGIN_LOCK_MS) {
    return { failures: 1, windowStartedAt: new Date(nowMs).toISOString(), lockedUntil: null as string | null };
  }
  const failures = previous.failures + 1;
  return {
    failures,
    windowStartedAt: previous.windowStartedAt,
    lockedUntil: failures >= LOGIN_FAILURE_LIMIT ? new Date(nowMs + LOGIN_LOCK_MS).toISOString() : null,
  };
}
