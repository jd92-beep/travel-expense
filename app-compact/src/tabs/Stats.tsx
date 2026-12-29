import { budgetSnapshot, expenseBuckets, hasLargeCost, summarizeExpenses } from '../../../contracts/ledger-budget';
import { ExpensePace } from '../../../contracts/ui/ExpensePace';
import '../../../contracts/ui/expense-pace.css';
import { BudgetCurrency, BudgetEditor, BudgetHelp, useTripBudget } from '../components/journey/TripBudget';
import { useEffect, useMemo, useRef, type CSSProperties, type Dispatch, type ReactNode, type SetStateAction } from 'react';
import { motion } from 'motion/react';
import { ArrowLeft, BarChart3, PieChart, ReceiptText, TrendingUp, Trophy, Users, WalletCards } from 'lucide-react';
import { CATEGORIES, PAYMENTS } from '../lib/constants';
import { activeTrip, scopedReceiptsForTrip } from '../domain/trip/normalize';
import { categoryById, computeSettlements, displayStore, getItinerary, getPersons } from '../lib/domain';
import type { AppState, Receipt } from '../lib/types';
import { amountToHkd, formatCurrencyAmount } from '../lib/currency';
import { needsTranslation, splitInlineTranslation, translateStoreNames } from '../lib/storeTranslation';
import { EmptyState, GlassCard, StatusPill } from '../components/ui';
import { AvatarBadge } from '../components/AvatarBadge';
import { VisualIcon } from '../components/VisualIcon';
import { categoryIconId } from '../lib/iconManifest';
import { SettlementPlan } from '../../../contracts/ui/SettlementPlan';
import { isExpenseReceipt } from '../../../contracts/settlement';
import { moneyText, majorUnits, minorUnits } from '../../../contracts/ledger-money';
import '../styles/stats.css';

type Model = ReturnType<typeof useTripBudget>;

export function Stats({ state, setState, updateState, onReturnToItinerary, onRecord }: {
  state: AppState; setState?: Dispatch<SetStateAction<AppState>>;
  updateState: (patch: Partial<AppState>) => void; onTab?: (tab: any) => void;
  onReturnToItinerary?: () => void; onRecord?: (row: Receipt) => boolean;
}) {
  const trip = activeTrip(state);
  const rows = useMemo(() => scopedReceiptsForTrip(state, trip).filter(isExpenseReceipt), [state, trip]);
  const settlement = useMemo(() => computeSettlements(state), [state]);
  const blocked = settlement.problems.length > 0;
  const exact = (n: number) => (settlement.currency === 'JPY' ? '¥' : settlement.currency + ' ') + moneyText(n, settlement.currency);
  const persons = getPersons(state);
  const itinerary = useMemo(() => getItinerary(state), [state]);
  const model = useTripBudget(state, rows, itinerary);
  const { primary: resolvedTripCurrency, today, summary } = model;
  const toHkd = (amt: number) => amountToHkd(amt, resolvedTripCurrency, state);
  const allTrip = useMemo(() => model.currency === resolvedTripCurrency ? summary : summarizeExpenses(rows, state, resolvedTripCurrency), [model.currency, summary, rows, state, resolvedTripCurrency]);
  const allHkd = model.currency === 'HKD' ? summary : summarizeExpenses(rows, state, 'HKD');
  const analysisReceipts = state.statsIncludeTransportLodging ? rows : rows.filter(r => !hasLargeCost(r));
  const analysis = analysisReceipts === rows ? allTrip : summarizeExpenses(analysisReceipts, state, resolvedTripCurrency);
  const hkd = analysisReceipts === rows ? allHkd : summarizeExpenses(analysisReceipts, state, 'HKD');
  const catTotals = expenseBuckets(CATEGORIES, analysis, hkd, 'categories');
  const payTotals = expenseBuckets(PAYMENTS, analysis, hkd, 'payments');
  const maximum = (values: number[]) => Math.max(1, ...values.map(Math.abs));
  const maxCategory = maximum(catTotals.map(c => c.total));
  const maxPayment = maximum(payTotals.map(p => p.total));
  const maxPersonTotal = Math.max(1, ...settlement.paidByPerson.map(Math.abs));
  // Shared-trip attribution: which app member recorded/paid how much. Keyed by ownerId so
  // 'You' vs each trip-mate is explicit; receipts without an owner (pre-sharing locals)
  // group under 本機紀錄 so the bar set still sums to the visible total.
  const memberContributions = useMemo(() => {
    if (!trip.sharing?.isShared) return [];
    const byOwner = new Map<string, { owner: string; label: string; count: number; total: number; hkd: number }>();
    for (const r of rows) {
      const key = r.ownerId || 'local';
      const label = r.ownerId
        ? (r.createdByLabel === 'You' ? '你' : (r.createdByLabel || '旅伴'))
        : '本機紀錄';
      const entry = byOwner.get(key) || { owner: key, label, count: 0, total: 0, hkd: 0 };
      entry.count += 1;
      entry.total += minorUnits(allTrip.amounts.get(r) || 0, resolvedTripCurrency);
      entry.hkd += minorUnits(allHkd.amounts.get(r) || 0, 'HKD');
      byOwner.set(key, entry);
    }
    return [...byOwner.values()].sort((a, b) => b.total - a.total).map(e => ({
      ...e, total: majorUnits(e.total, resolvedTripCurrency), hkd: majorUnits(e.hkd, 'HKD'),
    }));
  }, [trip.sharing?.isShared, rows, allTrip, allHkd, resolvedTripCurrency]);
  const maxMemberTotal = maximum(memberContributions.map(entry => entry.total));
  const MEMBER_COLORS = ['#1E4D6B', '#8B4A6B', '#2D6E48', '#9A6A1B', '#5b4a68', '#C23B5E'];
  const topReceipts = rows
    .filter(r => (allTrip.amounts.get(r) || 0) > 0 && (state.top10IncludeBigItems || !isFlightOrHotelItem(r)))
    .slice()
    .sort((a, b) => (allTrip.amounts.get(b) || 0) - (allTrip.amounts.get(a) || 0))
    .slice(0, 10);
  const topStoreDisplay = useMemo(() => topReceipts.map((r) => {
    const rawName = displayStore(r);
    const inline = splitInlineTranslation(rawName);
    return {
      id: r.id,
      rawName,
      original: inline ? inline.original : rawName,
      translated: inline ? inline.translated : (needsTranslation(rawName) ? state.storeTranslations?.[rawName]?.t : undefined),
      hasInline: !!inline,
    };
  }), [topReceipts, state.storeTranslations]);
  const topNamesKey = topStoreDisplay.map((d) => d.rawName).join('§');
  const translationInFlightRef = useRef(false);
  const attemptedStoreNamesRef = useRef<Set<string>>(new Set());
  useEffect(() => {
    // Seed the cache with translations already inline in the store string (e.g. "桜町商店 (櫻町商店)")
    // so future renders/sessions skip the AI call entirely for these names.
    const inlineSeeds = topStoreDisplay.filter((d) => d.hasInline && d.translated);
    if (inlineSeeds.length) {
      const existing = state.storeTranslations || {};
      const toSeed = inlineSeeds.filter((seed) => existing[seed.rawName]?.t !== seed.translated);
      if (toSeed.length) {
        const now = Date.now();
        const patch = { ...existing };
        for (const seed of toSeed) patch[seed.rawName] = { t: seed.translated!, at: now };
        updateState({ storeTranslations: patch });
      }
    }

    const namesNeeding = Array.from(new Set(
      topStoreDisplay
        .filter((d) => !d.hasInline && needsTranslation(d.rawName) && !state.storeTranslations?.[d.rawName]?.t && !attemptedStoreNamesRef.current.has(d.rawName))
        .map((d) => d.rawName)
    ));
    if (!namesNeeding.length || translationInFlightRef.current) return;

    translationInFlightRef.current = true;
    namesNeeding.forEach((name) => attemptedStoreNamesRef.current.add(name));
    translateStoreNames(state, namesNeeding)
      .then((result) => {
        if (!result || !Object.keys(result).length) return;
        const now = Date.now();
        if (setState) {
          setState((prev) => {
            const patch = { ...(prev.storeTranslations || {}) };
            for (const [name, translated] of Object.entries(result)) patch[name] = { t: translated, at: now };
            return { ...prev, storeTranslations: patch };
          });
        } else {
          const patch = { ...(state.storeTranslations || {}) };
          for (const [name, translated] of Object.entries(result)) patch[name] = { t: translated, at: now };
          updateState({ storeTranslations: patch });
        }
      })
      .catch(() => {})
      .finally(() => {
        translationInFlightRef.current = false;
      });
    // Only re-run when the visible TOP 10 name list actually changes — avoids refetch loops
    // when updateState() above triggers a re-render with the same names.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [topNamesKey]);
  const { trend } = analysis;
  const { daily: dailyBudget } = budgetSnapshot(allTrip, state, resolvedTripCurrency, { ...trip, itinerary }, today);
  const maxDay = maximum(trend.map(([, n]) => n));
  const overBudgetDays = trend.filter(([, total]) => dailyBudget > 0 && total > dailyBudget).length;
  const budgetStory = buildBudgetStoryCards(model);

  return (
    <section className="japanese-washi-bg w-full min-h-screen px-4 pb-28 pt-6 relative overflow-y-auto stats-tab stats-cockpit stats-screen preview-stats-screen">
      {onReturnToItinerary && <button className="secondary stats-return-to-itinerary" type="button" onClick={onReturnToItinerary}>
        <ArrowLeft size={17} aria-hidden="true" /> 返回行程
      </button>}
      <div className="stack w-full relative z-10 preview-stats-grid">
      <GlassCard className="stats-command preview-stats-budget">
        <div className="stats-command-title-row">
          <h2 className="stats-command-title">預算使用分析</h2>
          <span className="stats-record-pill">
            <StatusPill tone="info" icon={<ReceiptText size={14} />}>{rows.length} 筆紀錄</StatusPill>
          </span>
        </div>
        <SpendingCompass model={model} state={state} setState={setState} updateState={updateState} />
      </GlassCard>

      <DataPanel
        className="trend-panel preview-daily-pace"
        icon={<TrendingUp size={19} />}
        title="每日開支走勢"
        status={<StatusPill tone={!trend.length || !dailyBudget ? 'neutral' : overBudgetDays ? 'warning' : 'ok'}>
          {!trend.length ? '未有紀錄' : !dailyBudget ? '未有預算線' : overBudgetDays ? overBudgetDays + ' 日超支' : '未超支'}
        </StatusPill>}
      >
        <p className="pace-scope">{state.statsIncludeTransportLodging ? '全部支出' : '不計機票、交通及住宿'} · {analysisReceipts.length} 筆紀錄</p>
        {analysis.unpriced > 0 && <p role="status">{analysis.unpriced} 筆未能換算，圖表不包括這些紀錄。</p>}
        {analysis.dates.has('') && <p className="pace-scope">未設定日期：{formatCurrencyAmount(analysis.dates.get('')!, resolvedTripCurrency)}（不列入走勢）</p>}
        {trend.length > 0 && <>
          <ExpensePace trend={trend} daily={dailyBudget} currency={resolvedTripCurrency} hkdByDay={hkd.dates} />
          <details className="journey-data-details"><summary>查看每日開支數字</summary>
            {trend.map(([date, total]) => <Bar key={date} label={date} value={total} currency={resolvedTripCurrency}
              hkd={hkd.dates.get(date)} max={maxDay} color={dailyBudget > 0 && total > dailyBudget ? '#C23B5E' : '#2d5a8e'} />)}
          </details>
        </>}
        {!trend.length && <EmptyState title="未有紀錄" description="記錄有日期的開支即可查看趨勢。" />}
      </DataPanel>

      <section className="stats-story-grid" aria-label="Budget story cards">
        {budgetStory.map((card) => (
          <motion.article
            className={`stats-story-card tone-${card.tone}`}
            key={card.id}
            initial={{ opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.25, ease: 'easeOut' }}
          >
            <span>{card.label}</span>
            <strong>{card.value}</strong>
            <small>{card.detail}</small>
          </motion.article>
        ))}
      </section>

      <DataPanel
        className="settlement-card"
        icon={<Users size={19} />}
        title="分帳結算"
        status={<StatusPill tone={blocked || settlement.transfers.length ? 'warning' : 'ok'}>{blocked ? '待核對' : settlement.transfers.length ? '需要結算' : '不用轉帳'}</StatusPill>}
      >
        <SettlementPlan key={trip.id} settlement={settlement} tripId={trip.id} today={today}
          toHkd={toHkd}
          onRecord={trip.archived || trip.sharing?.role === 'viewer' ? undefined : onRecord}
          avatar={person => <AvatarBadge person={person} size="sm" />}
          emptyState={<EmptyState title="暫時唔需要互相轉帳" description="所有共同支出與代付已經平衡。" />} />
      </DataPanel>

      <DataPanel className="payer-panel" icon={<WalletCards size={19} />} title="付款人" status={<StatusPill tone="neutral">全部紀錄</StatusPill>}>
        {persons.map((p, i) => (
          <Bar key={p.id} label={p.name} leading={<AvatarBadge person={p} size="sm" />} value={settlement.paidByPerson[i]} max={maxPersonTotal} currency={resolvedTripCurrency} hkd={toHkd(settlement.paidByPerson[i])} estimated color={p.color} />
        ))}
        {settlement.crossPrivate.length > 0 && (
          <div className="mini-list">
            {settlement.crossPrivate.map((cp) => <span key={cp.id + '-' + cp.payer.id}>代付：{cp.payer.name} 代 {cp.beneficiary.name} 付 {exact(cp.amount)} · {cp.store}</span>)}
          </div>
        )}
        {memberContributions.length > 0 && (
          <div className="member-contrib-block" aria-label="共享成員記帳歸屬">
            <span className="member-contrib-title">共享成員記帳</span>
            {memberContributions.map((entry, idx) => (
              <Bar
                key={entry.owner}
                label={`${entry.label} · ${entry.count} 筆`}
                value={entry.total}
                max={maxMemberTotal}
                currency={resolvedTripCurrency} hkd={entry.hkd}
                color={MEMBER_COLORS[idx % MEMBER_COLORS.length]}
              />
            ))}
          </div>
        )}
      </DataPanel>

      <DataPanel className="category-panel" icon={<PieChart size={19} />} title="類別" status={<StatusPill tone="neutral">{state.statsIncludeTransportLodging ? '包含大額' : '日常支出'}</StatusPill>}>
        {catTotals.length ? catTotals.map((c) => <Bar key={c.id} label={c.name} leading={<VisualIcon id={categoryIconId(c.id)} label={c.name} size="sm" />} value={c.total} currency={resolvedTripCurrency} hkd={c.totalHkd} max={maxCategory} color={c.color} />) : <EmptyState title="未有紀錄" description="記帳後會顯示類別分佈。" />}
      </DataPanel>

      <DataPanel className="payment-panel" icon={<BarChart3 size={19} />} title="支付方式" status={<StatusPill tone="neutral">{payTotals.length} 種方式</StatusPill>}>
        {payTotals.length ? payTotals.map((p) => <Bar key={p.id} label={p.name} value={p.total} currency={resolvedTripCurrency} hkd={p.totalHkd} max={maxPayment} color={p.color} />) : <EmptyState title="未有紀錄" description="按付款方式統計。" />}
      </DataPanel>

      <DataPanel
        className="top-expenses-panel"
        icon={<Trophy size={19} />}
        title="TOP 10 支出"
        status={<TopTenToggle includeBigItems={state.top10IncludeBigItems} onChange={(value) => updateState({ top10IncludeBigItems: value })} />}
      >
        {topReceipts.length ? topReceipts.map((r, idx) => {
          const cat = categoryById(r.category);
          const display = topStoreDisplay[idx];
          const showTranslation = !!display?.translated && display.translated !== display.original;
          return (
            <motion.div className="rank-row rank-modern" key={r.id} initial={{ opacity: 0, x: -8 }} animate={{ opacity: 1, x: 0 }} transition={{ duration: 0.22, delay: idx * 0.015 }}>
              <b>{idx + 1}</b>
              <span>
                <VisualIcon id={categoryIconId(r.category)} label={cat.name} size="sm" /> {display?.original ?? displayStore(r)}
                {showTranslation && <span className="rank-store-translation">{display!.translated}</span>}
              </span>
              <strong>{formatCurrencyAmount(r.total, r.currency || resolvedTripCurrency)}</strong>
            </motion.div>
          );
        }) : <EmptyState title="未有紀錄" description="支出紀錄會按金額由高至低排列。" />}
      </DataPanel>

      <GlassCard className="stats-controls stats-glass" tone="control">
        <div>
          <h2>統一口徑</h2>
          <p>只影響每日走勢、類別、支付方式和主頁的今日支出。總預算及分帳仍計算全部已確認開支。</p>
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

function SpendingCompass({ model, state, setState, updateState }: {
  model: Model; state: AppState; setState?: Dispatch<SetStateAction<AppState>>; updateState: (patch: Partial<AppState>) => void;
}) {
  const { budget: b, summary, currency } = model;
  const fmtValue = (value: number) => formatCurrencyAmount(value, currency);
  const shownPercent = b.enabled ? b.percentage : '—';
  const used = b.unpriced ? '—' : fmtValue(b.spent);
  const total = b.original > 0 ? b.budget > 0 ? fmtValue(b.budget) : '無法換算' : '未設定';
  const top = expenseBuckets(CATEGORIES, summary, summary, 'categories').filter(c => c.total > 0)
    .sort((a, b) => b.total - a.total)[0];
  const activeColor = b.over ? 'var(--journey-danger)' : 'var(--fn-stats-fill, var(--journey-accent))';
  const ring = 'conic-gradient(' + activeColor + ' 0deg ' + b.progress * 3.6 + 'deg, var(--journey-rule) 0deg 360deg)';
  return (
    <div className={'spending-compass' + (b.over ? ' is-over-budget' : '')} aria-label={'預算使用分析，已用 ' + shownPercent + '，支出 ' + used + '，預算 ' + total} style={{ '--compass-ring': ring } as CSSProperties}>
      <div className="preview-budget-heading">
        <span>全程預算</span>
        <BudgetCurrency model={model} updateState={updateState} className="preview-budget-currency" />
      </div>
      {b.unavailable && <p role="status">{b.unpriced ? b.unpriced + ' 筆開支未能換算，請檢查匯率。' : '請切換到 ' + model.primary + '。'}</p>}
      <div className="preview-budget-overview">
        <div className="preview-budget-main">
          <div className="spending-compass-ring" aria-hidden="true">
            <div className="spending-compass-copy">
              <span>預算使用</span>
              <strong>{b.percent > 9999 ? '>9999%' : b.percent < -999 ? '<-999%' : shownPercent}</strong>
              <small>{b.unavailable ? '無法換算' : !b.enabled ? '未設定預算' : b.over ? '已超預算' : b.spent < 0 ? '淨退款' : '已使用'}</small>
              {used.length <= 13 && <b>{used}</b>}
            </div>
          </div>
          <div className="spending-compass-legend" aria-label="預算比例">
            <span className="spending-compass-slice" style={{ '--slice-color': activeColor } as CSSProperties}><i aria-hidden="true" />已使用</span>
            <span className="spending-compass-slice" style={{ '--slice-color': 'var(--journey-rule)' } as CSSProperties}><i aria-hidden="true" />尚餘預算</span>
          </div>
        </div>
        <div className="preview-budget-side">
          <div className="preview-budget-total">
            <span>總預算</span>
            <strong>{total}</strong>
            <BudgetEditor model={model} state={state} setState={setState} />
          </div>
          <div className="preview-budget-row is-used"><span>已用</span><strong>{used}</strong></div>
          <div className="preview-budget-row"><span>{b.over ? '超出預算' : '尚餘預算'}</span>
            <strong>{b.enabled ? fmtValue(Math.abs(b.balance)) : '—'}</strong>
          </div>
          <div className="preview-budget-row preview-budget-stack">
            <span>每日預算</span>
            <strong>{b.enabled && b.count ? fmtValue(b.daily) : '—'}</strong>
            <span>日均支出</span>
            <strong>{b.count && !b.unpriced ? fmtValue(b.average) : '—'}</strong>
          </div>
          <div className="preview-budget-row preview-budget-stack">
            <span>最高類別</span><strong>{top ? top.name : '未有支出'}</strong>
            <small>{top ? fmtValue(top.total) : '新增收據後顯示'}</small>
          </div>
        </div>
      </div>
      <BudgetHelp model={model} />
    </div>
  );
}

function buildBudgetStoryCards({ budget: b, currency }: Model) {
  const cash = (n: number) => formatCurrencyAmount(n, currency);
  const during = b.phase === 'during';
  const dated = b.daysLeft > 0;
  const allowance = dated && b.enabled;
  return [
    {
      id: 'used-percent', label: '已用比例',
      value: b.unavailable ? '—' : b.enabled ? b.percentage : '未設定',
      detail: b.unavailable ? '請檢查匯率' : !b.enabled ? '可在上方設定預算'
        : b.over ? '超出 ' + cash(-b.balance) : '尚餘 ' + cash(b.balance),
      tone: b.over ? 'danger' : b.percent >= 80 ? 'warning' : 'ok',
    },
    {
      id: 'remaining-day',
      label: !allowance ? '日均支出' : b.dayOver ? '今日超出' : during ? '今日可用' : '出發後每日可用',
      value: b.unpriced || !b.count ? '—' : cash(allowance ? b.dayOver || b.available : b.average),
      detail: !b.count ? '未設定日期' : b.phase === 'after' ? '旅程已結束 · 共 ' + b.count + ' 日'
        : during ? '餘 ' + b.daysLeft + ' 日，含今日' : '全程 ' + b.count + ' 日',
      tone: b.over || b.dayOver ? 'danger' : 'ok',
    },
  ];
}

function TopTenToggle({ includeBigItems, onChange }: { includeBigItems: boolean; onChange: (value: boolean) => void }) {
  return (
    <div className="top10-toggle" role="group" aria-label="TOP 10 支出篩選">
      <button type="button" className={includeBigItems ? 'active' : ''} aria-pressed={includeBigItems} onClick={() => onChange(true)}>全項目</button>
      <button type="button" className={!includeBigItems ? 'active' : ''} aria-pressed={!includeBigItems} onClick={() => onChange(false)}>除了機票和酒店</button>
    </div>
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

function isFlightOrHotelItem(receipt: Receipt): boolean {
  return receipt.category === 'flight' || receipt.category === 'lodging';
}

function Bar({ label, leading, value, currency, hkd, estimated, color, max }: {
  label: string; leading?: ReactNode; value: number; currency: string; hkd?: number; estimated?: boolean; color: string; max: number;
}) {
  const primary = (currency === 'JPY' ? '¥' : currency + ' ') + moneyText(value, currency);
  const secondary = currency !== 'HKD' && hkd != null ? (estimated ? '≈ ' : '') + 'HK$ ' + moneyText(hkd, 'HKD') : '';
  const summary = label + ': ' + primary + (secondary ? ' / ' + secondary : '');
  return (
    <div className="bar-row" title={summary} aria-label={summary}>
      <div><span>{leading}{label}</span><b>{primary}{secondary && ' · ' + secondary}</b></div>
      <div className="bar-track"><i style={{ display: 'block', width: Math.min(100, Math.abs(value) / max * 100) + '%', background: color }} /></div>
    </div>
  );
}
