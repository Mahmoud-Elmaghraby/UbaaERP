import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  AppSettingEntryDto,
  BranchDto,
  CreateBranchDto,
  CreateCurrencyDto,
  CreateDocumentTemplateDto,
  CreateExchangeRateDto,
  CreateNumberingSequenceDto,
  CreateTaxRuleDto,
  CurrencyDto,
  CustomFieldDefinitionDto,
  DocumentTemplateDto,
  ExchangeRateDto,
  FeatureToggleDto,
  NumberingSequenceDto,
  TaxRuleDto,
  TenantSettingsDto,
  UpdateAppSettingsDto,
  UpdateCurrencyDto,
  UpdateDocumentTemplateDto,
  UpdateFeatureToggleDto,
  UpdateNumberingSequenceDto,
  UpdateTaxRuleDto,
  UpdateTenantSettingsDto,
} from '@erp-platform/contracts';

import { apiDelete, apiGet, apiPatch, apiPost, apiUpload } from '../../lib/api-client';
import { useAppSettingsQuery } from '../../lib/app-settings';

export function useBranches() {
  return useQuery({ queryKey: ['branches'], queryFn: () => apiGet<BranchDto[]>('/branches') });
}

export function useCreateBranch() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: CreateBranchDto) => apiPost<BranchDto>('/branches', input),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['branches'] }),
  });
}

export function useCustomFieldDefinitions(entityType: string) {
  return useQuery({
    queryKey: ['custom-field-definitions', entityType],
    queryFn: () =>
      apiGet<CustomFieldDefinitionDto[]>(
        `/custom-field-definitions?entityType=${encodeURIComponent(entityType)}`,
      ),
  });
}

// --- General (tenant_settings) --------------------------------------------

export function useTenantSettings() {
  return useQuery({ queryKey: ['tenant-settings'], queryFn: () => apiGet<TenantSettingsDto>('/settings') });
}

/**
 * The company's own (ledger) currency from Settings — THE fallback for any
 * document whose party has no default currency. Never hard-code one ('SAR',
 * 'EGP'…). Empty string while settings load.
 */
export function useBaseCurrency(): string {
  return useTenantSettings().data?.currencyCode ?? '';
}

export function useUpdateTenantSettings() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: UpdateTenantSettingsDto) => apiPatch<TenantSettingsDto>('/settings', input),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['tenant-settings'] }),
  });
}

/** Company logo (printed on every document): upload replaces, delete removes. */
export function useCompanyLogo() {
  const queryClient = useQueryClient();
  const onSuccess = () => queryClient.invalidateQueries({ queryKey: ['tenant-settings'] });
  const upload = useMutation({
    mutationFn: (file: File) => {
      const form = new FormData();
      form.append('logo', file);
      return apiUpload<TenantSettingsDto>('/settings/logo', form);
    },
    onSuccess,
  });
  const remove = useMutation({ mutationFn: () => apiDelete<TenantSettingsDto>('/settings/logo'), onSuccess });
  return { upload, remove };
}

// --- Numbering sequences ---------------------------------------------------

export function useNumberingSequences() {
  return useQuery({
    queryKey: ['numbering-sequences'],
    queryFn: () => apiGet<NumberingSequenceDto[]>('/numbering-sequences'),
  });
}

export function useCreateNumberingSequence() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: CreateNumberingSequenceDto) =>
      apiPost<NumberingSequenceDto>('/numbering-sequences', input),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['numbering-sequences'] }),
  });
}

export function useUpdateNumberingSequence() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, input }: { id: string; input: UpdateNumberingSequenceDto }) =>
      apiPatch<NumberingSequenceDto>(`/numbering-sequences/${id}`, input),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['numbering-sequences'] }),
  });
}

export function useDeleteNumberingSequence() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => apiDelete<void>(`/numbering-sequences/${id}`),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['numbering-sequences'] }),
  });
}

// --- Document templates -----------------------------------------------------

export function useDocumentTemplates() {
  return useQuery({
    queryKey: ['document-templates'],
    queryFn: () => apiGet<DocumentTemplateDto[]>('/document-templates'),
  });
}

export function useCreateDocumentTemplate() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: CreateDocumentTemplateDto) =>
      apiPost<DocumentTemplateDto>('/document-templates', input),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['document-templates'] }),
  });
}

export function useUpdateDocumentTemplate() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, input }: { id: string; input: UpdateDocumentTemplateDto }) =>
      apiPatch<DocumentTemplateDto>(`/document-templates/${id}`, input),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['document-templates'] }),
  });
}

export function useDeleteDocumentTemplate() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => apiDelete<void>(`/document-templates/${id}`),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['document-templates'] }),
  });
}

// --- Tax rules ---------------------------------------------------------------

export function useTaxRules() {
  return useQuery({ queryKey: ['tax-rules'], queryFn: () => apiGet<TaxRuleDto[]>('/tax-rules') });
}

/** True once the tenant has an active tax rule; undefined while loading (nav treats that as "no"). */
export function useTaxesActive(): boolean {
  const { data } = useTaxRuleLookup();
  return (data?.length ?? 0) > 0;
}

/** Active tax rules for invoice, product and party forms (GET /tax-rules/lookup — not settings-only). */
export function useTaxRuleLookup() {
  return useQuery({
    queryKey: ['tax-rules', 'lookup'],
    queryFn: () => apiGet<TaxRuleDto[]>('/tax-rules/lookup'),
    staleTime: 60_000,
  });
}

export function useCreateTaxRule() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: CreateTaxRuleDto) => apiPost<TaxRuleDto>('/tax-rules', input),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['tax-rules'] }),
  });
}

export function useUpdateTaxRule() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, input }: { id: string; input: UpdateTaxRuleDto }) =>
      apiPatch<TaxRuleDto>(`/tax-rules/${id}`, input),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['tax-rules'] }),
  });
}

export function useDeleteTaxRule() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => apiDelete<void>(`/tax-rules/${id}`),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['tax-rules'] }),
  });
}

// --- Feature toggles (Layer 2 self-service, platform-flexibility-strategy.md) ---

export function useFeatureToggles(enabled = true) {
  return useQuery({
    queryKey: ['feature-toggles'],
    queryFn: () => apiGet<FeatureToggleDto[]>('/feature-toggles'),
    enabled,
  });
}

export function useUpdateFeatureToggle() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ featureKey, input }: { featureKey: string; input: UpdateFeatureToggleDto }) =>
      apiPatch<FeatureToggleDto>(`/feature-toggles/${encodeURIComponent(featureKey)}`, input),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['feature-toggles'] }),
  });
}

/** Settings › Currencies — every currency picker reads this. */
export function useCurrencies() {
  return useQuery({ queryKey: ['currencies'], queryFn: () => apiGet<CurrencyDto[]>('/currencies'), staleTime: 5 * 60_000 });
}

export function useSaveCurrency() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (args: { code?: string; input: CreateCurrencyDto | UpdateCurrencyDto }) =>
      args.code
        ? apiPatch<CurrencyDto>(`/currencies/${args.code}`, args.input)
        : apiPost<CurrencyDto>('/currencies', args.input),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['currencies'] }),
  });
}

export function useExchangeRates(enabled: boolean) {
  return useQuery({ queryKey: ['exchange-rates'], queryFn: () => apiGet<ExchangeRateDto[]>('/exchange-rates'), enabled });
}

export function useCreateExchangeRate() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: CreateExchangeRateDto) => apiPost<ExchangeRateDto>('/exchange-rates', input),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['exchange-rates'] }),
  });
}

// --- Settings hub store (APP_SETTINGS, /app-settings) ------------------------

/** Same query as the screens that apply the settings (lib/app-settings). */
export const useAppSettings = useAppSettingsQuery;

export function useUpdateAppSettings() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: UpdateAppSettingsDto) => apiPatch<AppSettingEntryDto[]>('/app-settings', input),
    onSuccess: (entries) => queryClient.setQueryData(['app-settings'], entries),
  });
}

