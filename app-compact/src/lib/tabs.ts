import type { TabId } from './types';

export const TAB_MANIFEST: Array<{ id: TabId; label: string }> = [
  { id: 'dashboard', label: '主頁' },
  { id: 'history', label: '紀錄' },
  { id: 'timeline', label: '行程' },
  { id: 'scan', label: '記帳' },
  { id: 'weather', label: '天氣' },
  { id: 'stats', label: '統計' },
  { id: 'settings', label: '設定' },
];

export const MOBILE_PRIMARY_TABS = ['dashboard', 'timeline', 'scan', 'history'] as const;
export const MORE_TABS = ['weather', 'stats', 'settings'] as const;
const dockOrder: readonly TabId[] = [...MOBILE_PRIMARY_TABS, ...MORE_TABS];

export function tabDirection(current: TabId, next: TabId) {
  return Math.sign(dockOrder.indexOf(next) - dockOrder.indexOf(current));
}
