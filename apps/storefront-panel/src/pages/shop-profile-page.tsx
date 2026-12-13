import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { sfShopProfileSchema, type SfShopProfileInput, type SfShopProfileViewDto } from '@erp-platform/contracts';
import { Button, Card, CardContent, Input, Label, Skeleton, Textarea, toast } from '@erp-platform/ui';
import { api, errorText } from '../lib/api';
import { Page } from './page';

const EMPTY: Required<{ [K in keyof SfShopProfileInput]: string }> = { displayName: '', phone: '', whatsapp: '', address: '', privacyPolicy: '' };

/**
 * The shop's details the customer app shows (review batch 2, owner 2026-12-13): how to reach the shop, and the
 * privacy policy the app stores require — in the app and as a public link for the store listings.
 */
export function ShopProfilePage() {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const view = useQuery({ queryKey: ['shop-profile'], queryFn: () => api.get<SfShopProfileViewDto>('/panel/v1/shop-profile') });
  const [form, setForm] = useState(EMPTY);
  useEffect(() => {
    const p = view.data?.profile;
    if (p) setForm({ displayName: p.displayName ?? '', phone: p.phone ?? '', whatsapp: p.whatsapp ?? '', address: p.address ?? '', privacyPolicy: p.privacyPolicy ?? '' });
  }, [view.data]);
  const save = useMutation({
    mutationFn: (body: SfShopProfileInput) => api.put<SfShopProfileViewDto>('/panel/v1/shop-profile', body),
    onSuccess: (saved) => {
      queryClient.setQueryData(['shop-profile'], saved);
      toast.success(t('shop.saved'));
    },
    onError: (e) => toast.error(errorText(e)),
  });
  const body: SfShopProfileInput = { ...form };
  const parsed = sfShopProfileSchema.safeParse(body);
  const whatsappInvalid = !parsed.success && parsed.error.issues.some((i) => i.path[0] === 'whatsapp');
  const field = (key: keyof typeof EMPTY) => ({ id: key, value: form[key], onChange: (e: { target: { value: string } }) => setForm({ ...form, [key]: e.target.value }) });

  return (
    <Page title={t('shop.title')} hint={t('shop.hint')}>
      <Card>
        <CardContent className="space-y-4 p-5">
          {view.isLoading ? (
            <Skeleton className="h-40" />
          ) : (
            <form
              className="grid max-w-2xl gap-3"
              onSubmit={(e) => {
                e.preventDefault();
                save.mutate(body);
              }}
            >
              <div className="space-y-1">
                <Label htmlFor="displayName">{t('shop.displayName')}</Label>
                <Input {...field('displayName')} />
              </div>
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="space-y-1">
                  <Label htmlFor="phone">{t('shop.phone')}</Label>
                  <Input {...field('phone')} dir="ltr" inputMode="tel" />
                </div>
                <div className="space-y-1">
                  <Label htmlFor="whatsapp">{t('shop.whatsapp')}</Label>
                  <Input {...field('whatsapp')} dir="ltr" inputMode="tel" placeholder="01XXXXXXXXX" aria-invalid={whatsappInvalid} />
                  {whatsappInvalid && <p className="text-xs text-danger">{t('shop.whatsappInvalid')}</p>}
                </div>
              </div>
              <div className="space-y-1">
                <Label htmlFor="address">{t('shop.address')}</Label>
                <Input {...field('address')} />
              </div>
              <div className="space-y-1">
                <div className="flex items-center justify-between gap-2">
                  <Label htmlFor="privacyPolicy">{t('shop.privacyPolicy')}</Label>
                  <Button type="button" size="sm" variant="outline" onClick={() => setForm({ ...form, privacyPolicy: view.data?.defaultPrivacyPolicy ?? '' })}>
                    {t('shop.useDefaultPolicy')}
                  </Button>
                </div>
                <Textarea {...field('privacyPolicy')} rows={14} placeholder={view.data?.defaultPrivacyPolicy} />
                <p className="text-xs text-muted-foreground">{t('shop.policyHint')}</p>
              </div>
              {view.data && (
                <p className="text-sm">
                  {t('shop.privacyUrl')}{' '}
                  <a className="text-primary underline" dir="ltr" href={view.data.privacyUrl} target="_blank" rel="noreferrer">
                    {view.data.privacyUrl}
                  </a>
                </p>
              )}
              <div>
                <Button type="submit" disabled={!parsed.success || save.isPending}>
                  {t('common.save')}
                </Button>
              </div>
            </form>
          )}
        </CardContent>
      </Card>
    </Page>
  );
}
