import { useEffect, useState } from 'react';

function keyboardTarget() {
  const field = document.activeElement;
  if (!(field instanceof HTMLElement)) return null;
  if (field instanceof HTMLTextAreaElement || field.isContentEditable) return field;
  if (!(field instanceof HTMLInputElement) || field.readOnly || field.inputMode === 'none') return null;
  return /^(text|password|search|email|number|tel|url)$/.test(field.type) ? field : null;
}

// On Android adjustResize shrinks *both* viewports. Comparing just their
// heights leaves the dock floating above the IME and covering the focused row.
// Measure a stable pre-focus size; reset it on rotation and on focus loss.
export function useKeyboardVisibility() {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const vv = window.visualViewport;
    const coarse = window.matchMedia('(pointer: coarse)');
    let width = window.innerWidth;
    let resting = window.innerHeight;
    let frame = 0;
    let lastHeight = 0;
    const measure = () => {
      frame = 0;
      const field = keyboardTarget();
      const current = window.innerHeight;
      const height = Math.min(current, vv?.height ?? current);
      if (!field || Math.abs(window.innerWidth - width) > 60) {
        resting = current;
        width = window.innerWidth;
      }
      const resized = coarse.matches && resting - current > 120;
      const visible = !!field && (vv?.scale ?? 1) < 1.1 && (resized || current - height > 120);
      setOpen(visible);
      // Scroll a whole inline edit row into view, not just the text caret.
      // Never fight scrolling, pinch zoom, or the focus trap inside a sheet.
      const form = visible && field?.closest<HTMLElement>('.pocket-form');
      if (form && lastHeight !== height) {
        const { top, bottom } = form.getBoundingClientRect();
        const offset = vv?.offsetTop || 0;
        if (top < offset + 12 || bottom > offset + height - 12) {
          form.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
        }
      }
      lastHeight = visible ? height : 0;
    };
    const schedule = () => { if (!frame) frame = window.requestAnimationFrame(measure); };
    measure();
    window.addEventListener('resize', schedule);
    vv?.addEventListener('resize', schedule);
    document.addEventListener('focusin', schedule);
    document.addEventListener('focusout', schedule);
    return () => {
      window.removeEventListener('resize', schedule);
      vv?.removeEventListener('resize', schedule);
      document.removeEventListener('focusin', schedule);
      document.removeEventListener('focusout', schedule);
      if (frame) window.cancelAnimationFrame(frame);
    };
  }, []);
  return open;
}
