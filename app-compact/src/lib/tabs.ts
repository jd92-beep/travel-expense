import type { TabId } from './types';

export const TAB_MANIFEST: Array<{ id: TabId; label: string }> = [
  { id: 'dashboard', label: '主頁' },
  { id: 'timeline', label: '行程' },
  { id: 'history', label: '紀錄' },
  { id: 'scan', label: '記帳' },
  { id: 'weather', label: '天氣' },
  { id: 'stats', label: '統計' },
  { id: 'settings', label: '設定' },
];

const dockOrder: readonly TabId[] = TAB_MANIFEST.map((tab) => tab.id);

export function tabDirection(current: TabId, next: TabId) {
  return Math.sign(dockOrder.indexOf(next) - dockOrder.indexOf(current));
}
