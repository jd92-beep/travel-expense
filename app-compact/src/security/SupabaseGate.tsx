import type { ReactNode } from 'react';
import { Eye, EyeOff, KeyRound, Link2, ShieldCheck, Sparkles } from 'lucide-react';
import { CloudLogin } from '../../../contracts/ui/CloudLogin';
import type { useSupabaseAuth } from '../lib/supabase';
import { EntryPage } from './EntryPage';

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
