const LIMIT = 128;
type Precision = 2 | 10;
const operators = /^[+−×÷]$/;
const symbols = (text: string) => text.replace(/-/g, '−').replace(/\*/g, '×').replace(/\//g, '÷');

// Keep decimal operands exact through division, tax and discount calculations.
// Reduce sums so a series of percentages cannot repeatedly square the denominator.
type Fraction = [bigint, bigint];
function add([a, b]: Fraction, [c, d]: Fraction): Fraction {
  let x = b, y = d;
  while (y) [x, y] = [y, x % y];
  return [a * (d / x) + c * (b / x), b * (d / x)];
}

function format([n, d]: Fraction, precision: Precision): string | null {
  const magnitude = n < 0n ? -n : n;
  if (magnitude > BigInt(Number.MAX_SAFE_INTEGER) * d) return null;
  // Round once from the exact fraction, not from a ten-place preview or a float.
  const scale = precision === 2 ? 100n : 10_000_000_000n;
  const rounded = (magnitude * scale + d / 2n) / d;
  // A cent preview can be zero; only the raw result distinguishes it from a free expense.
  if (!rounded) return n && precision === 10 ? null : '0';
  const fraction = String(rounded % scale).padStart(precision, '0').replace(/0+$/, '');
  return (n < 0n ? '-' : '') + String(rounded / scale) + (fraction ? '.' + fraction : '');
}

/** Strict final value for applying to a field. Never evaluate an incomplete prefix. */
export function calculatorResult(expression: string, precision: Precision = 10): string | null {
  if (!expression || expression.length > LIMIT) return null;
  const text = symbols(expression);
  const operand = /(−?)(\d+\.?\d*|\.\d+)(%?)/y;
  let sum: Fraction = [0n, 1n];
  let term: Fraction = [0n, 1n];
  let op = '';
  while (true) {
    const match = operand.exec(text);
    if (!match) return null;
    const [, negative, literal, percent] = match;
    const [whole, fraction = ''] = literal.split('.');
    let n = BigInt(whole + fraction) * (negative ? -1n : 1n);
    let d = 10n ** BigInt(fraction.length);
    if (percent) d *= 100n;
    if (op === '×') {
      term = [term[0] * n, term[1] * d];
    } else if (op === '÷') {
      if (!n) return null;
      term = [term[0] * (n < 0n ? -d : d), term[1] * (n < 0n ? -n : n)];
    } else {
      sum = add(sum, term);
      // 200 + 10% adds 10% of 200; standalone and multiplicative % mean /100.
      if (percent && op) { n *= sum[0]; d *= sum[1]; }
      term = [op === '−' ? -n : n, d];
    }
    if (operand.lastIndex === text.length) return format(add(sum, term), precision);
    op = text[operand.lastIndex++];
    if (!operators.test(op)) return null;
  }
}

/** Preview only: while waiting for an operand, keep the previous amount visible. */
export function evaluateExpression(expression: string): number {
  if (!expression || expression === '−' || expression === '-') return 0;
  if (expression.length > LIMIT) return Number.NaN;
  const preview = symbols(expression).replace(/[+−×÷]−?$/, '');
  return Number(calculatorResult(preview) ?? Number.NaN);
}

/** Pure keypad transition. The caller decides when to apply a result or begin a fresh calculation. */
export function pressCalculatorKey(expression: string, key: string): string {
  if (key === 'C') return '';
  if (key === '⌫') return expression.slice(0, -1);
  if (expression.length > LIMIT) return expression;
  const text = symbols(expression);
  const button = symbols(key);
  if (button === '=') return symbols(calculatorResult(text) ?? text);

  const last = text.slice(-1);
  const pendingSign = /(^|[+−×÷])−$/.test(text);
  const operand = /(^|[+−×÷])(−?)((?:\d+\.?\d*|\.\d+)%?)$/.exec(text);
  let next = text;
  if (button === '±') {
    if (pendingSign) return text.slice(0, -1);
    const prefix = operand ? text.slice(0, -operand[3].length - operand[2].length) : text;
    next = prefix + (operand?.[2] ? '' : '−') + (operand?.[3] ?? '');
  } else if (operators.test(button)) {
    if (!text) return button === '−' ? '−' : '';
    if (pendingSign) return text;
    next = (operators.test(last) ? text.slice(0, -1) : text) + button;
  } else if (button === '%') {
    if (operand && last !== '%') next += '%';
  } else if (last !== '%') {
    const literal = operand?.[3] ?? '';
    if (button === '.' && !literal.includes('.')) next += literal ? '.' : '0.';
    if (/^\d$/.test(button)) next = (literal === '0' ? text.slice(0, -1) : text) + button;
  }
  // Keep the first over-limit key visible but invalid. Silently dropping it could
  // let '=' submit a different amount. Backspace and clear still work above.
  return next;
}
