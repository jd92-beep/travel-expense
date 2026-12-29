import { useEffect, useRef, useState } from 'react';

type Task = 'ledger' | 'journal';

export function LedgerLab() {
  const [running, setRunning] = useState<Task>();
  const [result, setResult] = useState('');
  const run = useRef(0);
  useEffect(() => () => { run.current++; }, []);

  async function measure(task: Task) {
    const request = ++run.current;
    setRunning(task);
    setResult('正在檢查…');
    try {
      // Import only after an explicit action. No ledger, session, persistence
      // adapter, navigation callback or network client is passed to the lab.
      const lab = await import('../ledger-lab');
      if (run.current !== request) return;
      if (task === 'ledger') {
        const { elapsed, count, rows } = lab.benchmarkLedger();
        setResult(`核對完成：${count} 筆總額一致，首頁 ${rows} 筆。20 次篩選及統計共 ${elapsed} 毫秒。`);
      } else {
        const { attempts } = lab.exerciseJournal();
        setResult(`舊回應未覆蓋新編輯。模擬 500 錯誤在 ${attempts} 次後停止；版本衝突仍待處理。`);
      }
    } catch {
      if (run.current === request) setResult('未能完成核對，請重試。旅程資料未有更改。');
    } finally {
      if (run.current === request) setRunning(undefined);
    }
  }

  return <section aria-label="離線模擬">
    <p>只在記憶體使用模擬資料，不會寫入旅程、上載資料或改變網絡設定。</p>
    <div className="action-row wrap">
      <button type="button" className="secondary" disabled={!!running}
        onClick={() => void measure('ledger')}>核對 1,000 筆模擬紀錄</button>
      <button type="button" className="secondary" disabled={!!running}
        onClick={() => void measure('journal')}>模擬延遲與重試上限</button>
    </div>
    <p role="status">{result}</p>
  </section>;
}
