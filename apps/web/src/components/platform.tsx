'use client';
import { useMe } from './me';
import { Badge, Button, Dialog, Secret } from './ui';

export interface Plan { id: string; name: string; is_active: boolean; max_users: number }
export interface NewLogin { title: string; email: string; temporary_password: string }
/** The only time a temporary password is shown. */
export function LoginGiven({ login, onClose }: { login: NewLogin; onClose: () => void }) {
  const { t } = useMe();
  return <Dialog title={login.title} onClose={onClose}><div className="space-y-4"><p>{t('Sign in at')} <strong dir="ltr">{location.origin}</strong> {t('with')} <strong dir="ltr">{login.email}</strong> {t('and this temporary password:')}</p><Secret value={login.temporary_password} /><p className="text-muted">{t('Give it to them now; it is not shown again. They choose their own password when they sign in.')}</p><div className="flex justify-end"><Button variant="primary" onClick={onClose}>{t('Done')}</Button></div></div></Dialog>;
}
export function Ends({ on }: { on: string | null }) {
  const { t, date, today } = useMe();
  if (!on) return <span className="text-muted">{t('No end date')}</span>;
  const day = on.slice(0, 10);
  const left = (Date.parse(day) - Date.parse(today)) / 86_400_000;
  return <span className="whitespace-nowrap">{date(`${day}T12:00:00Z`)}{left <= 30 && <span className="ms-1.5"><Badge tone={left < 0 ? 'red' : 'amber'}>{t(left < 0 ? 'Ended' : 'Ending')}</Badge></span>}</span>;
}
