import { AccountActions } from '../../../../contracts/ui/AccountActions';
import type { ExitAction } from '../../../../contracts/account-exit';
import { PasswordUpdate } from '../../../../contracts/ui/PasswordUpdate';
import { Eye as ShowPassword, EyeOff as HidePassword, KeyRound, LogOut, Trash2, UserMinus } from 'lucide-react';
import { AccordionCard } from '../../components/AccordionCard';
import { GlassCard } from '../../components/ui';
import type { SettingsContext } from './shared';

export function AccountSection({ ctx, updatePassword, onSignOut, onSignOutClick, onExit }: {
  ctx: SettingsContext; updatePassword?: (password: string) => Promise<void>; onSignOut?: () => Promise<void> | void;
  onSignOutClick: () => Promise<void>; onExit?: ExitAction;
}) {
  const { state, busy, setBusy, cloudSyncAvailable, userEmail } = ctx;
  if (!cloudSyncAvailable || !updatePassword) return null;
  return (
    <AccordionCard id="settings-supabase-account" eyebrow="帳號" title="雲端帳號與密碼設定" icon={<KeyRound />} defaultOpen={false}>
      <div className="settings-auth-layout">
        <GlassCard className="settings-account-card">
          <div className="settings-account-copy">
            <strong>{userEmail || 'Supabase 帳號'}</strong>
          </div>
          <div className="settings-account-actions">
            {onSignOut && (
              <button className="secondary" type="button" disabled={!!busy} onClick={() => {
                if (window.confirm('確定喺呢部裝置登出？其他裝置唔會受影響。')) void onSignOutClick();
              }} aria-label="登出 Supabase">
                <LogOut size={18} /> 登出
              </button>
            )}
          </div>
        </GlassCard>
        <PasswordUpdate update={updatePassword} busy={!!busy} setBusy={setBusy} icons={{ Eye: ShowPassword, EyeOff: HidePassword }} />
        {onExit && <AccountActions hasChecklists state={state} email={userEmail} busy={!!busy} onExit={onExit}
          deviceIcon={<Trash2 size={18} />} accountIcon={<UserMinus size={18} />} />}
      </div>
    </AccordionCard>
  );
}
