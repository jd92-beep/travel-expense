import type { ErrorInfo, ReactNode } from 'react';
import { Component } from 'react';

export class ErrorBoundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  state = { error: null as Error | null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  componentDidCatch(error: any, info: ErrorInfo) {
    const msg = error instanceof Error ? error.message : String(error);
    console.warn('Travel Expense tab error', { message: msg, componentStack: info.componentStack });
  }

  render() {
    if (this.state.error) {
      return (
        <div className="card">
          <h2>呢個頁面暫時出錯</h2>
          <p className="muted">其他資料已保留，請重新載入或切換分頁。</p>
          <button className="secondary full-width" type="button" onClick={() => this.setState({ error: null })}>重新嘗試</button>
        </div>
      );
    }
    return this.props.children;
  }
}
