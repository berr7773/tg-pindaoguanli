import type { CSSProperties } from 'react';
import type { UiTheme } from './types';

export type { UiTheme };

export const defaultUiTheme: UiTheme = {
  sidebarBg: '#ffffff',
  sidebarText: '#596579',
  sidebarAccent: '#246bfe',
};

export const uiThemePresets: Array<{ name: string; theme: UiTheme }> = [
  { name: '默认浅色', theme: defaultUiTheme },
  { name: '深色侧栏', theme: { sidebarBg: '#171b22', sidebarText: '#c5cdd8', sidebarAccent: '#6b93ff' } },
  { name: '靛青', theme: { sidebarBg: '#12203c', sidebarText: '#d7e4ff', sidebarAccent: '#7eb0ff' } },
  { name: '松绿', theme: { sidebarBg: '#14342d', sidebarText: '#d4ece4', sidebarAccent: '#3dcea0' } },
];

const hexPattern = /^#([0-9a-f]{6})$/i;

export function normalizeHex(value: string | undefined, fallback: string) {
  const hex = value?.trim();
  return hex && hexPattern.test(hex) ? hex.toLowerCase() : fallback;
}

function parseHex(hex: string): [number, number, number] | null {
  const match = hexPattern.exec(hex.trim());
  if (!match) return null;
  const n = Number.parseInt(match[1], 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function mix(from: string, to: string, amount: number) {
  const a = parseHex(from);
  const b = parseHex(to);
  if (!a || !b) return from;
  const t = Math.min(1, Math.max(0, amount));
  const channel = (index: number) => Math.round(a[index] * (1 - t) + b[index] * t);
  return `#${[channel(0), channel(1), channel(2)].map((value) => value.toString(16).padStart(2, '0')).join('')}`;
}

export function luminance(hex: string) {
  const rgb = parseHex(hex);
  if (!rgb) return 1;
  const [red, green, blue] = rgb.map((value) => {
    const channel = value / 255;
    return channel <= 0.03928 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
}

export function sidebarCssVars(theme: UiTheme): CSSProperties {
  const bg = normalizeHex(theme.sidebarBg, defaultUiTheme.sidebarBg);
  const text = normalizeHex(theme.sidebarText, defaultUiTheme.sidebarText);
  const accent = normalizeHex(theme.sidebarAccent, defaultUiTheme.sidebarAccent);
  const dark = luminance(bg) < 0.45;
  return {
    '--sidebar-bg': bg,
    '--sidebar-text': text,
    '--sidebar-accent': accent,
    '--sidebar-muted': mix(text, bg, 0.38),
    '--sidebar-border': dark ? mix('#ffffff', bg, 0.86) : '#edf0f5',
    '--sidebar-hover': mix(accent, bg, dark ? 0.78 : 0.9),
  } as CSSProperties;
}
