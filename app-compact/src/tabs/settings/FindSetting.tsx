import { useId, useState } from 'react';
import { ArrowRight, Search, X } from 'lucide-react';

// Fixed vocabulary, never indexed from a user's ledger, notes or email address.
const destinations = [
  ['trip', '旅程管理器', '切換、新增、編輯、封存旅程', 'trip budget destination archive edit 名稱 日期 預算 刪除 複製 城市'],
  ['people', '旅伴與分帳', '成員、付款人及分帳比例', '同行 攤分 平分 分錢 家人 share split people 百分比'],
  ['exchange-rates', '匯率設定', '自動更新或固定匯率', '外幣 外匯 兌換 貨幣 匯價 換錢 rate exchange currency fx hkd jpy usd'],
  ['trip-sharing', '旅程共享', '邀請、權限與離開共享旅程', '分享 加入 邀請碼 連結 同行 協作 退出 share invite'],
  ['trip-tools', '旅程工具', '航班、住宿、清單、地圖與日曆', '同步 狀態 sync 酒店 機票 行李 小遊戲 行程 匯出 ics calendar map flight hotel'],
  ['trip-update', 'AI 行程更新', '貼上行程或預訂，整理後再確認', '規劃 匯入 電郵 itinerary import email'],
  ['data', '資料管理', '備份、還原、匯出及本機資料', '記錄 紀錄 收據 報告 試算表 匯入 下載 清除 重設 刪除 相片 匯出 backup restore export csv zip json excel reset'],
  ['theme', '外觀主題', '切換主題與配色', '背景 風格 顏色 主題 theme style color palette'],
  ['ai-models', 'AI 模型選擇', '掃描、語音、電郵與行程模型', '人工智能 收據 圖片 辨識 測試 ai model ocr email'],
  ['supabase-account', '雲端帳號與密碼', '更改密碼、登出或刪除帳號', '登入 退出 私隱 帳戶 account password login sign out'],
  ['credentials', '進階連線', '連接個人 Notion 備份', '鏡像 資料庫 連結 同步 授權 mirror broker'],
];

const normalize = (text: string) => text.normalize('NFKC').toLowerCase().replace(/[\s／、·/]+/g, '');

const index = destinations.map(([slug, title, detail, tokens]) => ({
  slug, title, detail,
  fields: [title, detail, ...tokens.split(' ')].map(normalize),
}));

// Enter follows the highest-ranked visible destination, not the first alias
// in the catalog. Do not concatenate unrelated words into accidental matches.
function rank(fields: string[], query: string) {
  if (fields[0] === query) return 0;
  if (fields[0].includes(query)) return 1;
  if (fields[1].includes(query)) return 2;
  if (fields.includes(query)) return 3;
  return fields.some(field => field.includes(query)) ? 4 : -1;
}

export function FindSetting({ open, account }: { open: (id: string) => void; account: boolean }) {
  const [text, setText] = useState('');
  const id = useId();
  const query = normalize(text);
  const results = query ? index
    .filter(item => account || item.slug !== 'supabase-account')
    .map(item => ({ ...item, score: rank(item.fields, query) }))
    .filter(item => item.score >= 0)
    .sort((a, b) => a.score - b.score) : [];

  function goTo(slug: string) {
    setText('');
    open('settings-' + slug);
  }
  function reset() {
    setText('');
    document.getElementById(id)?.focus({ preventScroll: true });
  }

  return <div role="search" aria-label="搜尋設定" className="find-setting">
    <div className="find-field">
      <Search size={18} aria-hidden="true" />
      <input type="search" id={id} aria-label="搜尋設定" maxLength={80} spellCheck={false} value={text} autoComplete="off"
        placeholder="搜尋設定，例如匯率、分帳、備份" enterKeyHint="search"
        onChange={event => setText(event.currentTarget.value)}
        onKeyDown={event => {
          if (event.nativeEvent.isComposing || event.keyCode === 229) return;
          if (event.key === 'Escape' && text) { event.preventDefault(); reset(); }
          if (event.key === 'Enter' && results.length) { event.preventDefault(); goTo(results[0].slug); }
        }} />
      {text && <button type="button" className="find-clear" aria-label="清除搜尋" onClick={reset}><X size={17} /></button>}
    </div>
    <span className="find-count" role="status">{query && (results.length
      ? `找到 ${results.length} 項設定` : '找不到相符設定。試試「備份」或「匯率」。')}</span>
    {!!results.length && <div className="find-links">
      {results.map(({ slug, title, detail }) => <button key={slug} type="button"
        aria-label={'前往' + title} onClick={() => goTo(slug)}>
        <span><b>{title}</b><small>{detail}</small></span><ArrowRight size={16} />
      </button>)}
    </div>}
  </div>;
}
