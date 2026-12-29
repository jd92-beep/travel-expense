import { insertTrip, switchTrip } from '../../../contracts/trip-selection';
import { budgetSnapshot, hasLargeCost, summarizeExpenses } from '../../../contracts/ledger-budget';
import { NewTripWizard } from '../../../contracts/ui/NewTripWizard';
import { SUPPORTED_CURRENCIES } from '../lib/currency';
import { majorUnits, moneyText } from '../../../contracts/ledger-money';
import { useEffect, useMemo, useRef, useState } from 'react';
import { 
  CalendarDays, 
  ChevronDown, 
  ChevronRight, 
  MapPin, 
  Plus, 
  X, 
  Castle, 
  Utensils, 
  ShoppingBag, 
  Bath, 
  Settings as GearIcon, 
  Bell, 
  Compass, 
  BarChart3, 
  MoreHorizontal,
  Camera
} from 'lucide-react';
import { ReceiptPhotoModal, usePhotoSelection } from '../components/ReceiptPhotoModal';
import { VisualIcon } from '../components/VisualIcon';
import { GlassCard, Reveal } from '../components/ui';
import { AnimatedCircularProgressBar } from '../components/ui/animated-circular-progress-bar';
import { 
  categoryById, 
  displayStore, 
  getItinerary, 
  getPersons, 
  isPendingReceipt, 
  mapsUrl,
  openMapExternal, 
  safeExternalUrl,
  receiptTimeZone,
  safePhotoUrl,
  getReceiptHkdAmount,
  getResolvedTripCurrency
} from '../lib/domain';
import { useTripDay } from '../../../contracts/ui/useTripDay';
import { isExpenseReceipt, isRepayment } from '../../../contracts/settlement';
import { activeTrip, createTripProfile, scopedReceiptsForTrip } from '../domain/trip/normalize';
import type { AppState, ItinerarySpot, Receipt, TabId } from '../lib/types';

function displayDateRange(startDate: string, endDate: string) {
  const fmtDate = (date: string) => {
    const parsed = new Date(`${date}T00:00:00`);
    if (Number.isNaN(parsed.getTime())) return date;
    return new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric' }).format(parsed);
  };
  return `${fmtDate(startDate)} – ${fmtDate(endDate)}`;
}

function weekdayLabel(date: string) {
  const parsed = new Date(`${date}T00:00:00`);
  if (Number.isNaN(parsed.getTime())) return date;
  return new Intl.DateTimeFormat('en-US', { weekday: 'short', month: 'short', day: 'numeric' }).format(parsed);
}

function cash(amount: number, currency: string) {
  const prefix = currency === 'JPY' ? '¥' : currency === 'HKD' ? 'HK$ ' : currency === 'KRW' ? '₩' : currency + ' ';
  return prefix + moneyText(amount, currency);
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
  onManual 
}: { 
  state: AppState; 
  setState: React.Dispatch<React.SetStateAction<AppState>>;
  updateState: (patch: Partial<AppState>) => void;
  onOpen: (receipt: Receipt) => void;
  onTab: (tab: TabId) => void;
  onManual: () => void 
}) {
  const [sheet, setSheet] = useState<{ kind: 'day-receipts' } | { kind: 'spot'; spot: ItinerarySpot } | null>(null);
  const [isBudgetSettingsOpen, setIsBudgetSettingsOpen] = useState(false);
  const [isNotificationsOpen, setIsNotificationsOpen] = useState(false);
  
  // Dropdown & Wizard States
  const [isTripDropdownOpen, setIsTripDropdownOpen] = useState(false);
  const [isWizardOpen, setIsWizardOpen] = useState(false);
  const handleSwitchTrip = (tripId: string) => {
    const selection = switchTrip(state, tripId);
    if (selection) updateState(selection);
  };

  const trip = activeTrip(state);
  const itinerary = useMemo(() => getItinerary(state), [state]);
  const tripReceipts = useMemo(() => scopedReceiptsForTrip(state, trip), [state, trip]);
  const { viewPhoto, setViewPhoto } = usePhotoSelection(tripReceipts);
  const today = useTripDay(receiptTimeZone(state, itinerary));

  const resolvedTripCurrency = getResolvedTripCurrency(state, trip);

  const todayReceipts = tripReceipts.filter(r => r.date === today && isExpenseReceipt(r));
  const dailyReceipts = todayReceipts.filter(r => state.statsIncludeTransportLodging || !hasLargeCost(r));
  const home = summarizeExpenses(tripReceipts, state, 'HKD');
  const primary = resolvedTripCurrency === 'HKD' ? home : summarizeExpenses(tripReceipts, state, resolvedTripCurrency);
  const daily = summarizeExpenses(dailyReceipts, state, resolvedTripCurrency);
  const dailyHkd = summarizeExpenses(dailyReceipts, state, 'HKD');
  const budget = budgetSnapshot(home, state, resolvedTripCurrency, { ...trip, itinerary }, today);
  const budgetPct = budget.progress;
  const dailyBudget = budgetSnapshot(primary, state, resolvedTripCurrency, { ...trip, itinerary }, today).daily;
  const focusLabel = budget.over ? '已超出預算' : budget.dayOver ? '超出今日額度'
    : budget.phase === 'during' ? '今日可用' : budget.phase === 'before' ? '出發後每日可用' : '旅程結餘';
  const focusValue = budget.over ? -budget.balance : budget.dayOver || (budget.daysLeft ? budget.available : budget.balance);
  const day = itinerary.find(d => d.date === today);
  const displaySpots: ItinerarySpot[] = (day?.spots || []).slice(0, 4);
  const length = budget.count;
  const recentReceipts = tripReceipts.slice().sort((a, b) => ((b.date || '') + ' ' + (b.time || '')).localeCompare((a.date || '') + ' ' + (a.time || '')));
  const totalAlert = budget.unavailable ? '有金額未能換算，請檢查匯率。' : !budget.enabled ? '設定全程預算即可查看餘額。'
    : budget.over ? '全程已超出預算 ' + cash(-budget.balance, 'HKD')
    : (budget.percent >= 80 ? '全程已用八成或以上，' : '') + '尚餘 ' + cash(budget.balance, 'HKD') + '。';
  return (
    <section className="japanese-washi-bg w-full min-h-screen px-4 pb-28 pt-6 relative overflow-y-auto" aria-label="旅程總覽">
      {/* 和風櫻花與日出背景圖案 */}
      <div className="japanese-sun-decor" />
      <div className="japanese-sakura-decor" />

      {/* 1. Header 標題與日曆按鈕 */}
      <div className="flex justify-between items-start mb-6 z-10 relative">
        <div className="flex flex-col relative z-30">
          <button 
            className="flex items-center gap-1 text-[28px] font-black text-slate-800 tracking-tight font-serif border-none bg-transparent focus:outline-none cursor-pointer min-h-[44px] py-1"
            type="button" 
            aria-expanded={isTripDropdownOpen} onClick={() => setIsTripDropdownOpen(!isTripDropdownOpen)}
          >
            <span>{trip.name}</span>
            <ChevronDown size={22} className="text-slate-500 mt-1" />
          </button>
          <p className="text-xs font-semibold text-slate-500 mt-1">
            {displayDateRange(trip.startDate, trip.endDate)} ({length} days)
          </p>

          {isTripDropdownOpen && (
            <div className="absolute top-12 left-0 w-64 bg-white/95 backdrop-blur-md rounded-2xl border border-white/80 shadow-2xl p-2 z-50 flex flex-col gap-1">
              <div className="px-3 py-1.5 text-[10px] font-bold text-slate-400 uppercase tracking-wider">
                選擇旅程 (Select Trip)
              </div>
              <div className="max-h-48 overflow-y-auto flex flex-col gap-0.5">
                {(state.trips || []).filter((t) => !t.archived).map((t) => {
                  const isActive = t.id === trip.id;
                  return (
                    <button
                      key={t.id}
                      className={`flex items-center justify-between w-full px-3 py-2 rounded-xl text-left transition-all border-none focus:outline-none ${
                        isActive 
                          ? 'bg-[#6D5643]/15 text-[#6D5643] font-bold' 
                          : 'hover:bg-slate-50 text-slate-700 bg-transparent'
                      }`}
                      onClick={() => {
                        setIsTripDropdownOpen(false);
                        handleSwitchTrip(t.id);
                      }}
                    >
                      <div className="flex flex-col min-w-0">
                        <span className="text-sm truncate">{t.name}</span>
                        <span className="text-[10px] text-slate-400 truncate">
                          {t.destinationSummary || '未設定目的地'} ({t.itinerary?.length || 0}天)
                        </span>
                      </div>
                      {isActive && (
                        <div className="w-2 h-2 rounded-full bg-[#D94132] shrink-0 ml-2" />
                      )}
                    </button>
                  );
                })}
              </div>
              <div className="border-t border-slate-100 my-1" />
              <button
                className="flex items-center justify-center gap-1.5 w-full px-3 py-2 bg-[#6D5643] hover:bg-[#5C4837] text-white rounded-xl text-xs font-bold transition-all active:scale-95 shadow-sm border-none cursor-pointer"
                onClick={() => {
                  setIsTripDropdownOpen(false);
                  setIsWizardOpen(true);
                }}
              >
                <span>➕ 建立新旅程</span>
              </button>
            </div>
          )}
        </div>
        <button 
          className="w-11 h-11 bg-white/70 backdrop-blur-md rounded-2xl flex items-center justify-center border border-white/80 shadow-sm active:scale-95 transition-all" 
          type="button" 
          aria-label="開啟行程" 
          onClick={() => onTab('timeline')}
        >
          <CalendarDays size={20} className="text-[#6D5643]" />
        </button>
      </div>

      {/* 2. 預算毛玻璃卡片 (含圓形進度條與 Today Spent / Daily Avg Spending Pct) */}
      <Reveal className="dashboard-reveal">
      <GlassCard as="div" className="washi-budget-card dashboard-magic-budget relative p-4 min-[375px]:p-6 rounded-[28px] overflow-hidden mb-6 z-10">
        <div className="grid grid-cols-[1fr_auto] items-center gap-4 sm:flex sm:justify-between sm:items-center">
          {/* 左側：預算資訊堆疊 (手機端垂直堆疊，sm 平版端水平並列) */}
          <div className="flex flex-col gap-4 min-w-0 sm:flex-row sm:gap-10 sm:items-center flex-grow">
            {/* 總預算 */}
            <div className="flex flex-col min-w-0">
              <span className="text-[10px] min-[375px]:text-[11px] font-bold text-[#8C7864] uppercase tracking-wider leading-none">Total Budget</span>
              <strong className="text-[18px] min-[375px]:text-[22px] sm:text-[24px] font-black text-slate-800 tracking-tight mt-1 truncate">
                {budget.original ? budget.budget > 0 ? cash(budget.budget, 'HKD') : '請檢查匯率' : '未設定'}
              </strong>
              <span className="text-[9px] min-[375px]:text-[10px] text-slate-500 mt-0.5 leading-none">
                {budget.original > 0 && resolvedTripCurrency !== 'HKD' && cash(state.budget, resolvedTripCurrency)}
              </span>
            </div>

            {/* 已消費 */}
            <div className="flex flex-col min-w-0">
              <span className="text-[10px] min-[375px]:text-[11px] font-bold text-[#8C7864] uppercase tracking-wider leading-none">Spent</span>
              <strong className="text-[18px] min-[375px]:text-[22px] sm:text-[24px] font-black text-[#D94132] tracking-tight mt-1 truncate">
                {home.unpriced ? '請檢查匯率' : cash(home.total, 'HKD')}
              </strong>
              <span className="text-[9px] min-[375px]:text-[10px] text-slate-500 mt-0.5 leading-none">
                {!primary.unpriced && resolvedTripCurrency !== 'HKD' && cash(primary.total, resolvedTripCurrency)}
              </span>
            </div>
          </div>

          {/* 右側/中間：圓形進度條 */}
          <div className="relative w-16 h-16 min-[375px]:w-20 min-[375px]:h-20 sm:w-22 sm:h-22 flex items-center justify-center shrink-0 dashboard-budget-ring">
            <AnimatedCircularProgressBar
              value={budgetPct}
              gaugePrimaryColor="#D94132"
              gaugeSecondaryColor="rgba(115, 96, 76, 0.12)"
              className="size-full"
            >
              <div className="absolute flex flex-col items-center justify-center">
              <span className="text-sm min-[375px]:text-base font-extrabold text-slate-900 leading-none">{budget.enabled ? budget.percentage : '—'}</span>
              <span className="text-[7px] min-[375px]:text-[8px] font-bold text-[#8C7864] uppercase tracking-wider mt-0.5 leading-none">spent</span>
              </div>
            </AnimatedCircularProgressBar>
          </div>
        </div>
      </GlassCard>
      </Reveal>

      {/* 2.5 今日開支獨立 Washi 卡片 */}
      <Reveal className="dashboard-reveal" delay={0.04}>
      <GlassCard as="div" className="washi-today-stats-card dashboard-magic-today relative p-5 rounded-[28px] overflow-hidden mb-6 z-10">
        <div className="flex flex-col mb-3">
          <span className="text-[10px] font-bold text-[#8C7864] uppercase tracking-wider">Today's Performance</span>
          <h3 className="text-[15px] font-bold text-slate-800 mt-0.5">今日開支與可用預算</h3>
        </div>
        <div className="washi-today-stats-panel">
          {/* 左格：今日花費 */}
          <div className="washi-stat-block bg-white/30 border border-white/50 rounded-2xl p-3 flex flex-col">
            <span className="text-[10px] font-bold text-[#8C7864] uppercase tracking-wider">Today Spent</span>
            <strong className="text-[18px] font-extrabold text-slate-900 tracking-tight mt-0.5">
              {dailyHkd.unpriced ? '—' : cash(dailyHkd.total, 'HKD')}
            </strong>
            <span className="text-[10px] text-slate-500 font-medium">
              {!daily.unpriced && resolvedTripCurrency !== 'HKD' && cash(daily.total, resolvedTripCurrency) + ' · '}{dailyReceipts.length} 筆{!state.statsIncludeTransportLodging && '（不計機票、交通及住宿）'}
            </span>
          </div>

          {/* 右格：今日預算佔比 (Daily Budget Used) */}
          <div className="washi-stat-block bg-white/30 border border-white/50 rounded-2xl p-3 flex flex-col">
            <span className="text-[10px] font-bold text-[#8C7864] uppercase tracking-wider">{budget.enabled ? focusLabel : '預算'}</span>
            <strong className="text-[18px] font-extrabold text-[#18395C] tracking-tight mt-0.5">
              {budget.enabled ? cash(focusValue, 'HKD') : '—'}
            </strong>
            <span className="text-[10px] text-slate-500 font-medium">
              {budget.unavailable ? '請檢查匯率' : !budget.enabled ? '未設定' : budget.daysLeft ? '包括機票、交通及住宿 · 餘 ' + budget.daysLeft + ' 日' : '全程開支已計算'}
            </span>
          </div>
        </div>
      </GlassCard>
      </Reveal>

      {/* 3. Today 行程時間軸 */}
      <Reveal className="dashboard-reveal" delay={0.08}>
      <GlassCard as="div" className="today-itinerary-card washi-timeline-container p-6 rounded-[28px] bg-white/50 backdrop-blur-md border border-white/60 shadow-sm mb-6 z-10">
        <div className="flex justify-between items-center mb-4">
          <div className="flex flex-col">
            <span className="text-[10px] font-bold text-[#8C7864] uppercase tracking-wider">今日行程</span>
            <h3 className="text-lg font-bold text-slate-800 mt-0.5">Today · {weekdayLabel(today)}</h3>
          </div>
          <button type="button" className="secondary" onClick={() => onTab('weather')}>查看天氣</button>
        </div>

        {/* 時間軌道 */}
        <div className="washi-timeline relative pl-7 before:absolute before:left-1.5 before:top-2 before:bottom-2 before:w-[2px] before:bg-[#E2C08D] before:rounded-full">
          {!displaySpots.length && <p>今日未有行程安排。</p>}
          {displaySpots.map((spot, idx) => {
            const details = getSpotIconDetails(spot.type, spot.name);
            const spotKey = spot.id || spot.spotId || `${today}_${spot.time || 'time'}_${spot.name || idx}_${idx}`;
            // 嘗試配對今日的真實消費
            const matchedReceipt = todayReceipts.find(
              (r) => displayStore(r).toLowerCase().includes(spot.name.toLowerCase()) || 
                     spot.name.toLowerCase().includes(displayStore(r).toLowerCase())
            );
            return (
              <div key={spotKey} className="washi-timeline-item relative mb-5 last:mb-0">
                {/* 時間點節點 */}
                <div className="washi-timeline-badge absolute left-[-28px] top-4 w-3.5 h-3.5 rounded-full bg-[#F8F5EE] border-[3px] border-[#E2C08D] z-10" />
                
                <span className="washi-timeline-time block text-xs font-bold text-[#D4A359] mb-1.5 pl-3">
                  {spot.time || '--:--'}
                </span>
                
                <div 
                  className="washi-timeline-card bg-white border border-amber-100/50 rounded-2xl p-3 shadow-sm hover:translate-y-[-2px] hover:border-amber-200/80 hover:shadow-md transition-all cursor-pointer"
                  onClick={() => openMapExternal(spot.mapUrl, spot.name, spot.address)}
                  title="點擊開啟 Google Map"
                >
                  {/* 1. Icon (對應 Grid Column 1: 42px) */}
                  <div className={`w-10 h-10 rounded-full flex items-center justify-center shrink-0 ${details.bgClass}`}>
                    {details.icon}
                  </div>
                  
                  {/* 2. Text (對應 Grid Column 2: 1fr, 帶 min-w-0 以防 truncate 壓縮為 0px) */}
                  <div className="flex flex-col min-w-0 flex-1">
                    <strong className="text-[14px] font-bold text-slate-800 truncate leading-snug">{spot.name}</strong>
                    <span className="text-xs text-slate-400 truncate mt-0.5">
                      {spot.note || spot.address || day?.region}
                    </span>
                  </div>

                  {/* 3. Action (對應 Grid Column 3: auto) */}
                  <div className="flex items-center gap-2 shrink-0 justify-end">
                    {matchedReceipt ? (
                      <button
                        className="text-xs font-extrabold text-[#D94132] px-2.5 py-1 rounded-full bg-red-50 hover:bg-red-100 border border-red-200/60 hover:scale-105 active:scale-95 transition-all focus:outline-none"
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          onOpen(matchedReceipt);
                        }}
                        title="查看消費詳情"
                      >
                        {cash(matchedReceipt.total, matchedReceipt.currency || matchedReceipt.originalCurrency || resolvedTripCurrency)}
                      </button>
                    ) : (
                      <div className="w-7 h-7 rounded-full bg-amber-50/50 flex items-center justify-center text-[#D4A359] border border-amber-100/30">
                        <MapPin size={13} className="animate-pulse" />
                      </div>
                    )}
                  </div>
                </div>
              </div>
            );
          })}
        </div>

        {/* 展開全部按鈕 */}
        <button 
          className="w-full text-center text-xs font-bold text-[#8C7864] flex items-center justify-center gap-1 mt-5 hover:text-slate-800 active:scale-95 transition-all border-none bg-transparent focus:outline-none"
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
      <GlassCard as="div" className="washi-recent-card dashboard-magic-records p-6 rounded-[28px] bg-white/50 backdrop-blur-md border border-white/60 shadow-sm mb-6 z-10">
        <div className="flex justify-between items-center mb-4">
          <h3 className="text-lg font-bold text-slate-800">Recent Expenses</h3>
          <button 
            className="text-xs font-bold text-[#D94132] hover:underline border-none bg-transparent focus:outline-none"
            type="button" 
            onClick={() => onTab('history')}
          >
            View all
          </button>
        </div>

        {/* 消費列表 */}
        <div className="flex flex-col gap-3">
          {recentReceipts.length ? recentReceipts.slice(0, 3).map((r) => {
            const hasPhoto = r.supabasePhotoPath || safePhotoUrl(r.photoUrl, r.photoThumb);
            return (
              <div 
                key={r.id} 
                className="receipt-row w-full bg-white border border-slate-100 rounded-2xl p-4 flex items-center justify-between gap-3 shadow-sm hover:translate-y-[-2px] transition-all cursor-pointer"
                onClick={() => onOpen(r)}
              >
                <div className="flex items-center gap-3 min-w-0 flex-1">
                  <VisualIcon id={r.category as any} size="md" className="shrink-0" />
                  <div className="flex flex-col justify-center gap-0.5 min-w-0 flex-1">
                    <strong className="flex items-center gap-1.5 min-w-0 text-slate-800 font-bold text-[14px]">
                      <span className="truncate flex items-center gap-1 min-w-0 flex-1">
                        <span className="truncate">{isRepayment(r) ? "還款 · " : isPendingReceipt(r) ? "待確認 · " : ""}{displayStore(r)}</span>
                      </span>
                      {hasPhoto && (
                        <button 
                          type="button" 
                          className="flex-shrink-0 flex items-center text-[#D94132]"
                          aria-label={'查看 ' + displayStore(r) + ' 收據相片'}
                          onClick={(e) => { e.preventDefault(); e.stopPropagation(); setViewPhoto(r); }} 
                          style={{ cursor: 'pointer', background: 'none', border: 'none', minWidth: 40, minHeight: 40, justifyContent: 'center', padding: 0 }}
                        >
                          <Camera size={14} className="w-4 h-4 text-[#D94132] animate-pulse" />
                        </button>
                      )}
                    </strong>
                    <small className="text-slate-400 text-xs font-medium truncate block">
                      {categoryById(r.category).name} · {r.date.split('-').slice(1).join('/')}
                    </small>
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <div className="flex flex-col items-end">
                    <span className="text-[15px] font-extrabold text-slate-900">{cash(r.total, r.currency || r.originalCurrency || resolvedTripCurrency)}</span>
                    <span className="text-[11px] text-slate-400 font-medium">{cash(getReceiptHkdAmount(r, state), 'HKD')}</span>
                  </div>
                  <ChevronRight size={18} className="text-slate-300" />
                </div>
              </div>
            );
          }) : (
            <p className="text-center text-xs text-slate-400 py-6">暫時未有支出紀錄。</p>
          )}
        </div>

        {/* 新增費用按鈕 */}
        <button 
          className="washi-add-expense-btn flex items-center justify-center gap-1.5 w-full bg-white border border-[#D94132] text-[#D94132] font-bold py-3.5 rounded-2xl mt-4 active:scale-98 transition-all hover:bg-red-50/20 focus:outline-none"
          type="button"
          onClick={onManual}
        >
          <Plus size={18} />
          <span>Add Expense</span>
        </button>
      </GlassCard>
      </Reveal>

      {/* 5. Budget Settings 折疊 Accordion */}
      <div className="bg-white/50 backdrop-blur-md border border-white/60 rounded-[24px] overflow-hidden mb-3 shadow-sm z-10 relative">
        <button 
          type="button"
          className="w-full flex items-center justify-between p-4 focus:outline-none"
          aria-expanded={isBudgetSettingsOpen} onClick={() => setIsBudgetSettingsOpen(!isBudgetSettingsOpen)}
        >
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-full bg-[#18395C] flex items-center justify-center text-white shadow-sm shrink-0">
              <GearIcon size={18} />
            </div>
            <div className="flex flex-col text-left">
              <span className="text-sm font-bold text-slate-800">預算控制</span>
              <span className="text-xs text-slate-500">查看全程預算及每日參考額</span>
            </div>
          </div>
          <ChevronDown size={20} className={`text-slate-400 transition-transform duration-300 ${isBudgetSettingsOpen ? 'transform rotate-180' : ''}`} />
        </button>
        {isBudgetSettingsOpen && (
          <div className="px-5 pb-5 pt-2 border-t border-dashed border-slate-200/50 flex flex-col gap-3">
            <div className="flex justify-between items-center bg-white/40 p-3 rounded-xl border border-white/40">
              <span className="text-xs font-semibold text-[#8C7864]">每日平均預算</span>
              <span className="text-sm font-bold text-slate-800">{budget.enabled && length ? cash(dailyBudget, resolvedTripCurrency) : '—'}</span>
            </div>
            <div className="flex justify-between items-center bg-white/40 p-3 rounded-xl border border-white/40">
              <span className="text-xs font-semibold text-[#8C7864]">預計旅費</span>
              <span className="text-sm font-bold text-slate-800">{budget.budget ? cash(budget.budget, 'HKD') : '—'}</span>
            </div>
            <button 
              type="button" 
              className="w-full text-xs font-bold text-[#D94132] hover:underline text-center mt-1"
              onClick={() => onTab('settings')}
            >
              前往設定調整預算 ➔
            </button>
          </div>
        )}
      </div>

      {/* 6. Notifications 折疊 Accordion */}
      <div className="bg-white/50 backdrop-blur-md border border-white/60 rounded-[24px] overflow-hidden mb-6 shadow-sm z-10 relative">
        <button 
          type="button"
          className="w-full flex items-center justify-between p-4 focus:outline-none"
          aria-expanded={isNotificationsOpen} onClick={() => setIsNotificationsOpen(!isNotificationsOpen)}
        >
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-full bg-[#D94132] flex items-center justify-center text-white shadow-sm shrink-0">
              <Bell size={18} />
            </div>
            <div className="flex flex-col text-left">
              <span className="text-sm font-bold text-slate-800">旅程提醒</span>
              <span className="text-xs text-slate-500">查看今日紀錄和餘額</span>
            </div>
          </div>
          <ChevronDown size={20} className={`text-slate-400 transition-transform duration-300 ${isNotificationsOpen ? 'transform rotate-180' : ''}`} />
        </button>
        {isNotificationsOpen && (
          <div className="px-5 pb-5 pt-2 border-t border-dashed border-slate-200/50 flex flex-col gap-4">
            <div className="rounded-2xl border border-white/50 bg-white/45 p-3 flex items-center justify-between gap-3">
              <div className="flex flex-col">
                <span className="text-xs font-bold text-slate-700">今日記帳狀態</span>
                <span className="text-[10px] text-slate-400">今日已有 {todayReceipts.length} 筆紀錄</span>
              </div>
              <span className="text-xs font-black text-[#D94132]">{primary.unpriced ? '—' : cash(primary.dates.get(today) || 0, resolvedTripCurrency)}</span>
            </div>
            <p role="status">{totalAlert}</p>
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                className="rounded-2xl bg-[#D94132] px-3 py-2.5 text-xs font-black text-white shadow-sm active:scale-95 transition"
                onClick={onManual}
              >
                立即記帳
              </button>
              <button
                type="button"
                className="rounded-2xl border border-white/70 bg-white/70 px-3 py-2.5 text-xs font-black text-[#18395C] shadow-sm active:scale-95 transition"
                onClick={() => onTab('history')}
              >
                查看紀錄
              </button>
            </div>
          </div>
        )}
      </div>

      {/* 7. 懸浮底欄 */}
      <div className="washi-floating-tabbar pointer-events-auto">
        <button 
          className="washi-dock-item active"
          onClick={() => onTab('dashboard')}
        >
          <Compass size={20} />
          <span>Trip</span>
        </button>
        
        <button 
          className="washi-dock-item"
          onClick={() => onTab('history')}
        >
          <BarChart3 size={20} />
          <span>Expenses</span>
        </button>

        <div className="relative w-[60px] h-full flex items-center justify-center">
          <button 
            className="washi-floating-add-btn"
            onClick={onManual}
            aria-label="Add Expense"
          >
            <Plus size={24} />
          </button>
        </div>

        <button 
          className="washi-dock-item"
          onClick={() => onTab('timeline')}
        >
          <CalendarDays size={20} />
          <span>Itinerary</span>
        </button>

        <button 
          className="washi-dock-item"
          onClick={() => onTab('settings')}
        >
          <MoreHorizontal size={20} />
          <span>More</span>
        </button>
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
                  <button 
                    className="flex-1 bg-slate-100 text-slate-700 font-bold py-2.5 rounded-xl text-xs text-center border border-slate-200/50 hover:bg-slate-200/50 transition-all" 
                    type="button"
                    onClick={() => openMapExternal(sheet.spot.mapUrl, sheet.spot.name, sheet.spot.address)}
                  >
                    開地圖
                  </button>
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
      {isWizardOpen && <NewTripWizard icon={<Compass size={24} />}
        currencies={SUPPORTED_CURRENCIES} initialCurrency={state.tripCurrency}
        onDismiss={() => setIsWizardOpen(false)}
        manual={input => {
          const trip = createTripProfile(input);
          if (input.details && trip.itinerary.length) trip.itinerary[0].note = input.details;
          return trip;
        }}
        onCreate={trip => {
          setState(prev => ({ ...prev, ...insertTrip(prev, trip) }));
          setIsWizardOpen(false);
        }} />}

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
  onViewPhoto, homeUnits, displayDate
}: {
  homeUnits?: number | null;
  displayDate?: string;
  state: AppState; 
  receipt: Receipt; 
  onOpen: (receipt: Receipt) => void; 
  onViewPhoto?: (receipt: Receipt) => void 
}) {
  const cat = categoryById(receipt.category);
  const persons = getPersons(state);
  const payerIds = receipt.payers?.length ? receipt.payers.map(p => p.personId) : [receipt.personId || persons[0]?.id];
  const memberName = (id?: string) => persons.find(p => p.id === id)?.name || '待核對';
  const payer = payerIds.map(memberName).join('、');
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
              {isPendingReceipt(receipt) && <span className="text-[10px] bg-amber-100 text-amber-800 font-bold px-1.5 py-0.5 rounded-md shrink-0">待確認</span>}
              {beneficiary && <span className="text-[10px] bg-pink-100 text-pink-800 font-bold px-1.5 py-0.5 rounded-md shrink-0">代付</span>}
              <button className="min-w-0 w-full"
                style={{ display: 'grid', gap: 4, minHeight: 44, textAlign: 'left', background: 'none', border: 0, padding: 0, color: 'inherit', font: 'inherit', whiteSpace: 'normal' }}
                type="button">
                <span className="sr-only">開啟紀錄：</span>
                <span className="line-clamp-2 break-all whitespace-normal">{displayStore(receipt)}</span>
                <small style={{ color: 'var(--ink)', fontSize: 12, fontWeight: 500, overflowWrap: 'anywhere' }}>
                  {[displayDate, receipt.time, cat.name, isRepayment(receipt) ? payer + ' → ' + memberName(receipt.beneficiaryId) : payer,
                    receipt.bookingRef ? '編號 ' + receipt.bookingRef : ''].filter(Boolean).join(' · ')}
                </small>
              </button>
            </span>
            {hasPhoto && onViewPhoto && (
              <button 
                type="button" 
                className="flex-shrink-0 flex items-center text-[#D94132]"
                aria-label={'查看 ' + displayStore(receipt) + ' 收據相片'}
                onClick={(e) => { e.preventDefault(); e.stopPropagation(); onViewPhoto(receipt); }}
                style={{ cursor: 'pointer', background: 'none', border: 'none', minWidth: 40, minHeight: 40, justifyContent: 'center', padding: 0 }}
              >
                <Camera size={14} className="w-4 h-4 text-[#D94132]" aria-hidden="true" />
              </button>
            )}
          </strong>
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
        <strong className="text-[15px] font-extrabold text-slate-900">{cash(receipt.total, receipt.currency || receipt.originalCurrency || state.tripCurrency)}</strong>
        <small className="text-[10px] text-slate-400">{homeUnits === null ? '港幣待換算' : cash(homeUnits == null ? getReceiptHkdAmount(receipt, state) : majorUnits(homeUnits, 'HKD'), 'HKD')}</small>
      </span>
    </div>
  );
}
