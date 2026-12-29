import { ArrowRightLeft, CheckCircle2, LoaderCircle } from 'lucide-react';
import { useId } from 'react';
import { useRateDraft } from '../../../../contracts/ui/useRateDraft';
import { rateCurrency, rateText } from '../../lib/rateMode';
import { RateReference } from '../../components/RateReference';
import { AccordionCard } from '../../components/AccordionCard';
import { SegmentedControl } from '../../components/ui';
import { ExchangeLots } from '../../components/ExchangeLots';
import { rememberedRate, rememberRatePatch } from '../../lib/exchangeLots';
import { TripRateInput } from './TripRateInput';
import type { SettingsContext } from './shared';

export function ExchangeRateSection({ ctx }: { ctx: SettingsContext }) {
  const { state } = ctx;
  return (
    <AccordionCard id="settings-exchange-rates" title="匯率設定" eyebrow="記帳" icon={<ArrowRightLeft />} defaultOpen={false}
      meta={<span>記錄用{state.rateMode === 'fixed' ? '固定匯率' : '即時匯率'}</span>}>
      <ExchangeRateDraft key={`${state.activeTripId}:${rateCurrency(state)}`} ctx={ctx} />
    </AccordionCard>
  );
}

function ExchangeRateDraft({ ctx }: { ctx: SettingsContext }) {
  const { state, updateState, busy } = ctx;
  const errorId = useId();
  const { code, confirmedMode, committedRate, draftMode, draftRate, saving, error, message, cancelDraft,
    confirmRate, chooseMode, edit, clearFeedback, modeLabel, changed } = useRateDraft(state, updateState, !!busy, {
      prior: rememberedRate, save: rememberRatePatch,
    });

  return (
    <form className="settings-exchange-form" onSubmit={event => { event.preventDefault(); void confirmRate(); }} noValidate>
      <p className="muted">目前已確認：{confirmedMode === 'fixed' ? '固定匯率' : '即時匯率'} · 1 HKD = {rateText(committedRate) || '—'} {code}</p>
      <RateReference state={state} currency={code} />
      <fieldset disabled={saving || !!busy}>
        <SegmentedControl ariaLabel="匯率模式" value={draftMode}
          options={[{ value: 'live', label: '即時匯率' }, { value: 'fixed', label: '固定匯率' }]}
          onChange={chooseMode} />
        <ExchangeLots key={`${state.activeTripId}:${code}:${draftMode}`} state={state} code={code}
          enabled={draftMode === 'fixed'} onApply={confirmRate} onToggle={clearFeedback}>
          <label>{modeLabel}（1 HKD = {code}）
            <TripRateInput value={draftMode === 'fixed' ? draftRate : confirmedMode === 'live' ? rateText(committedRate) : ''}
              readOnly={draftMode === 'live' || code === 'HKD'} invalid={!!error && draftMode === 'fixed'} describedBy={error ? errorId : undefined}
              onChange={edit} />
          </label>
          <div className="settings-exchange-actions">
            <button className="primary" type="submit">{saving ? <LoaderCircle size={18} className="spin" /> : <CheckCircle2 size={18} />}
              {saving ? '確認中…' : `確認採用${modeLabel}`}</button>
            {changed && <button className="secondary" type="button" onClick={cancelDraft}>取消修改</button>}
          </div>
        </ExchangeLots>
      </fieldset>
      {error && <p id={errorId} role="alert">{error}</p>}
      {message && <p role="status">{message}</p>}
    </form>
  );
}
