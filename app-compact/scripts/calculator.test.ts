import assert from 'node:assert/strict';
import { calculatorResult, evaluateExpression, pressCalculatorKey } from '../src/lib/calculator.ts';

const type = (keys: string, initial = '') => [...keys].reduce(pressCalculatorKey, initial);

assert.equal(type('1-2='), '−1');
assert.equal(type('+3=', '−1'), '2');
assert.equal(type('2+3*4='), '14');
assert.equal(type('24/3/2='), '4');
assert.equal(type('1.25+.75='), '2');
assert.equal(type('0.1+0.2='), '0.3');
assert.equal(type('0.3−0.1−0.2='), '0');
assert.equal(type('1÷3×3='), '1');
assert.equal(type('1÷6='), '0.1666666667');
assert.equal(calculatorResult('−5÷2'), '-2.5');
assert.equal(type('3±×4='), '−12');
assert.equal(type('3×4±='), '−12');
assert.equal(type('6÷±2='), '−3');
assert.equal(type('5−2±='), '7');
assert.equal(type('±.5±='), '0.5');
assert.equal(type('200+10%='), '220');
assert.equal(type('200−10%='), '180');
assert.equal(type('200×10%='), '20');
assert.equal(type('200÷10%='), '2000');
assert.equal(type('50%='), '0.5');
assert.equal(type('40+60+10%−5%='), '104.5');
assert.equal(type('12×3+5%='), '37.8');
assert.equal(type('200+10%⌫⌫5%='), '230');

// Crossing a half-cent threshold during intermediate rounding must not change the total.
assert.equal(calculatorResult('1.00499999999+0', 10), '1.005');
assert.equal(calculatorResult('1.00499999999+0', 2), '1');
assert.equal(calculatorResult('100000000−0.005000001', 2), '99999999.99');
assert.equal(calculatorResult('1.005+0', 2), '1.01');
assert.equal(calculatorResult('−1.005+0', 2), '-1.01');
assert.equal(calculatorResult('1÷3×3', 2), '1');
assert.equal(calculatorResult('49.5+10%', 2), '54.45');
assert.equal(calculatorResult('0.001÷3', 2), '0');
assert.equal(calculatorResult('−0.001', 2), '0');
assert.equal(calculatorResult('1÷0', 2), null);

assert.equal(type('00.1.2'), '0.12');
assert.equal(type('2+×3='), '6');
assert.equal(type('1/0='), '1÷0');
assert.equal(type('1÷0=⌫2='), '0.5');
assert.equal(type('123+45C'), '');
assert.equal(type('1+2→'), '1+2');
assert.equal(evaluateExpression(''), 0);
assert.equal(evaluateExpression('10+5×'), 15);
assert.equal(evaluateExpression('4÷−'), 4);
assert.ok(Number.isNaN(evaluateExpression('2÷0')));
assert.ok(Number.isNaN(evaluateExpression('1+foo')));
assert.equal(type('10+='), '10+');
const tooLong = type('1+'.repeat(63) + '100');
assert.equal(calculatorResult(tooLong), null);
assert.equal(type('=', tooLong), tooLong);
assert.equal(type('⌫=', tooLong), '73');
assert.equal(calculatorResult('9007199254740991'), '9007199254740991');
for (const bad of ['', '.', '−', '10+', '10+−', '3××4', '1..5', '0÷0', '1÷−0', '1÷0%',
  '1.2.3', '1e6', '1,234', '5%%', 'NaN', 'Infinity', '1 + 2', '1\n', '(2+3)', '9'.repeat(129),
  '9007199254740991+1', '999999999×999999999', '0.00000000001']) {
  assert.equal(calculatorResult(bad), null, bad);
}

console.log('Calculator arithmetic and keypad tests passed.');
