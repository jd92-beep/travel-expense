import type { ButtonHTMLAttributes, HTMLAttributes, ReactNode } from 'react';
import { useEffect, useState } from 'react';
import { cva, type VariantProps } from 'class-variance-authority';
import { Loader2 } from 'lucide-react';
import { cn } from '../lib/cn';
import { Button as StatefulButtonBase } from './ui/stateful-button';

const glassSurface = cva('glass-card liquid-surface', {
  variants: {
    tone: {
      default: '',
      strong: 'liquid-surface-strong',
      control: 'liquid-surface-control',
    },
  },
  defaultVariants: {
    tone: 'default',
  },
});

export function GlassCard({
  as = 'section',
  className = '',
  tone = 'default',
  children,
  ...attributes
}: HTMLAttributes<HTMLElement> & {
  as?: 'section' | 'article' | 'div';
  className?: string;
  tone?: VariantProps<typeof glassSurface>['tone'];
  children: ReactNode;
}) {
  const Tag = as;
  return (
    <Tag {...attributes} className={cn(glassSurface({ tone }), className)}>
      {children}
    </Tag>
  );
}

export function Reveal({
  children,
  className,
  delay = 0,
  lowCost = false,
}: {
  children: ReactNode;
  className?: string;
  delay?: number;
  /** Skip blur filter — compositor-cheap for long lists (Timeline days). */
  lowCost?: boolean;
}) {
  return <div className={className}>{children}</div>;
}

export function StatefulActionButton({
  className,
  children,
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <StatefulButtonBase className={cn('stateful-action-button', className)} {...props}>
      {children}
    </StatefulButtonBase>
  );
}

export function StatusPill({
  tone = 'neutral',
  icon,
  children,
}: {
  tone?: 'neutral' | 'ok' | 'warning' | 'danger' | 'info';
  icon?: ReactNode;
  children: ReactNode;
}) {
  return (
    <span className={`status-pill ${tone}`}>
      {icon}
      <span>{children}</span>
    </span>
  );
}

export function SegmentedControl<T extends string>({
  value,
  options,
  onChange,
  ariaLabel,
  disabled = false,
}: {
  value: T;
  options: Array<{ value: T; label: string; icon?: ReactNode }>;
  onChange: (value: T) => void;
  ariaLabel: string;
  disabled?: boolean;
}) {
  return (
    <div className="segmented-control" role="tablist" aria-label={ariaLabel}>
      {options.map((option, index) => (
        <button
          key={option.value}
          type="button"
          role="tab"
          disabled={disabled}
          tabIndex={value === option.value ? 0 : -1}
          onKeyDown={event => {
            const last = options.length - 1;
            const targets: Record<string, number> = {
              ArrowLeft: (index + last) % options.length,
              ArrowRight: (index + 1) % options.length,
              Home: 0,
              End: last,
            };
            if (!Object.prototype.hasOwnProperty.call(targets, event.key)) return;
            event.preventDefault();
            event.currentTarget.parentElement?.querySelectorAll('button')[targets[event.key]]?.focus();
          }}
          aria-selected={value === option.value}
          className={value === option.value ? 'active' : ''}
          onClick={() => onChange(option.value)}
        >
          {option.icon}
          <span>{option.label}</span>
        </button>
      ))}
    </div>
  );
}

export function ActionSheet({ children }: { children: ReactNode }) {
  return <div className="action-sheet">{children}</div>;
}

export function LoadingState({ label = '載入中' }: { label?: string }) {
  return (
    <div className="loading-state" role="status">
      <Loader2 className="spin" size={18} />
      <span>{label}</span>
    </div>
  );
}

// Skeleton placeholder shown while a lazy tab chunk loads — shaped like the
// card column every tab renders, so content appears to "fill in" rather than pop.
export function TabSkeleton({ label = '載入分頁' }: { label?: string }) {
  return (
    <div className="tab-skeleton" role="status" aria-label={label}>
      <i /><i /><i />
    </div>
  );
}

export function TickerMoney({ text, className }: { text: string | number; className?: string }) {
  return <span className={cn('ticker-money tabular-nums text-inherit', className)}>{text}</span>;
}

export function EmptyState({
  title,
  description,
  action,
}: {
  title: string;
  description?: string;
  action?: ReactNode;
}) {
  return (
    <div className="empty-state">
      <strong>{title}</strong>
      {description && <p>{description}</p>}
      {action}
    </div>
  );
}

// Stable message identity for the auto-dismiss timer. Parent re-renders create a new
// `children` element every time (e.g. `天氣拉取失敗：{error}`), so keying the effect on
// `children` would reset the 4.5s timer forever and the toast would never close.
function toastText(node: ReactNode): string {
  if (node == null || typeof node === 'boolean') return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(toastText).join('\u0000');
  if (typeof node === 'object' && 'props' in node) return toastText((node as { props?: { children?: ReactNode } }).props?.children);
  return '';
}

export function Toast({
  tone = 'info',
  children,
}: {
  tone?: 'info' | 'success' | 'warning' | 'danger';
  children: ReactNode;
}) {
  const [dismissed, setDismissed] = useState(false);
  const messageKey = toastText(children);
  useEffect(() => {
    setDismissed(false);
    const timer = window.setTimeout(() => setDismissed(true), 4500);
    return () => window.clearTimeout(timer);
  }, [messageKey]);
  if (dismissed) return null;
  return <div className={`toast ${tone}`} role="status">{children}</div>;
}
