import type { ReactNode } from 'react';
import { Eye, EyeOff, KeyRound, Link2, ShieldCheck, Sparkles } from 'lucide-react';
import { CloudLogin, type LoginPageProps } from '../../../contracts/ui/CloudLogin';
import type { useSupabaseAuth } from '../lib/supabase';

import './account-entry.css';

function EntryPage({ label, title, hint, children }: LoginPageProps) {
  return <main className="account-entry">
    <section aria-label={label} className="account-card">
      <header role={children ? undefined : 'status'}>
        <strong><ShieldCheck size={19} aria-hidden="true" />Travel Expense</strong>
        <h1>{title}</h1>
        <p>{hint}</p>
      </header>
      {children}
    </section>
  </main>;
}

const icons = { Eye, EyeOff, KeyRound, Link2, ShieldCheck, Sparkles };

export function SupabaseGate({ auth, children, invitation }: {
  auth: ReturnType<typeof useSupabaseAuth>;
  children: ReactNode;
  invitation?: ReactNode;
}) {
  if (!auth.configured) return <>{children}</>;
  if (auth.loading) return <EntryPage label="Supabase reconnect" title="連接旅程雲端" hint="正在確認你嘅登入狀態。" />;
  if (auth.session?.user?.id) return <>{children}</>;
  return <CloudLogin auth={auth} icons={icons} Page={EntryPage} invitation={invitation} />;
}
