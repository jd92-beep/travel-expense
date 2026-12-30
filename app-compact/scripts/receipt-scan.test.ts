import assert from 'node:assert/strict';
import { readPrintedReceipt, scanAmount, scanFields, scanRow } from '../../contracts/receipt-scan';

for (const [total, expected, currency] of [
  ['HK$ 18.0',18,'HKD'], ['12港元',12,'HKD'], ['€1.234,56',1234.56,'EUR'],
  ['1 234,80 zł',1234.8,'PLN'], ['CHF 1’005.20',1005.2,'CHF'], ['-£7.45',-7.45,'GBP'],
  ['CZK 45,00',45,'CZK'], ['１２３円',123,'JPY'],
] as const) {
  const row = scanFields({total});
  assert.equal(row.total,expected);
  assert.equal(row.currency,currency);
}
for (const invalid of ['1€2','4.00 9.00','XYZ 4','12 EUR 9','4 apples']) assert.equal(scanAmount(invalid),0);
assert.equal(scanFields({total:'$12'}).currency,undefined);
assert.equal(scanFields({total:'US$12',currency:'HKD'}).currency,undefined);
assert.equal(scanFields({date:'31/02/2026'}).date,'');
assert.equal(scanFields({date:'07/08/2026',currency:'EUR'}).date,'2026-08-07');
assert.equal(scanFields({date:'07/08/2026'}).date,'');
assert.equal(scanRow([{total:1},{total:2}]),null);
assert.equal(scanRow({receipts:[{amount:15}]})?.amount,15);
const line = (text:string,x:number,y:number) => ({ text,x,y,height:20 });
const local = readPrintedReceipt([
  line('Harbour Café',5,0),line('18/09/2026 09:20',0,40),line('Tea $18',0,70),
  line('$18.0',130,104),line('總數',10,100),line('八達通付款',10,140),
  line('$18.0',120,145),line('取餐號碼 789',0,200),
]);
assert.deepEqual([local.total,local.currency,local.payment,local.date,local.time,local.store],
  [18,'HKD','octopus','2026-09-18','09:20','Harbour Café']);
console.log('Independent receipt currencies, dates, local layout and ambiguous totals passed');
