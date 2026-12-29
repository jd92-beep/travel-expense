import { budgetSnapshot, expenseBuckets, hasLargeCost, summarizeExpenses, type BudgetSnapshot } from '../../../contracts/ledger-budget';
import { ExpensePace } from '../../../contracts/ui/ExpensePace';
import '../../../contracts/ui/expense-pace.css';
import { useMemo } from 'react';
import { perHkdForCurrency } from '../../../contracts/ledger-currency';
import type { CSSProperties, ReactNode } from 'react';
import { motion } from 'motion/react';
import { BarChart3, PieChart, ReceiptText, TrendingUp, Trophy, Users, WalletCards } from 'lucide-react';
import { CATEGORIES, PAYMENTS } from '../lib/constants';
import { activeTrip, scopedReceiptsForTrip } from '../domain/trip/normalize';
import {
  categoryById,
  computeSettlements,
  displayStore,
  getItinerary,
  getPersons,
  getResolvedTripCurrency,
  receiptTimeZone
} from '../lib/domain';
import { useTripDay } from '../../../contracts/ui/useTripDay';
import type { AppState, Receipt } from '../lib/types';
import { EmptyState, GlassCard, StatusPill } from '../components/ui';
import { AvatarBadge } from '../components/AvatarBadge';
import { ShineBorder } from '../components/ui/shine-border';
import { MagicCard } from '../components/ui/magic-card';
import { AnimatedGradientText } from '../components/ui/animated-gradient-text';
import { GlareHover } from '../components/ui/glare-hover';
import { RetroGrid } from '../components/ui/retro-grid';
import { VisualIcon } from '../components/VisualIcon';
import { categoryIconId } from '../lib/iconManifest';
import { SettlementPlan } from '../../../contracts/ui/SettlementPlan';
import { isExpenseReceipt } from '../../../contracts/settlement';
import { moneyText, moneySum } from '../../../contracts/ledger-money';
import '../styles/stats.css';

type StatBucket = { id: string; name: string; color: string; total: number; totalHkd: number; icon?: string };

export function Stats({ state, updateState, onRecord }: { state: AppState; onRecord?: (row: Receipt) => boolean; updateState: (patch: Partial<AppState>) => void }) {
  const trip = activeTrip(state);
  const scopedState = { ...state, receipts: scopedReceiptsForTrip(state, trip).filter(isExpenseReceipt) };
  const settlement = useMemo(() => computeSettlements(state), [state]);
  const blocked = settlement.problems.length > 0;
  const exact = (n: number) => (settlement.currency === 'JPY' ? '¥' : settlement.currency + ' ') + moneyText(n, settlement.currency);
  const persons = getPersons(state);
  const itinerary = useMemo(() => getItinerary(state), [state]);
  const resolvedTripCurrency = getResolvedTripCurrency(state, trip);

  const activeRate = perHkdForCurrency(state, resolvedTripCurrency);

  const all = scopedState.receipts;
  const today = useTripDay(receiptTimeZone(state, itinerary));
  const byTrip = summarizeExpenses(all, state, resolvedTripCurrency);
  const byHkd = resolvedTripCurrency === 'HKD' ? byTrip : summarizeExpenses(all, state, 'HKD');
  const calendar = { ...trip, itinerary };
  const tripBudget = budgetSnapshot(byTrip, state, resolvedTripCurrency, calendar, today);
  const homeBudget = budgetSnapshot(byHkd, state, resolvedTripCurrency, calendar, today);
  const analysisReceipts = state.statsIncludeTransportLodging ? all : all.filter(r => !hasLargeCost(r));
  const chart = analysisReceipts === all ? byTrip : summarizeExpenses(analysisReceipts, state, resolvedTripCurrency);
  const home = analysisReceipts === all ? byHkd : summarizeExpenses(analysisReceipts, state, 'HKD');
  const catTotals = expenseBuckets(CATEGORIES, chart, home, 'categories');
  const payTotals = expenseBuckets(PAYMENTS, chart, home, 'payments');
  const { total: analysisTotal, trend } = chart;
  const analysisTotalHkd = home.total;
  const transferTotal = moneySum(settlement.transfers.map(t => t.amount), resolvedTripCurrency);
  const privateTotal = moneySum(settlement.privateByOwner, resolvedTripCurrency);
  const privateTotalHkd = privateTotal / activeRate;
  const sharedTotalHkd = settlement.sharedTotal / activeRate;
  const maxPersonTotal = Math.max(1, ...settlement.paidByPerson.map(Math.abs));
  const maxCategory = Math.max(1, ...catTotals.map(b => Math.abs(b.totalHkd)));
  const maxPayment = Math.max(1, ...payTotals.map(b => Math.abs(b.totalHkd)));
  const maxDay = Math.max(1, ...Array.from(home.dates.values(), Math.abs));
  const topReceipts = all
    .filter(r => (byTrip.amounts.get(r) || 0) > 0 && (state.top10IncludeBigItems || (r.category !== 'flight' && r.category !== 'lodging')))
    .sort((a, b) => (byTrip.amounts.get(b) || 0) - (byTrip.amounts.get(a) || 0))
    .slice(0, 10);
  const dailyBudget = tripBudget.daily;
  const overBudgetDays = trend.filter(([, total]) => dailyBudget > 0 && total > dailyBudget).length;

  return (
    <section className="japanese-washi-bg w-full min-h-screen px-4 pb-28 pt-6 relative overflow-y-auto stats-tab stats-cockpit stats-screen" aria-label="分帳統計中心">
      <div className="japanese-sun-decor" />
      <div className="japanese-sakura-decor" />
      <div className="stack w-full relative z-10">
      <MagicCard className="stats-command p-0 rounded-[24px] overflow-hidden relative border border-white/40 shadow-xl w-full">
        <ShineBorder className="opacity-70" shineColor={['#C23B5E', '#1E4D6B']} borderWidth={2} />
        <RetroGrid className="stats-retro-grid" opacity={0.22} cellSize={48} angle={64} lightLineColor="rgba(30,77,107,.24)" />
        <div className="absolute inset-0 bg-gradient-to-br from-[#C23B5E] via-[#D4A843] to-[#1E4D6B] opacity-[0.15] mix-blend-multiply pointer-events-none" />
        <div aria-hidden="true" style={{ backgroundImage: 'var(--canva-ledger-pattern)' }} className="absolute inset-0 pointer-events-none opacity-10" />
        <div className="stats-command-inner relative z-10 h-full w-full">
          <div className="stats-command-copy flex-1 min-w-0">
            <div className="stats-command-title-row">
              <h2 className="stats-command-title text-2xl font-bold text-red-900">
                <AnimatedGradientText colorFrom="#C23B5E" colorTo="#1E4D6B" speed={1.1}>預算使用分析</AnimatedGradientText>
              </h2>
              <span className="stats-record-pill">
                <StatusPill tone="info" icon={<ReceiptText size={14} />}>{scopedState.receipts.length} 筆紀錄</StatusPill>
              </span>
            </div>
          </div>
          <div className="stats-command-visual">
            <SpendingCompass categories={expenseBuckets(CATEGORIES, byTrip, byHkd, 'categories')}
              trip={tripBudget} home={homeBudget} />
          </div>
        </div>
      </MagicCard>

      <div className="metric-grid stats-metrics">
        <CockpitMetric label="圖表統計額" value={home.unpriced ? '待換算' : 'HK$ ' + moneyText(analysisTotalHkd, 'HKD')} detail={`圖表口徑 · ${exact(analysisTotal)}`} tone="accent" />
        <CockpitMetric label="共同分帳額" value={'≈ HK$ ' + moneyText(sharedTotalHkd, 'HKD')} detail={`共同開支 · ${exact(settlement.sharedTotal)}`} />
        <CockpitMetric label="私人/代付" value={'≈ HK$ ' + moneyText(privateTotalHkd, 'HKD')} detail={`${settlement.crossPrivate.length} 筆 · ${exact(privateTotal)}`} tone="success" />
        <CockpitMetric label="待轉帳" value={blocked ? '待核對' : exact(transferTotal)} detail={blocked ? '核對資料後再結算' : settlement.transfers.length ? '≈ HK$ ' + moneyText(transferTotal / activeRate, 'HKD') : '暫時不用轉帳'} tone={blocked || settlement.transfers.length ? 'danger' : 'success'} />
      </div>

      <DataPanel
        className="settlement-card"
        icon={<Users size={19} />}
        title="分帳結算"
        status={<StatusPill tone={blocked || settlement.transfers.length ? 'warning' : 'ok'}>{blocked ? '待核對' : settlement.transfers.length ? '需要結算' : '不用轉帳'}</StatusPill>}
      >
        <SettlementPlan key={trip.id} settlement={settlement} tripId={trip.id} today={today}
          toHkd={amount => amount / activeRate}
          onRecord={trip.archived || trip.sharing?.role === 'viewer' ? undefined : onRecord}
          avatar={person => <AvatarBadge person={person} size="sm" />}
          emptyState={<EmptyState title="暫時唔需要互相轉帳" description="所有共同支出與代付已經平衡。" />} />
      </DataPanel>

      <DataPanel icon={<WalletCards size={19} />} title="付款人" status={<StatusPill tone="neutral">全部紀錄</StatusPill>}>
        {persons.map((p, i) => {
          const valTrip = settlement.paidByPerson[i];
          const valHkd = valTrip / activeRate;
          return (
            <Bar
              key={p.id}
              label={p.name}
              leading={<AvatarBadge person={p} size="sm" />}
              value={valTrip}
              valueHkd={valHkd} estimated
              currency={resolvedTripCurrency}
              maxHkd={Math.max(1, maxPersonTotal / activeRate)}
              color={p.color}
            />
          );
        })}
        {settlement.crossPrivate.length > 0 && (
          <div className="mini-list">
            {settlement.crossPrivate.map((cp) => {
              const amountHkd = cp.amount / activeRate;
              return <span key={cp.id + '-' + cp.payer.id}>代付：{cp.payer.name} 代 {cp.beneficiary.name} 付 {exact(cp.amount)}（≈ HK$ {moneyText(amountHkd, 'HKD')}） · {cp.store}</span>;
            })}
          </div>
        )}
      </DataPanel>

      <DataPanel icon={<PieChart size={19} />} title="類別" status={<StatusPill tone="neutral">{state.statsIncludeTransportLodging ? '包含大額' : '日常支出'}</StatusPill>}>
        {catTotals.length ? catTotals.map((c) => (
          <Bar
            key={c.id}
            label={c.name}
            leading={<VisualIcon id={categoryIconId(c.id)} label={c.name} size="sm" />}
            value={c.total}
            valueHkd={c.totalHkd}
            currency={resolvedTripCurrency}
            maxHkd={maxCategory}
            color={c.color}
          />
        )) : <EmptyState title="未有紀錄" description="新增收據後會自動顯示類別分佈。" />}
      </DataPanel>

      <DataPanel icon={<BarChart3 size={19} />} title="支付方式" status={<StatusPill tone="neutral">{payTotals.length} 種方式</StatusPill>}>
        {payTotals.length ? payTotals.map((p) => (
          <Bar
            key={p.id}
            label={p.name}
            value={p.total}
            valueHkd={p.totalHkd}
            currency={resolvedTripCurrency}
            maxHkd={maxPayment}
            color={p.color}
          />
        )) : <EmptyState title="未有紀錄" description="現金、信用卡、PayPay、Suica 會分開統計。" />}
      </DataPanel>

      <DataPanel
        icon={<Trophy size={19} />}
        title="TOP 10 支出"
        status={<TopTenToggle includeBigItems={state.top10IncludeBigItems} onChange={(value) => updateState({ top10IncludeBigItems: value })} />}
      >
        {topReceipts.length ? topReceipts.map((r, idx) => {
          const cat = categoryById(r.category);
          const hkdAmt = byHkd.amounts.get(r);
          const tripAmt = byTrip.amounts.get(r)!;
          return (
            <motion.div className="rank-row rank-modern" key={r.id} initial={{ opacity: 0, x: -8 }} animate={{ opacity: 1, x: 0 }} transition={{ duration: 0.22, delay: idx * 0.015 }}>
              <b>{idx + 1}</b>
              <span><VisualIcon id={categoryIconId(r.category)} label={cat.name} size="sm" /> {displayStore(r)}</span>
              <strong>{hkdAmt == null ? '—' : 'HK$ ' + moneyText(hkdAmt, 'HKD')} <small className="text-xs font-normal text-slate-500 font-sans ml-0.5">({exact(tripAmt)})</small></strong>
            </motion.div>
          );
        }) : <EmptyState title="未有紀錄" description="支出紀錄會按金額由高至低排列。" />}
      </DataPanel>

      <DataPanel
        className="trend-panel"
        icon={<TrendingUp size={19} />}
        title="每日 Budget Pace"
        status={<StatusPill tone={!trend.length || !dailyBudget ? 'neutral' : overBudgetDays ? 'warning' : 'ok'}>
          {!trend.length ? '未有紀錄' : !dailyBudget ? '未有預算線' : overBudgetDays ? overBudgetDays + ' 日超支' : '未超支'}
        </StatusPill>}
      >
        <p>{state.statsIncludeTransportLodging ? '全部支出' : '不計機票、交通及住宿'} · {analysisReceipts.length} 筆紀錄</p>
        {chart.dates.has('') && <p>未設定日期：{exact(chart.dates.get('')!)}（不列入走勢）</p>}
        {trend.length > 0 && <ExpensePace trend={trend} daily={dailyBudget} currency={resolvedTripCurrency} hkdByDay={home.dates} />}
        {trend.length ? trend.map(([date, total]) => {
          const totalHkd = home.dates.get(date);
          return (
            <Bar
              key={date}
              label={date}
              value={total}
              valueHkd={totalHkd}
              currency={resolvedTripCurrency}
              maxHkd={maxDay}
              color={dailyBudget > 0 && total > dailyBudget ? '#C23B5E' : '#2d5a8e'}
            />
          );
        }) : <EmptyState title="未有紀錄" description="新增有日期的開支後即可查看走勢。" />}
      </DataPanel>

      <GlassCard className="stats-controls stats-glass" tone="control">
        <div>
          <h2>統統一口徑</h2>
          <p>此開關同 Dashboard/Settings 使用同一個設定；分帳結算仍保留全數 receipts，避免漏計真正欠款。</p>
        </div>
        <div className="stats-toggle-row">
          <label className="check-row inline-check stats-switch">
            <input type="checkbox" checked={state.statsIncludeTransportLodging} onChange={(e) => updateState({ statsIncludeTransportLodging: e.target.checked })} />
            <span className="switch-track" aria-hidden="true" />
            <span>包括交通/住宿於統計圖表</span>
          </label>
        </div>
      </GlassCard>
      </div>
    </section>
  );
}

function SpendingCompass({ categories, trip, home }: { categories: StatBucket[]; trip: BudgetSnapshot; home: BudgetSnapshot }) {
  const top = categories.filter(c => c.total > 0).sort((a, b) => b.total - a.total)[0];
  const b = home.unavailable ? trip : home;
  const shownPercent = b.enabled ? b.percentage : '—';
  const cash = (n: number, currency: string) =>
    (currency === 'JPY' ? '¥' : currency === 'HKD' ? 'HK$ ' : currency + ' ') + moneyText(n, currency);
  const dual = (hkd: number, primary: number) => {
    const main = cash(primary, trip.currency);
    if (home.unavailable || trip.currency === 'HKD') return main;
    return cash(hkd, 'HKD') + (trip.unavailable ? '' : ' (' + main + ')');
  };
  const remaining = b.enabled ? cash(Math.abs(b.balance), b.currency) : '—';
  const daily = b.enabled && b.daysLeft > 0;
  return (
    <div className={'spending-compass' + (b.over ? ' is-over-budget' : '')}
      aria-label={'預算使用分析，已用 ' + shownPercent} style={{ '--compass-ring': budgetRingGradient(b.progress) } as CSSProperties}>
      <div className="spending-compass-ring" aria-hidden="true">
        <i />
        <div className="spending-compass-copy">
          <span>預算使用</span><strong>{shownPercent}</strong>
          <small>{b.unavailable ? '請檢查匯率' : !b.enabled ? '未設定預算' : b.over ? '已超預算' : b.spent < 0 ? '淨退款' : '已用預算'}</small>
        </div>
      </div>
      <div className="spending-compass-legend">
        <span className="spending-compass-slice" style={{ '--slice-color': '#C23B5E' } as CSSProperties}><i aria-hidden="true" />已用 {b.unpriced ? '—' : dual(home.spent, trip.spent)}</span>
        <span className="spending-compass-slice" style={{ '--slice-color': '#D4A843' } as CSSProperties}><i aria-hidden="true" />{b.over ? '超出' : '尚餘'} {remaining}</span>
        <span className="spending-compass-slice" style={{ '--slice-color': top?.color || '#8b7d6d' } as CSSProperties}><i aria-hidden="true" />最高 {top ? top.name + ' ' + dual(top.totalHkd, top.total) : '未有支出'}</span>
        <span className="spending-compass-slice" style={{ '--slice-color': '#1E4D6B' } as CSSProperties}><i aria-hidden="true" />日均 {b.count && !b.unpriced ? dual(home.average, trip.average) : '—'}</span>
      </div>
      <div className="spending-compass-top">
        <span>預算</span><b>{b.enabled ? dual(home.budget, trip.budget) : b.unavailable ? '請檢查匯率' : '未設定'}</b>
        <span>{daily ? (b.phase === 'during' ? '今日可用' : '出發後每日可用') : b.phase === 'after' ? '旅程已結束' : '淨支出'}</span>
        <b>{daily ? cash(b.available, b.currency) : b.unpriced ? '—' : cash(b.spent, b.currency)}</b>
      </div>
    </div>
  );
}

function TopTenToggle({ includeBigItems, onChange }: { includeBigItems: boolean; onChange: (value: boolean) => void }) {
  return (
    <div className="top10-toggle" role="group" aria-label="TOP 10 支出篩選">
      <button type="button" className={includeBigItems ? 'active' : ''} aria-pressed={includeBigItems} onClick={() => onChange(true)}>全項目</button>
      <button type="button" className={!includeBigItems ? 'active' : ''} aria-pressed={!includeBigItems} onClick={() => onChange(false)}>除了機票和酒店</button>
    </div>
  );
}

function CockpitMetric({ label, value, detail, tone = 'neutral' }: { label: string; value: ReactNode; detail?: ReactNode; tone?: 'neutral' | 'accent' | 'danger' | 'success' }) {
  return (
    <GlareHover className="stats-metric-glare" background="transparent" color={tone === 'danger' ? '#d94132' : '#d39a29'} opacity={0.16} width="100%" height="100%" playOnce>
      <motion.article
        className={`metric-card stats-metric ${tone}`}
        initial={{ opacity: 0, y: 10 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.26, ease: 'easeOut' }}
      >
        <span>{label}</span>
        <strong>{value}</strong>
        {detail && <small>{detail}</small>}
        <i aria-hidden="true" />
      </motion.article>
    </GlareHover>
  );
}

function DataPanel({ icon, title, status, children, className = '' }: { icon: ReactNode; title: string; status: ReactNode; children: ReactNode; className?: string }) {
  return (
    <GlassCard className={`stats-panel stats-glass ${className}`.trim()}>
      <div className="section-head">
        <h2>{icon} {title}</h2>
        {status}
      </div>
      {children}
    </GlassCard>
  );
}

function budgetRingGradient(usedPercent: number): string {
  const used = Math.max(0, Math.min(100, usedPercent));
  const usedDeg = used * 3.6;
  if (used <= 0) return 'conic-gradient(rgba(232,221,208,.84) 0deg 360deg)';
  if (used >= 100) return 'conic-gradient(#C23B5E 0deg 360deg)';
  return `conic-gradient(#C23B5E 0deg ${usedDeg.toFixed(1)}deg, #D4A843 ${usedDeg.toFixed(1)}deg 360deg)`;
}

function Bar({ label, leading, value, valueHkd, currency, color, maxHkd, estimated }: {
  label: string; leading?: ReactNode; value: number; valueHkd?: number; currency: string; color: string; maxHkd: number; estimated?: boolean;
}) {
  const home = valueHkd == null ? '—' : (estimated ? '≈ ' : '') + 'HK$ ' + moneyText(valueHkd, 'HKD');
  const trip = (currency === 'JPY' ? '¥' : currency + ' ') + moneyText(value, currency);
  const summary = label + ': ' + home + (currency !== 'HKD' ? ' / ' + trip : '');
  return (
    <div className="bar-row" title={summary} aria-label={summary}>
      <div>
        <span>{leading}{label}</span>
        <b>{home} {currency !== 'HKD' && <small>({trip})</small>}</b>
      </div>
      <div className="bar-track">
        <i style={{ display: 'block', width: Math.min(100, Math.abs(valueHkd || 0) / maxHkd * 100) + '%', background: color }} />
      </div>
    </div>
  );
}
