import { hasLargeCost, summarizeExpenses } from '../../../contracts/ledger-budget';
import { BudgetCurrency, TripPocket, useTripBudget } from '../components/journey/TripBudget';
import { useMemo, useState } from 'react';
import {
  CalendarDays,
  ChevronDown,
  ChevronRight,
  MapPin,
  X,
  Castle,
  Utensils,
  ShoppingBag,
  Bath,
  Camera,
  Wallet,
  CircleCheck,
  CircleAlert,
  CircleDashed,
} from 'lucide-react';
import { ReceiptPhotoModal, usePhotoSelection } from '../components/ReceiptPhotoModal';
import { VisualIcon } from '../components/VisualIcon';
import { DashboardWeatherChip } from '../components/DashboardWeatherChip';
import { itineraryMapQuery, isMapStop } from '../lib/journeyTools';
import { GlassCard, Reveal, TickerMoney } from '../components/ui';
import { AnimatedCircularProgressBar } from '../components/ui/animated-circular-progress-bar';
import { formatCurrencyAmount } from '../lib/currency';
import {
  categoryById,
  displayStore,
  getItinerary,
  getPersons,
  isPendingReceipt,
  mapsUrl,
  openMapExternal,
  safeExternalUrl,
  safePhotoUrl,
  getReceiptHkdAmount,
} from '../lib/domain';
import { isExpenseReceipt, isRepayment } from '../../../contracts/settlement';
import { activeTrip, scopedReceiptsForTrip } from '../domain/trip/normalize';
import type { AppState, ItinerarySpot, Receipt, TabId } from '../lib/types';
import { JourneyOverview } from '../components/journey/JourneyOverview';
import type { PlannerView } from '../components/journey/JourneyPlanner';

function chineseDateLabel(date: string) {
  const parsed = new Date(`${date}T00:00:00`);
  if (Number.isNaN(parsed.getTime())) return date;
  const weekday = ['日', '一', '二', '三', '四', '五', '六'][parsed.getDay()];
  return `${parsed.getFullYear()}年${parsed.getMonth() + 1}月${parsed.getDate()}日（${weekday}）`;
}

// 根據景點屬性或名字，智能配對和風 icon 及顏色
function getSpotIconDetails(type: string, name: string) {
  const t = type.toLowerCase();
  const n = name.toLowerCase();
  if (t === 'food' || n.includes('lunch') || n.includes('dinner') || n.includes('eat') || n.includes('hitsumabushi') || n.includes('restaurant')) {
    return {
      bgClass: 'washi-icon-red',
      icon: <Utensils size={18} className="text-white" />
    };
  }
  if (t === 'shopping' || n.includes('shop') || n.includes('market') || n.includes('osu') || n.includes('souvenir')) {
    return {
      bgClass: 'washi-icon-blue',
      icon: <ShoppingBag size={18} className="text-white" />
    };
  }
  if (t === 'onsen' || n.includes('onsen') || n.includes('spa') || n.includes('bath') || n.includes('hot spring') || n.includes('relax')) {
    return {
      bgClass: 'washi-icon-blue',
      icon: <Bath size={18} className="text-white" />
    };
  }
  if (n.includes('castle') || n.includes('temple') || n.includes('shrine') || t === 'sightseeing' || n.includes('landmark')) {
    return {
      bgClass: 'washi-icon-blue',
      icon: <Castle size={18} className="text-white" />
    };
  }
  return {
    bgClass: 'washi-icon-blue',
    icon: <MapPin size={18} className="text-white" />
  };
}

export function Dashboard({
  state,
  setState,
  updateState,
  onOpen,
  onTab,
  onPlanner,
  selectedDate,
  onSelectDate,
  onManual,
}: {
  state: AppState;
  setState: React.Dispatch<React.SetStateAction<AppState>>;
  updateState: (patch: Partial<AppState>) => void;
  onOpen: (receipt: Receipt) => void;
  onTab: (tab: TabId) => void;
  selectedDate?: string;
  onSelectDate: (date: string) => void;
  onPlanner?: (view: PlannerView) => void;
  onManual: () => void;
}) {
  const [sheet, setSheet] = useState<{ kind: 'day-receipts' } | { kind: 'spot'; spot: ItinerarySpot } | null>(null);
  const trip = activeTrip(state);
  const itinerary = useMemo(() => getItinerary(state), [state]);
  const tripReceipts = useMemo(() => scopedReceiptsForTrip(state, trip), [state, trip]);
  const { viewPhoto, setViewPhoto } = usePhotoSelection(tripReceipts);
  const model = useTripBudget(state, tripReceipts, itinerary);
  const { today, currency, primary: resolvedTripCurrency, budget } = model;
  const other = currency === 'HKD' ? resolvedTripCurrency : 'HKD';
  const todayReceipts = tripReceipts.filter(r => r.date === today && isExpenseReceipt(r));
  // This filter is for the daily breakdown only. The allowance always includes
  // transport, accommodation and flights, even when the charts hide them.
  const dailyIncludeFL = !!state.statsIncludeTransportLodging;
  const dailyReceipts = todayReceipts.filter(r => dailyIncludeFL || !hasLargeCost(r));
  const daily = summarizeExpenses(dailyReceipts, state, currency);
  const secondary = currency !== other ? summarizeExpenses(dailyReceipts, state, other) : null;
  const day = itinerary.find(d => d.date === today);
  const daySpots = (day?.spots || []).slice(0, 4);
  const recentReceipts = tripReceipts.slice().sort((a, b) => ((b.date || '') + ' ' + (b.time || '')).localeCompare((a.date || '') + ' ' + (a.time || '')));
  const todayPhaseLabel = budget.phase === 'before' ? '準備階段' : budget.phase === 'after' ? '旅程外' : '';
  const displayDayDate = today;
  const todaySpendPrimary = daily.unpriced ? '—' : formatCurrencyAmount(daily.total, currency);
  const todaySpendSecondary = secondary && !secondary.unpriced ? formatCurrencyAmount(secondary.total, other) : '';
  const todayBudgetPct = budget.allowance > 0 ? budget.todaySpent / budget.allowance * 100 : null;
  const todayBudgetPctCapped = Math.min(100, Math.max(0, Math.round(todayBudgetPct || 0)));
  const todayTone = !budget.enabled || budget.phase !== 'during' ? 'idle' : budget.dayOver ? 'over'
    : (todayBudgetPct || 0) >= 80 ? 'near' : 'ok';
  const idleLabel = budget.unavailable ? '暫未能換算' : !budget.enabled ? '未設定每日預算'
    : budget.phase === 'before' ? '旅程尚未開始' : budget.phase === 'after' ? '旅程已結束' : '未設定旅程日期';
  const todayToneColor = { idle: 'var(--theme-muted)', ok: 'var(--theme-status-success)', near: 'var(--theme-status-warning)', over: 'var(--theme-status-danger)' }[todayTone];

  const displaySpots: ItinerarySpot[] = daySpots.length > 0 ? daySpots : [];

  // Spot↔receipt matching: exact normalized name wins first, then a bidirectional
  // substring match that requires the shorter side to be >= 2 chars. Each receipt is
  // claimed by at most one spot so one receipt cannot light up multiple rows.
  const spotMatchedReceipt = useMemo(() => {
    const normalizeName = (value: string) => value.trim().toLowerCase().replace(/\s+/g, ' ');
    const usedReceiptIds = new Set<string>();
    const matches = new Map<string, Receipt>();
    const candidates = todayReceipts.filter((r) => normalizeName(displayStore(r)));
    const spotEntries = displaySpots.map((spot, idx) => ({
      key: spot.id || spot.spotId || `${today}_${spot.time || 'time'}_${spot.name || idx}_${idx}`,
      name: normalizeName(spot.name),
    }));

    // Pass 1: exact normalized equality, in spot order.
    for (const entry of spotEntries) {
      if (!entry.name) continue;
      const exact = candidates.find((r) => !usedReceiptIds.has(r.id) && normalizeName(displayStore(r)) === entry.name);
      if (exact) {
        usedReceiptIds.add(exact.id);
        matches.set(entry.key, exact);
      }
    }
    // Pass 2: fuzzy contains, longer side must contain the shorter (>= 2 chars).
    for (const entry of spotEntries) {
      if (!entry.name || matches.has(entry.key)) continue;
      const fuzzy = candidates.find((r) => {
        if (usedReceiptIds.has(r.id)) return false;
        const store = normalizeName(displayStore(r));
        const [longer, shorter] = store.length >= entry.name.length
          ? [store, entry.name]
          : [entry.name, store];
        return shorter.length >= 2 && longer.includes(shorter);
      });
      if (fuzzy) {
        usedReceiptIds.add(fuzzy.id);
        matches.set(entry.key, fuzzy);
      }
    }
    return matches;
  }, [displaySpots, todayReceipts, today]);

  return (
    <section className="japanese-washi-bg w-full min-h-screen px-4 pb-28 pt-6 relative overflow-y-auto" aria-label="旅程總覽">
      {/* 和風櫻花與日出背景圖案 */}
      <div className="japanese-sun-decor" />
      <div className="japanese-sakura-decor" />

      {/* 1. Header 標題與日曆按鈕 */}
      <JourneyOverview selectedDate={selectedDate} onSelectDate={onSelectDate} state={state} onTab={onTab} onPlanner={onPlanner}
        budget={<TripPocket state={state} model={model} setState={setState} updateState={updateState}
          onManual={onManual} onStats={() => onTab('stats')} />} />

      <div className="stack w-full relative z-10 preview-dashboard-grid">
      {/* 2.5 今日開支獨立 Washi 卡片 */}
      <Reveal className="dashboard-reveal" delay={0.04}>
      <GlassCard as="div" className="washi-today-stats-card dashboard-magic-today preview-dashboard-today relative overflow-hidden z-10">
        <div className="preview-dashboard-today-head">
          <h3>今日狀態</h3>
          <span><CalendarDays size={18} /> {chineseDateLabel(displayDayDate)}{todayPhaseLabel ? `（${todayPhaseLabel}）` : ''}</span>
          <BudgetCurrency model={model} updateState={updateState} className="preview-dashboard-today-currency" />
          <DashboardWeatherChip state={state} variant="mini" />
        </div>
        <div className={`preview-dashboard-today-chart today-meter is-${todayTone}`} aria-label="每日預算使用率">
          <AnimatedCircularProgressBar
            value={todayBudgetPctCapped}
            gaugePrimaryColor={todayToneColor}
            gaugeSecondaryColor="color-mix(in srgb, var(--theme-text) 10%, transparent)"
            className="size-full"
          >
            <div className="preview-dashboard-today-chart-copy">
              <strong><TickerMoney text={todayBudgetPct == null || todayTone === 'idle' ? '—' : Math.round(todayBudgetPct) + '%'} /></strong>
              <span>全日已用</span>
            </div>
          </AnimatedCircularProgressBar>
          <div className="preview-dashboard-today-chart-text">
            <span>今日支出</span>
            <strong><TickerMoney text={todaySpendPrimary} /></strong>
            <small>{todaySpendSecondary && '≈ ' + todaySpendSecondary + ' · '}已記 {dailyReceipts.length} 筆{dailyIncludeFL ? '' : '（未含機票/住宿/交通）'}</small>
          </div>
        </div>
        <div className={`today-verdict is-${todayTone}`} role="status">
          {todayTone === 'over' ? <CircleAlert size={22} aria-hidden="true" /> : todayTone === 'idle' ? <CircleDashed size={22} aria-hidden="true" /> : <CircleCheck size={22} aria-hidden="true" />}
          <div>
            <strong>
              {todayTone === 'idle' ? idleLabel
                : todayTone === 'over' ? '今日已超出 ' + formatCurrencyAmount(budget.dayOver, currency)
                : '今日仲可以用 ' + formatCurrencyAmount(budget.available, currency)}
            </strong>
            <small>
              {todayTone === 'idle' ? (budget.unavailable ? '請檢查匯率。' : !budget.enabled ? '設定總預算即可查看每日預算。' : '每日額度只適用於旅程期間。')
                : '全日額度 ' + formatCurrencyAmount(budget.allowance, currency) + '（包括交通及住宿）' + (todayTone === 'near' ? ' · 接近上限' : '')}
            </small>
          </div>
        </div>
      </GlassCard>
      </Reveal>

      {/* 3. Today 行程時間軸 */}
      <Reveal className="dashboard-reveal" delay={0.08}>
      <GlassCard as="div" className="today-itinerary-card dashboard-compact-itinerary washi-timeline-container p-6 rounded-[28px] bg-white/50 backdrop-blur-md border border-white/60 shadow-sm mb-6 z-10">
        <div className="flex justify-between items-center mb-4">
          <div className="flex flex-col">
            <span className="text-[11px] font-bold text-[#8C7864] uppercase tracking-wider">行程摘要</span>
            <h3 className="text-lg font-bold text-slate-800 mt-0.5">今日行程</h3>
          </div>
          <DashboardWeatherChip state={state} variant="badge" />
        </div>

        <div className="dashboard-compact-itinerary-list">
          {displaySpots.length === 0 && (
            <div className="text-center py-8 text-slate-400">
              <MapPin size={24} className="mx-auto mb-2 opacity-50" />
              <p className="text-sm font-medium">今日未有行程安排</p>
              <p className="text-xs mt-1">可喺「行程」或「設定」新增行程</p>
            </div>
          )}
          {displaySpots.map((spot, idx) => {
            const details = getSpotIconDetails(spot.type, spot.name);
            const spotKey = spot.id || spot.spotId || `${today}_${spot.time || 'time'}_${spot.name || idx}_${idx}`;
            const matchedReceipt = spotMatchedReceipt.get(spotKey);
            const spotMeta = [spot.note, spot.address].filter(Boolean).join(' · ');
            const typeLabel = spot.type === 'sightseeing' ? '景點' : categoryById(spot.type || 'other').name;
            return (
              <article
                key={spotKey}
                className="dashboard-compact-itinerary-row"
                onClick={() => setSheet({ kind: 'spot', spot })}
                title="點擊查看行程詳情"
              >
                <time>{spot.time || '--:--'}</time>
                <div className={`dashboard-compact-itinerary-icon ${details.bgClass}`}>
                  {details.icon}
                </div>
                <button
                  type="button"
                  className="dashboard-compact-itinerary-main border-none bg-transparent p-0 m-0 text-left cursor-pointer"
                  onClick={(e) => {
                    e.stopPropagation();
                    setSheet({ kind: 'spot', spot });
                  }}
                  aria-label={`查看 ${spot.name} 行程詳情`}
                >
                  <strong>{spot.name}</strong>
                  {spotMeta && <span>{spotMeta}</span>}
                  <small>{typeLabel}{day?.city || day?.region ? ` · ${day?.city || day?.region}` : ''}</small>
                </button>
                <div className="dashboard-compact-itinerary-actions">
                  {isMapStop(spot) && <button
                    type="button"
                    aria-label={`開啟 ${spot.name} 地圖`}
                    title="開啟 Google Map"
                    onClick={(e) => {
                      e.stopPropagation();
                      openMapExternal(spot.mapUrl, itineraryMapQuery(spot, day));
                    }}
                  >
                    <MapPin size={14} /> 地圖
                  </button>}
                  {matchedReceipt ? (
                    <button
                      type="button"
                      aria-label={`查看 ${displayStore(matchedReceipt)} 收據`}
                      onClick={(e) => {
                        e.stopPropagation();
                        onOpen(matchedReceipt);
                      }}
                    >
                      {formatCurrencyAmount(matchedReceipt.total, matchedReceipt.currency || matchedReceipt.originalCurrency || resolvedTripCurrency)}
                    </button>
                  ) : null}
                </div>
              </article>
            );
          })}
        </div>

        {/* 展開全部按鈕 */}
        <button
          className="compact-touch-action w-full text-center text-xs font-bold text-[#8C7864] flex items-center justify-center gap-1 mt-4 hover:text-slate-800 active:scale-95 transition-all border-none bg-transparent focus:outline-none"
          type="button"
          onClick={() => onTab('timeline')}
        >
          <span>查看完整行程</span>
          <ChevronDown size={14} />
        </button>
      </GlassCard>
      </Reveal>

      {/* 4. 最近花費 */}
      <Reveal className="dashboard-reveal" delay={0.12}>
      <GlassCard as="div" className="washi-recent-card dashboard-magic-records dashboard-compact-recent p-6 rounded-[28px] bg-white/50 backdrop-blur-md border border-white/60 shadow-sm mb-6 z-10">
        <div className="flex justify-between items-center mb-3">
          <h3 className="text-lg font-bold text-slate-800">最近花費</h3>
          <button
            className="compact-touch-action text-xs font-bold text-[#D94132] hover:underline border-none bg-transparent focus:outline-none"
            type="button"
            onClick={() => onTab('history')}
          >
            全部
          </button>
        </div>

        <div className="dashboard-compact-recent-list">
          {recentReceipts.length ? recentReceipts.slice(0, 6).map((r) => {
            const hasPhoto = r.supabasePhotoPath || safePhotoUrl(r.photoUrl, r.photoThumb);
            return (
              <article
                key={r.id}
                className="dashboard-compact-recent-row"
                onClick={() => onOpen(r)}
              >
                <VisualIcon id={r.category as any} size="sm" className="dashboard-compact-recent-icon" />
                <button
                  type="button"
                  className="dashboard-compact-recent-main border-none bg-transparent p-0 m-0 text-left cursor-pointer"
                  onClick={(e) => {
                    e.stopPropagation();
                    onOpen(r);
                  }}
                  aria-label={`查看 ${displayStore(r)} 收據`}
                >
                  <strong>{isRepayment(r) ? "還款 · " : isPendingReceipt(r) ? "待確認 · " : ""}{displayStore(r)}</strong>
                  <span>{categoryById(r.category).name} · {(r.date || '').split('-').slice(1).join('/')}</span>
                </button>
                {hasPhoto && (
                  <button
                    type="button"
                    className="dashboard-compact-recent-photo border-none p-0 cursor-pointer"
                    aria-label={`查看 ${displayStore(r)} 收據相片`}
                    onClick={(e) => {
                      e.stopPropagation();
                      setViewPhoto(r);
                    }}
                  >
                    <Camera size={13} />
                  </button>
                )}
                <div className="dashboard-compact-recent-amount">
                  <strong>{formatCurrencyAmount(Number(r.total) || 0, r.currency || r.originalCurrency || resolvedTripCurrency)}</strong>
                  <span>{formatCurrencyAmount(getReceiptHkdAmount(r, state), 'HKD')}</span>
                </div>
              </article>
            );
          }) : (
            <p className="text-center text-xs text-slate-400 py-6">暫時未有支出紀錄。</p>
          )}
        </div>


      </GlassCard>
      </Reveal>

      </div>

      {/* 行程彈窗 Sheet */}
      {sheet && (
        <div className="modal-backdrop" role="presentation" onClick={() => setSheet(null)} style={{ zIndex: 99999 }}>
          <section
            className="modal dashboard-sheet bg-white rounded-3xl p-6 shadow-2xl max-w-[340px] w-full animate-fade-in"
            role="dialog"
            aria-modal="true"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex justify-between items-center mb-4 border-b border-slate-100 pb-3">
              <h2 className="text-lg font-bold text-slate-800">
                {sheet.kind === 'spot' ? '行程詳情' : '今日紀錄'}
              </h2>
              <button
                className="w-8 h-8 rounded-full bg-slate-100 flex items-center justify-center text-slate-500"
                type="button"
                aria-label="關閉"
                onClick={() => setSheet(null)}
              >
                <X size={16} />
              </button>
            </div>
            {sheet.kind === 'spot' ? (
              <div className="flex flex-col gap-4">
                <div className="flex items-center gap-3">
                  <div className="w-12 h-12 rounded-full bg-amber-50 flex items-center justify-center text-[#D4A359]">
                    <MapPin size={24} />
                  </div>
                  <div className="flex flex-col">
                    <p className="text-xs font-semibold text-slate-400">{sheet.spot.time || '未設定時間'}</p>
                    <h3 className="text-base font-bold text-slate-800">{sheet.spot.name}</h3>
                  </div>
                </div>
                {sheet.spot.note && (
                  <p className="text-sm text-slate-600 bg-slate-50 p-3 rounded-xl border border-slate-100">
                    {sheet.spot.note}
                  </p>
                )}
                {sheet.spot.address && (
                  <p className="text-xs text-slate-400">
                    地址：{sheet.spot.address}
                  </p>
                )}
                <div className="flex gap-2 mt-2">
                  {isMapStop(sheet.spot) && <button
                    className="flex-1 bg-slate-100 text-slate-700 font-bold py-2.5 rounded-xl text-xs text-center border border-slate-200/50 hover:bg-slate-200/50 transition-all"
                    type="button"
                    onClick={() => openMapExternal(sheet.spot.mapUrl, itineraryMapQuery(sheet.spot, day))}
                  >
                    開地圖
                  </button>}
                  <button
                    className="flex-1 bg-[#D94132] text-white font-bold py-2.5 rounded-xl text-xs hover:bg-red-700 transition-all"
                    type="button"
                    onClick={() => { setSheet(null); onTab('timeline'); }}
                  >
                    去 Timeline 編輯
                  </button>
                </div>
              </div>
            ) : null}
          </section>
        </div>
      )}
      {/* 收據圖片大圖 Lightbox 彈窗 */}
      {viewPhoto && <ReceiptPhotoModal receipt={viewPhoto} onClose={() => setViewPhoto(null)} />}
    </section>
  );
}

// 供 History.tsx 同 Timeline.tsx 共用導入的 ReceiptRow 元件 (在 Phase 27 已經 100% 修復收據圖片點擊預覽與排版擠壓)
export function ReceiptRow({
  state,
  receipt,
  onOpen,
  onViewPhoto
}: {
  state: AppState;
  receipt: Receipt;
  onOpen: (receipt: Receipt) => void;
  onViewPhoto?: (receipt: Receipt) => void
}) {
  const cat = categoryById(receipt.category);
  const persons = getPersons(state);
  const person = persons.find((p) => p.id === (receipt.personId || persons[0].id)) || persons[0];
  const beneficiary = !isRepayment(receipt) && receipt.splitMode === 'private' && receipt.beneficiaryId && receipt.beneficiaryId !== receipt.personId
    ? persons.find((p) => p.id === receipt.beneficiaryId)
    : null;
  const hasPhoto = receipt.supabasePhotoPath || safePhotoUrl(receipt.photoUrl, receipt.photoThumb);
  const mapLabel = receipt.address || receipt.regionSnapshot || receipt.region || displayStore(receipt);
  const mapHref = (receipt.mapUrl || receipt.address)
    ? safeExternalUrl(receipt.mapUrl, mapsUrl(displayStore(receipt), receipt.address || receipt.regionSnapshot || receipt.region))
    : '';

  return (
    <div
      className="receipt-row flex items-center justify-between p-4 bg-white border border-slate-100 rounded-2xl mb-3 shadow-sm hover:translate-y-[-1px] transition-all cursor-pointer"
      onClick={() => onOpen(receipt)}
    >
      <div className="flex items-center gap-3 min-w-0 flex-1">
        <VisualIcon id={receipt.category as any} size="md" className="shrink-0" />
        <span className="receipt-main min-w-0 flex-1 flex flex-col justify-center gap-0.5">
          <strong className="flex items-center gap-1.5 min-w-0 text-slate-800 font-bold text-[14px] leading-snug">
            <span className="flex items-center gap-1 min-w-0 flex-1 flex-wrap">
              {isRepayment(receipt) && <span className="pill">還款 · 不計開支</span>}
              {isPendingReceipt(receipt) && <span className="text-[11px] bg-amber-100 text-amber-800 font-bold px-1.5 py-0.5 rounded-md shrink-0">⏳ 待確認</span>}
              {beneficiary && <span className="text-[11px] bg-pink-100 text-pink-800 font-bold px-1.5 py-0.5 rounded-md shrink-0">代付</span>}
              <button type="button" className="line-clamp-2 break-all whitespace-normal text-left bg-transparent border-none p-0" aria-label={`開啟紀錄：${displayStore(receipt)}`}>{displayStore(receipt)}</button>
            </span>
            {hasPhoto && onViewPhoto && (
              <button
                type="button"
                aria-label={`查看 ${displayStore(receipt)} 收據相片`}
                className="flex-shrink-0 flex items-center text-[#D94132]"
                onClick={(e) => { e.preventDefault(); e.stopPropagation(); onViewPhoto(receipt); }}
                style={{ cursor: 'pointer', background: 'none', border: 'none', padding: 0 }}
              >
                <Camera size={14} className="w-4 h-4 text-[#D94132]" />
              </button>
            )}
          </strong>
          <small className="text-slate-400 text-xs font-medium line-clamp-2 block mt-0.5 leading-tight whitespace-normal">
            {[receipt.time, cat.name, person.name, receipt.bookingRef ? `編號 ${receipt.bookingRef}` : ''].filter(Boolean).join(' · ')}
          </small>
          {mapHref && (
            <a
              className="inline-flex w-fit items-center gap-1 text-[11px] font-bold text-[#18395C] hover:underline"
              href={mapHref}
              target="_blank"
              rel="noopener noreferrer"
              aria-label={`地圖：${mapLabel}`}
              onClick={(e) => e.stopPropagation()}
            >
              <MapPin size={12} /> 地圖：{mapLabel}
            </a>
          )}
        </span>
      </div>
      <span className="amount flex flex-col items-end shrink-0">
        <strong className="text-[15px] font-extrabold text-slate-900">{formatCurrencyAmount(receipt.total, receipt.currency || receipt.originalCurrency || state.tripCurrency)}</strong>
        <small className="text-[11px] text-slate-400">{formatCurrencyAmount(getReceiptHkdAmount(receipt, state), 'HKD')}</small>
      </span>
    </div>
  );
}
