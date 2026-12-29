import { useId, useLayoutEffect, useRef, type ReactNode } from 'react';
import { useModalOpenClass } from './useModalOpenClass';
import './trip-flow.css';

interface FlowProps {
  title: string;
  eyebrow?: ReactNode;
  icon?: ReactNode;
  progress?: number;
  children: ReactNode;
  actions: ReactNode;
  onDismiss: () => void;
  stepKey?: string | number;
  className?: string;
  closeLabel?: string;
  locked?: boolean;
}

// Native top layer: sibling tabs, dock and sync toasts stay inert, even in a
// transformed/animated parent. Only the central pane scrolls on a short screen.
export function TripFlow({ title, eyebrow, icon, progress, children, actions, onDismiss, stepKey, className, closeLabel, locked }: FlowProps) {
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const body = useRef<HTMLDivElement>(null);
  useModalOpenClass(true);
  useLayoutEffect(() => {
    const node = dialog.current!;
    if (!node.open) node.showModal();
    return () => { node.close(); };
  }, []);
  useLayoutEffect(() => {
    if (body.current) body.current.scrollTop = 0;
    heading.current?.focus({ preventScroll: true });
  }, [stepKey]);

  return <dialog ref={dialog} className={'trip-flow ' + (className || '')} aria-labelledby={titleId} aria-modal="true"
    onCancel={event => {
      // React also delivers cancel from a child portal (e.g. a calculator).
      if (event.target !== event.currentTarget) return;
      event.stopPropagation();
      event.preventDefault();
      if (!locked) onDismiss();
    }}
    onClick={event => {
      if (locked || event.target !== event.currentTarget) return;
      const box = event.currentTarget.getBoundingClientRect();
      if (event.clientX < box.left || event.clientX >= box.right || event.clientY < box.top || event.clientY >= box.bottom) onDismiss();
    }}>
    <div className="tf-heading">
      {icon && <span className="tf-symbol" aria-hidden="true">{icon}</span>}
      <div>
        {eyebrow && <div className="tf-eyebrow">{eyebrow}</div>}
        <h2 id={titleId} ref={heading} tabIndex={-1}>{title}</h2>
      </div>
      <button type="button" className="tf-close" disabled={locked} aria-label={closeLabel || '關閉'} onClick={onDismiss}>
        <svg viewBox="0 0 24 24" width="20" height="20" fill="none" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18" stroke="currentColor" strokeWidth="2" strokeLinecap="round"/></svg>
      </button>
    </div>
    {progress !== undefined && <div className="tf-progress" aria-hidden="true"><span style={{ width: progress + '%' }} /></div>}
    <div ref={body} className="tf-body">{children}</div>
    <div className="tf-actions">{actions}</div>
  </dialog>;
}
