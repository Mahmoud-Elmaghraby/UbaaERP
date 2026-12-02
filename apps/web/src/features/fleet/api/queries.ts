import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  CreateRentContractDto,
  GenerateRentChargesResultDto,
  RentChargeDto,
  RentContractChangeDto,
  RentContractDto,
  UpdateRentChargeDto,
  UpdateRentContractDto,
  VehicleCostReportDto,
  AssignVehicleDriverDto,
  CreateFleetStationBillDto,
  CreateVehicleFuelLogDto,
  FleetSettingsDto,
  FleetStationBillDto,
  UpdateFleetSettingsDto,
  VehicleFuelDefaultsDto,
  VehicleFuelLogDto,
  VehicleFuelSummaryDto,
  VoidFleetCostDto,
  CreateVehicleDocumentDto,
  CreateVehicleDto,
  CreateVehicleOdometerReadingDto,
  CreateVehicleServicePlanDto,
  CreateVehicleServiceRecordDto,
  CreateVehicleServiceTypeDto,
  FleetAlertDto,
  FleetOptionsDto,
  RenewVehicleDocumentDto,
  UpdateVehicleDocumentDto,
  UpdateVehicleDto,
  UpdateVehicleServicePlanDto,
  UpdateVehicleServiceTypeDto,
  VehicleDocumentDto,
  VehicleDriverDto,
  VehicleDto,
  VehicleOdometerReadingDto,
  VehicleServicePlanDto,
  VehicleServiceRecordDto,
  VehicleServiceTypeDto,
  CreateVehicleTripDto,
  MarkTripDeliveryDto,
  TripDeliveryCandidateDto,
  TripOutDto,
  TripReturnDto,
  VehicleTripDto,
} from '@erp-platform/contracts';

import { apiDelete, apiGet, apiPatch, apiPost } from '../../../lib/api-client';

/** Light fleet (migration 0160). Every write invalidates the whole ['fleet'] cache: alerts depend on everything. */
function query(params: Record<string, string | boolean | undefined>): string {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== '' && v !== false) q.set(k, String(v));
  const text = q.toString();
  return text ? `?${text}` : '';
}

function useFleetMutation<TArgs, TResult>(fn: (args: TArgs) => Promise<TResult>) {
  const queryClient = useQueryClient();
  return useMutation({ mutationFn: fn, onSuccess: () => queryClient.invalidateQueries({ queryKey: ['fleet'] }) });
}

// ── vehicles ──

export function useVehicles(params: { search?: string; status?: string; includeRetired?: boolean } = {}) {
  return useQuery({ queryKey: ['fleet', 'vehicles', params], queryFn: () => apiGet<VehicleDto[]>(`/vehicles${query(params)}`) });
}

export function useVehicle(id: string | undefined) {
  return useQuery({ queryKey: ['fleet', 'vehicle', id], queryFn: () => apiGet<VehicleDto>(`/vehicles/${id}`), enabled: Boolean(id) });
}

export function useFleetOptions(enabled = true) {
  return useQuery({ queryKey: ['fleet', 'options'], queryFn: () => apiGet<FleetOptionsDto>('/vehicles/options'), enabled, staleTime: 30_000 });
}

export function useSaveVehicle() {
  return useFleetMutation(({ id, input }: { id?: string; input: CreateVehicleDto | UpdateVehicleDto }) =>
    id ? apiPatch<VehicleDto>(`/vehicles/${id}`, input) : apiPost<VehicleDto>('/vehicles', input),
  );
}

export function useFleetAlerts(vehicleId?: string) {
  return useQuery({
    queryKey: ['fleet', 'alerts', vehicleId ?? 'all'],
    queryFn: () => apiGet<FleetAlertDto[]>(vehicleId ? `/vehicles/${vehicleId}/alerts` : '/vehicles/alerts'),
  });
}

// ── drivers / odometer ──

export function useVehicleDrivers(vehicleId: string) {
  return useQuery({ queryKey: ['fleet', 'drivers', vehicleId], queryFn: () => apiGet<VehicleDriverDto[]>(`/vehicles/${vehicleId}/drivers`) });
}

export function useAssignDriver(vehicleId: string) {
  return useFleetMutation((input: AssignVehicleDriverDto) => apiPost<VehicleDriverDto[]>(`/vehicles/${vehicleId}/drivers`, input));
}

export function useOdometerLog(vehicleId: string) {
  return useQuery({ queryKey: ['fleet', 'odometer', vehicleId], queryFn: () => apiGet<VehicleOdometerReadingDto[]>(`/vehicles/${vehicleId}/odometer`) });
}

export function useAddOdometerReading(vehicleId: string) {
  return useFleetMutation((input: CreateVehicleOdometerReadingDto) => apiPost<VehicleOdometerReadingDto[]>(`/vehicles/${vehicleId}/odometer`, input));
}

export function useDeleteOdometerReading(vehicleId: string) {
  return useFleetMutation((readingId: string) => apiDelete(`/vehicles/${vehicleId}/odometer/${readingId}`));
}

// ── renewals ──

export function useVehicleDocuments(params: { vehicleId?: string; kind?: string; includeRenewed?: boolean } = {}) {
  return useQuery({ queryKey: ['fleet', 'documents', params], queryFn: () => apiGet<VehicleDocumentDto[]>(`/vehicle-documents${query(params)}`) });
}

export function useSaveVehicleDocument() {
  return useFleetMutation(({ id, input }: { id?: string; input: CreateVehicleDocumentDto | UpdateVehicleDocumentDto }) =>
    id ? apiPatch<VehicleDocumentDto>(`/vehicle-documents/${id}`, input) : apiPost<VehicleDocumentDto>('/vehicle-documents', input),
  );
}

export function useRenewVehicleDocument() {
  return useFleetMutation(({ id, input }: { id: string; input: RenewVehicleDocumentDto }) => apiPost<VehicleDocumentDto>(`/vehicle-documents/${id}/renew`, input));
}

export function useDeleteVehicleDocument() {
  return useFleetMutation((id: string) => apiDelete(`/vehicle-documents/${id}`));
}

// ── maintenance ──

export function useServiceTypes() {
  return useQuery({ queryKey: ['fleet', 'service-types'], queryFn: () => apiGet<VehicleServiceTypeDto[]>('/vehicle-service-types'), staleTime: 60_000 });
}

export function useSaveServiceType() {
  return useFleetMutation(({ id, input }: { id?: string; input: CreateVehicleServiceTypeDto | UpdateVehicleServiceTypeDto }) =>
    id ? apiPatch<VehicleServiceTypeDto>(`/vehicle-service-types/${id}`, input) : apiPost<VehicleServiceTypeDto>('/vehicle-service-types', input),
  );
}

export function useDeleteServiceType() {
  return useFleetMutation((id: string) => apiDelete(`/vehicle-service-types/${id}`));
}

export function useServicePlans(vehicleId?: string) {
  return useQuery({
    queryKey: ['fleet', 'plans', vehicleId ?? 'all'],
    queryFn: () => apiGet<VehicleServicePlanDto[]>(vehicleId ? `/vehicles/${vehicleId}/plans` : '/vehicle-service-plans'),
  });
}

export function useAddServicePlan(vehicleId: string) {
  return useFleetMutation((input: CreateVehicleServicePlanDto) => apiPost<VehicleServicePlanDto>(`/vehicles/${vehicleId}/plans`, input));
}

export function useUpdateServicePlan() {
  return useFleetMutation(({ id, input }: { id: string; input: UpdateVehicleServicePlanDto }) => apiPatch<VehicleServicePlanDto>(`/vehicle-service-plans/${id}`, input));
}

export function useDeleteServicePlan() {
  return useFleetMutation((id: string) => apiDelete(`/vehicle-service-plans/${id}`));
}

export function useServiceRecords(params: { vehicleId?: string; from?: string; to?: string; includeVoided?: boolean } = {}) {
  return useQuery({ queryKey: ['fleet', 'services', params], queryFn: () => apiGet<VehicleServiceRecordDto[]>(`/vehicle-services${query(params)}`) });
}

export function useCreateServiceRecord() {
  return useFleetMutation((input: CreateVehicleServiceRecordDto) => apiPost<VehicleServiceRecordDto>('/vehicle-services', input));
}

export function useVoidServiceRecord() {
  return useFleetMutation(({ id, reason }: { id: string; reason: string }) => apiPost<VehicleServiceRecordDto>(`/vehicle-services/${id}/void`, { reason }));
}

// ── costs (migration 0161): fuel, stations' bills, settings ──

export function useFuelLogs(params: { vehicleId?: string; supplierId?: string; from?: string; to?: string; unbilled?: boolean; includeVoided?: boolean } = {}, enabled = true) {
  return useQuery({ queryKey: ['fleet', 'fuel', params], queryFn: () => apiGet<VehicleFuelLogDto[]>(`/vehicle-fuel-logs${query(params)}`), enabled });
}

export function useFuelDefaults(vehicleId: string | undefined) {
  return useQuery({
    queryKey: ['fleet', 'fuel-defaults', vehicleId],
    queryFn: () => apiGet<VehicleFuelDefaultsDto>(`/vehicle-fuel-logs/defaults/${vehicleId}`),
    enabled: Boolean(vehicleId),
  });
}

export function useFuelSummary(params: { vehicleId?: string; from?: string; to?: string } = {}) {
  return useQuery({ queryKey: ['fleet', 'fuel-summary', params], queryFn: () => apiGet<VehicleFuelSummaryDto[]>(`/vehicle-fuel-logs/summary${query(params)}`) });
}

export function useCreateFuelLog() {
  return useFleetMutation((input: CreateVehicleFuelLogDto) => apiPost<VehicleFuelLogDto>('/vehicle-fuel-logs', input));
}

export function useVoidFuelLog() {
  return useFleetMutation(({ id, ...input }: { id: string } & VoidFleetCostDto) => apiPost<VehicleFuelLogDto>(`/vehicle-fuel-logs/${id}/void`, input));
}

export function useStationBills(params: { supplierId?: string; from?: string; to?: string; includeVoided?: boolean } = {}) {
  return useQuery({ queryKey: ['fleet', 'station-bills', params], queryFn: () => apiGet<FleetStationBillDto[]>(`/fleet-station-bills${query(params)}`) });
}

export function useStationBill(id: string | null) {
  return useQuery({ queryKey: ['fleet', 'station-bill', id], queryFn: () => apiGet<FleetStationBillDto>(`/fleet-station-bills/${id}`), enabled: Boolean(id) });
}

export function useCreateStationBill() {
  return useFleetMutation((input: CreateFleetStationBillDto) => apiPost<FleetStationBillDto>('/fleet-station-bills', input));
}

export function useVoidStationBill() {
  return useFleetMutation(({ id, ...input }: { id: string } & VoidFleetCostDto) => apiPost<FleetStationBillDto>(`/fleet-station-bills/${id}/void`, input));
}

export function useFleetSettings() {
  return useQuery({ queryKey: ['fleet', 'settings'], queryFn: () => apiGet<FleetSettingsDto>('/fleet-settings') });
}

export function useSaveFleetSettings() {
  return useFleetMutation((input: UpdateFleetSettingsDto) => apiPatch<FleetSettingsDto>('/fleet-settings', input));
}

export function useVoidDocumentPayment() {
  return useFleetMutation(({ id, ...input }: { id: string } & VoidFleetCostDto) => apiPost<VehicleDocumentDto>(`/vehicle-documents/${id}/void-payment`, input));
}

// ── rent (migration 0162) ──

export function useRentContracts(params: { vehicleId?: string; supplierId?: string; status?: string } = {}) {
  return useQuery({ queryKey: ['fleet', 'rent-contracts', params], queryFn: () => apiGet<RentContractDto[]>(`/vehicle-rent-contracts${query(params)}`) });
}

export function useRentContract(id: string | null | undefined) {
  return useQuery({ queryKey: ['fleet', 'rent-contract', id], queryFn: () => apiGet<RentContractDto>(`/vehicle-rent-contracts/${id}`), enabled: Boolean(id) });
}

export function useSaveRentContract() {
  return useFleetMutation(({ id, input }: { id?: string; input: CreateRentContractDto | UpdateRentContractDto }) =>
    id ? apiPatch<RentContractDto>(`/vehicle-rent-contracts/${id}`, input) : apiPost<RentContractDto>('/vehicle-rent-contracts', input),
  );
}

export function useChangeRentContract() {
  return useFleetMutation(({ id, input }: { id: string; input: RentContractChangeDto }) => apiPost<RentContractDto>(`/vehicle-rent-contracts/${id}/changes`, input));
}

export function useGenerateRent() {
  return useFleetMutation(() => apiPost<GenerateRentChargesResultDto>('/vehicle-rent-contracts/generate', {}));
}

export function useRentCharges(params: { vehicleId?: string; contractId?: string; status?: string; from?: string; to?: string } = {}) {
  return useQuery({ queryKey: ['fleet', 'rent-charges', params], queryFn: () => apiGet<RentChargeDto[]>(`/vehicle-rent-charges${query(params)}`) });
}

export function useUpdateRentCharge() {
  return useFleetMutation(({ id, input }: { id: string; input: UpdateRentChargeDto }) => apiPatch<RentChargeDto>(`/vehicle-rent-charges/${id}`, input));
}

export function usePostRentCharges() {
  return useFleetMutation((ids: string[]) => apiPost<RentChargeDto[]>('/vehicle-rent-charges/post', { ids }));
}

export function useSkipRentCharge() {
  return useFleetMutation(({ id, notes }: { id: string; notes?: string | null }) => apiPost<RentChargeDto>(`/vehicle-rent-charges/${id}/skip`, { notes: notes ?? null }));
}

export function useVoidRentCharge() {
  return useFleetMutation(({ id, ...input }: { id: string } & VoidFleetCostDto) => apiPost<RentChargeDto>(`/vehicle-rent-charges/${id}/void`, input));
}

export function useVehicleCostReport(params: { from: string; to: string; vehicleId?: string; branchId?: string }, enabled = true) {
  return useQuery({
    queryKey: ['fleet', 'cost-report', params],
    queryFn: () => apiGet<VehicleCostReportDto>(`/fleet-cost-report${query(params)}`),
    enabled: enabled && Boolean(params.from && params.to),
  });
}

// ── trips (migration 0163) ──

export function useTrips(params: { vehicleId?: string; status?: string; from?: string; to?: string } = {}) {
  return useQuery({ queryKey: ['fleet', 'trips', params], queryFn: () => apiGet<VehicleTripDto[]>(`/vehicle-trips${query(params)}`) });
}

export function useTrip(id: string | null | undefined) {
  return useQuery({ queryKey: ['fleet', 'trip', id], queryFn: () => apiGet<VehicleTripDto>(`/vehicle-trips/${id}`), enabled: Boolean(id) });
}

export function useTripDeliveryCandidates(vehicleId: string, search: string) {
  return useQuery({
    queryKey: ['fleet', 'trip-candidates', vehicleId, search],
    queryFn: () => apiGet<TripDeliveryCandidateDto[]>(`/vehicle-trips/delivery-candidates${query({ vehicleId, search })}`),
    enabled: Boolean(vehicleId),
  });
}

export function useCreateTrip() {
  return useFleetMutation((input: CreateVehicleTripDto) => apiPost<VehicleTripDto>('/vehicle-trips', input));
}

export function useTakeTripOut() {
  return useFleetMutation(({ id, input }: { id: string; input: TripOutDto }) => apiPost<VehicleTripDto>(`/vehicle-trips/${id}/out`, input));
}

export function useReturnTrip() {
  return useFleetMutation(({ id, input }: { id: string; input: TripReturnDto }) => apiPost<VehicleTripDto>(`/vehicle-trips/${id}/return`, input));
}

export function useCancelTrip() {
  return useFleetMutation(({ id, reason }: { id: string; reason: string }) => apiPost<VehicleTripDto>(`/vehicle-trips/${id}/cancel`, { reason }));
}

export function useAddTripDeliveries() {
  return useFleetMutation(({ id, deliveryIds }: { id: string; deliveryIds: string[] }) => apiPost<VehicleTripDto>(`/vehicle-trips/${id}/deliveries`, { deliveryIds }));
}

export function useRemoveTripDelivery() {
  return useFleetMutation(({ id, deliveryId }: { id: string; deliveryId: string }) => apiDelete<VehicleTripDto>(`/vehicle-trips/${id}/deliveries/${deliveryId}`));
}

export function useMarkTripDelivery() {
  return useFleetMutation(({ id, deliveryId, input }: { id: string; deliveryId: string; input: MarkTripDeliveryDto }) =>
    apiPost<VehicleTripDto>(`/vehicle-trips/${id}/deliveries/${deliveryId}/mark`, input),
  );
}
