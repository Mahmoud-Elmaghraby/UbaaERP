import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Navigate } from 'react-router';
import type { SfStaffSessionDto } from '@erp-platform/contracts';
import { Button, Card, CardContent, CardHeader, CardTitle, Input, Label } from '@erp-platform/ui';
import { api, errorText } from '../lib/api';
import { useSession } from '../lib/session';

export function LoginPage() {
  const { t } = useTranslation();
  const session = useSession();
  const [store, setStore] = useState(session.store ?? '');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  if (session.token) return <Navigate to="/orders" replace />;

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const slug = store.trim().toLowerCase();
      const result = await api.post<SfStaffSessionDto>('/panel/v1/auth/login', { email, password }, slug);
      session.signIn(slug, result.accessToken, result.staff.name);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex min-h-screen items-center justify-center bg-background p-4">
      <Card className="w-full max-w-sm">
        <CardHeader>
          <CardTitle>{t('login.title')}</CardTitle>
        </CardHeader>
        <CardContent>
          <form className="space-y-4" onSubmit={submit}>
            <div className="space-y-1">
              <Label htmlFor="store">{t('login.store')}</Label>
              <Input id="store" dir="ltr" value={store} onChange={(e) => setStore(e.target.value)} placeholder={t('login.storeHint')} required />
            </div>
            <div className="space-y-1">
              <Label htmlFor="email">{t('login.email')}</Label>
              <Input id="email" dir="ltr" type="email" value={email} onChange={(e) => setEmail(e.target.value)} required />
            </div>
            <div className="space-y-1">
              <Label htmlFor="password">{t('login.password')}</Label>
              <Input id="password" dir="ltr" type="password" value={password} onChange={(e) => setPassword(e.target.value)} required />
            </div>
            {error && <p className="text-sm text-danger">{error}</p>}
            <Button type="submit" className="w-full" disabled={busy}>
              {t('login.submit')}
            </Button>
          </form>
        </CardContent>
      </Card>
    </div>
  );
}
