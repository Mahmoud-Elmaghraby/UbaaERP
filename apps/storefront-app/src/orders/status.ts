import type { SfOrderStatus } from '@erp-platform/contracts';

export const STATUS_COLOR: Record<SfOrderStatus, string> = {
  submitted: '#5B6B7C',
  received: '#0F77C8',
  accepted: '#0F77C8',
  partially_delivered: '#B26A00',
  delivered: '#2E7D32',
  invoiced: '#2E7D32',
  cancelled: '#C62828',
  rejected: '#C62828',
};
