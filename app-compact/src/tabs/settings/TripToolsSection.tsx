import { useState } from 'react';
import { BedDouble, CalendarDays, Cloud, Smartphone, AlertCircle, Compass, Download, Gamepad2, ListChecks, MapPin, Plane, Settings as SettingsIcon, Upload } from 'lucide-react';
import { AccordionCard } from '../../components/AccordionCard';
import { activeTrip } from '../../domain/trip/normalize';
import { downloadJson, getItinerary, getScheduleSpots } from '../../lib/domain';
import { downloadJourneyFile, itineraryCalendar } from '../../lib/journeyTools';
import { exportFilename, portableTripBackup } from '../../lib/tripExport';
import type { SyncEngineState } from '../../lib/types';
import type { PlannerView } from '../../components/journey/JourneyPlanner';
import { type SettingsContext } from './shared';

const SHORTCUTS: Array<{ id: PlannerView; label: string; icon: typeof Plane }> = [
  { id: 'flights', label: '航班', icon: Plane },
  { id: 'stays', label: '住宿', icon: BedDouble },
  { id: 'checklist', label: '清單', icon: ListChecks },
  { id: 'play', label: '小遊戲', icon: Gamepad2 },
  { id: 'route', label: '地圖', icon: MapPin },
];

export function TripToolsSection({
  ctx,
  syncState,
  notionMirrorReady,
  openSettingsPanel,
  onOpenPlannerView,
}: {
  ctx: SettingsContext;
  syncState?: SyncEngineState;
  notionMirrorReady: boolean;
  openSettingsPanel: (id: string) => void;
  onOpenPlannerView?: (view: PlannerView) => void;
}) {
  const { state, currentTrip } = ctx;
  const [notice, setNotice] = useState('');
  const trip = activeTrip(state);
  const local = !ctx.cloudSyncAvailable && !notionMirrorReady;
  const failed = syncState?.failedCount || state.syncQueue?.filter(x => x.status === 'failed' || x.status === 'error').length || 0;
  const error = !!failed || syncState?.status === 'error';
  const waiting = syncState?.pendingCount || 0;
  const syncText = error ? '同步有未完成項目，請查看資料管理'
    : local ? '目前只保存在本機'
    : syncState?.status === 'pushing' || syncState?.status === 'pulling' ? '正在同步…'
    : syncState?.status === 'offline' ? '離線，暫停同步'
    : waiting ? `${waiting} 項等待同步`
    : !state.autoSync ? '自動同步已關閉'
    : syncState?.lastSyncedAt ? `上次同步 ${new Date(syncState.lastSyncedAt).toLocaleString('zh-HK')}`
    : '尚未確認雲端同步';

  return (
    <AccordionCard
      id="settings-trip-tools"
      eyebrow="常用"
      title="旅程工具"
      icon={<Compass />}
      defaultOpen={true}
      meta={<span className="pill">{currentTrip.name}</span>}
    >
      <p className="muted">快速開啟航班、住宿、行李清單、小遊戲，或匯出目前旅程日曆同備份。</p>
      <button type="button" className="planner-sync-status settings-trip-tools-sync"
        data-tone={error ? 'danger' : local ? 'neutral' : 'cloud'} onClick={() => openSettingsPanel('settings-data')}>
        {error ? <AlertCircle size={20} /> : local ? <Smartphone size={20} /> : <Cloud size={20} />}
        <span>
          {syncText}
          <small>{local ? '換機前，請到資料管理另存備份' : '查看同步與資料管理'}</small>
        </span>
      </button>
      {onOpenPlannerView && (
        <nav className="settings-trip-tools-shortcuts" aria-label="旅程工具捷徑">
          {SHORTCUTS.map((item) => (
            <button type="button" key={item.id} onClick={() => onOpenPlannerView(item.id)}>
              <item.icon size={20} />
              <span>{item.label}</span>
            </button>
          ))}
        </nav>
      )}
      <div className="settings-trip-tools-grid">
        <button
          type="button"
          aria-label="匯出日曆"
          onClick={() => {
            try {
              const days = getItinerary(state);
              downloadJourneyFile(
                itineraryCalendar(trip.name, days.map((day) => ({ ...day, spots: getScheduleSpots(state, day, []) }))),
                `${exportFilename(trip.name)}-行程.ics`,
                'text/calendar;charset=utf-8',
              );
              setNotice('已下載，可匯入 Apple 或 Google 日曆。');
            } catch (error) {
              setNotice(error instanceof Error ? error.message : '未能匯出日曆。');
            }
          }}
        >
          <CalendarDays size={19} />
          <span>匯出至日曆<small>Apple / Google · ICS</small></span>
        </button>
        <button
          type="button"
          onClick={() => {
            try {
              downloadJson(`${exportFilename(trip.name)}-backup.json`, portableTripBackup(state, trip));
              setNotice('已匯出目前旅程備份；裝置清單請另行匯出。');
            } catch {
              setNotice('未能下載備份，請到資料管理再試。');
            }
          }}
        >
          <Download size={19} />
          <span>匯出旅程備份<small>目前旅程 · JSON</small></span>
        </button>
        <button type="button" onClick={() => openSettingsPanel('settings-trip-update')}>
          <Upload size={19} />
          <span>匯入行程<small>先預覽，再確認</small></span>
        </button>
        <button type="button" onClick={() => openSettingsPanel('settings-data')}>
          <Upload size={19} />
          <span>還原備份<small>開啟資料管理</small></span>
        </button>
        <button type="button" onClick={() => openSettingsPanel('settings-trip')}>
          <SettingsIcon size={19} />
          <span>旅程資料<small>日期、旅伴與預算</small></span>
        </button>
      </div>
      {notice && <p className="journey-feedback" role="status">{notice}</p>}
    </AccordionCard>
  );
}
