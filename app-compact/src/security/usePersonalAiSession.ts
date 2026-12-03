import { useEffect, useState } from 'react';
import type { Session } from '@supabase/supabase-js';
import { aiSessionScope } from '../lib/credentialBroker';
import { getSupabaseClient } from '../lib/supabase';

export function usePersonalAiSession() {
  const [session, setSession] = useState<Session | null>(null);
  useEffect(() => {
    const client = getSupabaseClient();
    if (!client) return;
    const {data} = client.auth.onAuthStateChange((_event, next) => setSession(aiSessionScope(next) ? next : null));
    return () => data.subscription.unsubscribe();
  }, []);
  return session;
}
