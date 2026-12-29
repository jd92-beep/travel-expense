import { Check, ChevronDown, Luggage, Plus, Search } from 'lucide-react';
import { useId, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { TripFlow } from '../../../../contracts/ui/TripFlow';
import type { TripProfile } from '../../lib/types';
import './trip-switcher.css';

interface SwitcherProps {
  trips: TripProfile[];
  selected?: string;
  onSelect: (tripId: string) => void;
  onCreate?: () => void;
  atHome: boolean;
}

const fold = (text: string) => text.normalize('NFKC').trim().toLowerCase().replace(/\s+/g, ' ');

export function TripSwitcher({ trips, selected, onSelect, onCreate, atHome }: SwitcherProps) {
  const [open, setOpen] = useState(false);
  const current = trips.find(trip => trip.id === selected && !trip.archived);
  const name = current?.name || '我的旅程';
  const description = useId();
  const button = useRef<HTMLButtonElement>(null);
  const show = () => {
    // Explicit focus gives dialog.close() a return target even on touch browsers.
    button.current?.focus({ preventScroll: true });
    setOpen(true);
  };
  const dismiss = () => setOpen(false);
  return <div className="journey-trip-switch">
    <button type="button" className="journey-trip-trigger" aria-label="切換旅程 (Switch Trip)"
      aria-haspopup="dialog" aria-expanded={open} aria-describedby={description} ref={button}
      onClick={show} onKeyDown={e => { if (e.key === 'ArrowDown') { e.preventDefault(); show(); } }}>
      <span>{atHome ? '切換旅程' : name}</span><ChevronDown size={16} aria-hidden="true" />
    </button>
    <span id={description} hidden>目前旅程：{name}</span>
    {open && <TripChooser trips={trips} selected={selected} onDismiss={dismiss}
      onSelect={id => { dismiss(); if (id !== selected) onSelect(id); }}
      onCreate={onCreate ? () => { dismiss(); onCreate(); } : undefined} />}
  </div>;
}

function tripChoices(trips: TripProfile[], selected?: string) {
  const repeated = new Map<string, TripProfile[]>();
  const rows = trips.filter(trip => !trip.archived).map(trip => {
    const title = trip.name || '未命名旅程';
    const date = [...new Set([trip.startDate, trip.endDate].filter(Boolean))].join(' 至 ');
    const destination = trip.destinationSummary && trip.destinationSummary !== title ? trip.destinationSummary : '';
    const role = trip.sharing?.role === 'viewer' ? '只可檢視' : trip.sharing?.isShared ? '共享' : '';
    const detail = [date, destination, role].filter(Boolean).join(' · ') || '日期未定';
    const key = fold(title + ' ' + detail);
    if (!repeated.has(key)) repeated.set(key, []);
    repeated.get(key)!.push(trip);
    return { trip, title, detail, key };
  });
  // Never use a server identifier to distinguish restored copies. Number only
  // visually identical choices, in creation order independent of selection.
  const suffixes = new Map<string, string>();
  for (const group of repeated.values()) {
    if (group.length < 2) continue;
    group.sort((a, b) => a.createdAt - b.createdAt || String(a.id).localeCompare(String(b.id)));
    group.forEach((trip, index) => suffixes.set(trip.id, '同名 ' + (index + 1) + '/' + group.length));
  }
  return rows.sort((a, b) => Number(b.trip.id === selected) - Number(a.trip.id === selected))
    .map(row => ({ ...row, suffix: suffixes.get(row.trip.id) }));
}

function TripChooser({ trips, selected, onSelect, onCreate, onDismiss }:
  Omit<SwitcherProps, 'atHome'> & { onDismiss: () => void }) {
  const [search, setSearch] = useState('');
  const finder = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const available = useMemo(() => tripChoices(trips, selected), [trips, selected]);
  const words = fold(search).split(' ').filter(Boolean);
  const matches = available.filter(row => words.every(word => row.key.includes(word)));
  const searchable = available.length > 5 || Boolean(search);

  function move(event: KeyboardEvent<HTMLDivElement>) {
    if (event.nativeEvent.isComposing || (event.key !== 'ArrowDown' && event.key !== 'ArrowUp')) return;
    const choices = Array.from(list.current?.querySelectorAll<HTMLButtonElement>('button') || []);
    if (!choices.length) return;
    const index = choices.findIndex(node => node === document.activeElement);
    const next = event.key === 'ArrowDown' ? index + 1 : index - 1;
    event.preventDefault();
    if (next === -1 && finder.current) finder.current.focus();
    else choices[next < 0 ? choices.length - 1 : next % choices.length].focus();
  }

  return <TripFlow title="我的旅程" className="journey-trip-menu" onDismiss={onDismiss}
    icon={<Luggage size={23} aria-hidden="true" />}
    actions={onCreate ? <button className="tf-primary journey-new-trip" onClick={onCreate} type="button">
      <Plus size={18} aria-hidden="true" />建立新旅程
    </button> : <button type="button" onClick={onDismiss}>完成</button>}>
    <div className="trip-options" onKeyDown={move}>
      {searchable && <label className="trip-lookup">
        <Search aria-hidden="true" size={18} />
        <input ref={finder} type="search" aria-label="搜尋旅程" placeholder="旅程名稱、目的地或日期"
          autoComplete="off" value={search} onChange={e => setSearch(e.target.value)} />
      </label>}
      <div className="trip-choices" ref={list}>
        {matches.map(({ trip, title, detail, suffix }) => <button type="button" key={trip.id} aria-pressed={trip.id === selected}
          onClick={() => onSelect(trip.id)}>
          <strong>{title}{suffix && <span className="trip-copy"> · {suffix}</span>}</strong>
          <small>{detail}</small>
          {trip.id === selected && <Check aria-hidden="true" size={19} />}
        </button>)}
        {!matches.length && <p role="status">{words.length ? '搵唔到相符旅程，試下其他名稱或日期。' : '未有旅程。'}</p>}
      </div>
    </div>
  </TripFlow>;
}
