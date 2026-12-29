import { ChevronDown, FlaskConical, LoaderCircle } from 'lucide-react';
import { useId, useLayoutEffect, useRef, useState } from 'react';
import { AI_MODELS, DEFAULT_TRIP_UPDATE_MODEL_ID, DEFAULT_SCAN_VOICE_MODEL_ID } from '../../lib/constants';
import {
  redactedError,
  testAiModel,
} from '../../lib/credentialBroker';
import { isQuotaOrRateLimitError } from '../../../../contracts/ai-failure';
import { AUTOMATIC_ROUTE, DEFAULT_CHOICE, routeFor } from '../../lib/modelPolicy';
import type { AppState } from '../../lib/types';

export function aiModelLabel(modelId: string | undefined): string {
  if (modelId === AUTOMATIC_ROUTE) return '自動轉模型（免費優先，最後可收費）';
  const id = modelId && modelId !== DEFAULT_CHOICE ? modelId : DEFAULT_TRIP_UPDATE_MODEL_ID;
  return AI_MODELS.find((model) => model.id === id)?.name || '不適用，請重新選擇';
}

export function classifyModelScanError(error: unknown): 'quota' | 'unsupported' | 'retryable' {
  const message = redactedError(error);
  // Provider contract: 429/quota/daily-limit are hard stops — the model still exists,
  // so it stays in the list (flagged 限額) instead of being removed.
  if (isQuotaOrRateLimitError(error)) return 'quota';
  if (/not allowlisted|invalid model|model.*not.*(exist|found)|no longer|deprecated|unsupported/i.test(message)) return 'unsupported';
  return 'retryable';
}

export function AiModelField({
  label,
  task,
  value,
  state,
  hiddenModels,
  disabled,
  scanResults,
  onChange,
}: {
  label: string;
  task: 'scan' | 'voice' | 'email' | 'trip-update';
  value: string;
  state: AppState;
  hiddenModels: string[];
  disabled?: boolean;
  scanResults?: Record<string, 'ok' | 'quota' | 'failed'>;
  onChange: (value: string) => void;
}) {
  const groupId = useId();
  // Level 1: the category opens to show 自動 + providers. Level 2: a provider opens its models.
  const [open, setOpen] = useState(false);
  const [expanded, setExpanded] = useState<string[]>([]);
  const defaultId = task === 'scan' ? DEFAULT_SCAN_VOICE_MODEL_ID : DEFAULT_TRIP_UPDATE_MODEL_ID;
  const isDefault = !value || value === DEFAULT_CHOICE;
  const automatic = value === AUTOMATIC_ROUTE;
  const selectedId = isDefault ? defaultId : automatic ? routeFor(task)[0] : value;
  const selectedModel = AI_MODELS.find(model => model.id === selectedId && model.tasks.includes(task));
  const request = useRef<AbortController | null>(null);
  const [status, setStatus] = useState<'idle' | 'testing' | 'success' | 'error'>('idle');
  const [message, setMessage] = useState('');
  useLayoutEffect(() => {
    setStatus('idle');
    setMessage('');
    return () => { request.current?.abort(); request.current = null; };
  }, [value, disabled]);
  const runTest = async () => {
    if (!selectedModel || request.current || disabled) return;
    const controller = new AbortController();
    request.current = controller;
    const current = () => request.current === controller;
    setStatus('testing');
    setMessage('測試中');
    try {
      const modelName = await testAiModel(state, selectedId, current, undefined, controller.signal);
      if (!current()) return;
      setStatus('success');
      setMessage(`${modelName} 可用`);
    } catch (error) {
      if (!current()) return;
      setStatus('error');
      setMessage(`未能使用：${redactedError(error)}`);
    } finally {
      if (current()) request.current = null;
    }
  };
  const visibleModels = AI_MODELS.filter(model => model.tasks.includes(task) && (!hiddenModels.includes(model.id) || model.id === selectedId));
  const providers = [...new Set(visibleModels.map(model => model.providerId))];
  const choose = (id: string) => { setStatus('idle'); setMessage(''); onChange(id); };
  return (
    <div className={`ai-model-field${open ? ' is-open' : ''}`}>
      <button type="button" className="ai-model-category" aria-expanded={open} aria-controls={`${groupId}-body`} onClick={() => setOpen((current) => !current)}>
        <span className="ai-model-category-text">
          <strong>{label}</strong>
          <span className="ai-model-current">
            <em>{isDefault ? '預設' : automatic ? '自動' : selectedModel ? '已選' : '待選'}</em>
            <span>{automatic ? task === 'scan' ? 'Muse Spark → MiMo（可收費）' : '免費優先，最後可收費' : selectedModel?.name || '此功能不支援，請重新選擇'}</span>
          </span>
        </span>
        <ChevronDown size={18} className="ai-model-chevron" aria-hidden="true" />
      </button>
      <div id={`${groupId}-body`} className="ai-model-body" hidden={!open}>
        <fieldset className="ai-model-picker">
          <legend className="sr-only">{label}</legend>
          <label className={`ai-model-option is-auto${isDefault ? ' is-selected' : ''}`}><input type="radio" name={groupId} value={DEFAULT_CHOICE} checked={isDefault} onChange={() => choose(DEFAULT_CHOICE)} />預設（DeepSeek V4.1 Flash 1214）</label>
          <div className="ai-route">
            <label className={`ai-model-option${automatic ? ' is-selected' : ''}`}>
              <input type="radio" name={groupId} value={AUTOMATIC_ROUTE} checked={automatic} aria-describedby={`${groupId}-route`} onChange={() => choose(AUTOMATIC_ROUTE)} />
              自動轉模型（可收費）
            </label>
            <div id={`${groupId}-route`} className="ai-route-detail">
              <ol>
                {(task === 'scan' ? ['Muse Spark Contributor', 'MiMo-V2.6-Flash'] : ['Nemotron 3 Super', 'North Mini Code', 'Apodex Mini', 'Qwen3.7 Flash']).map(name => <li key={name}>{name}</li>)}
              </ol>
              {task === 'scan' ? '兩款均可能收費。' : '首三款免費，最後一款收費。'}
              啟用後，遇服務錯誤或無可用結果，會經 OpenRouter 將同一{task === 'scan' ? '張圖片' : '段文字'}交畀下一款。限額或逾時即停。
            </div>
          </div>
          {providers.map(provider => {
            const models = visibleModels.filter(model => model.providerId === provider);
            const providerOpen = expanded.includes(provider);
            const holdsSelection = !isDefault && !automatic && selectedModel?.providerId === provider;
            return <div key={provider} className="ai-provider-group">
              <button type="button" className="ai-provider-toggle" aria-expanded={providerOpen} aria-controls={`${groupId}-${provider}`} onClick={() => setExpanded(prev => providerOpen ? prev.filter(id => id !== provider) : [...prev, provider])}>
                <span>{models[0].providerName}</span>
                {holdsSelection && <small className="ai-provider-selected">已選</small>}
                <small className="ai-provider-count">{models.length} 款</small>
                <ChevronDown size={16} className="ai-model-chevron" aria-hidden="true" />
              </button>
              <div id={`${groupId}-${provider}`} className="ai-provider-models" hidden={!providerOpen}>
                {models.map(model => <label key={model.id} className={`ai-model-option${value === model.id ? ' is-selected' : ''}`}>
                  <input type="radio" name={groupId} value={model.id} checked={value === model.id} onChange={() => choose(model.id)} />
                  {model.name}{scanResults?.[model.id] === 'quota' ? '（限額）' : scanResults?.[model.id] === 'failed' ? '（上次未能連接）' : ''}
                </label>)}
              </div>
            </div>;
          })}
        </fieldset>
        <div className="ai-model-test-row">
          <button
            type="button"
            className="secondary compact ai-model-test-button"
            aria-label={automatic ? `只測試首個模型 · ${label}` : `測試 ${label}`}
            disabled={disabled || !selectedModel || status === 'testing'}
            onClick={() => void runTest()}
          >
            {status === 'testing' ? <LoaderCircle size={16} className="spin" /> : <FlaskConical size={16} />}
            {automatic ? '只測試首個模型' : '測試'}
          </button>
          <small className={`ai-model-test-status ${status}`} aria-live="polite">{message}</small>
        </div>
      </div>
    </div>
  );
}
