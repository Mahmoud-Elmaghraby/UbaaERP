import { createParamDecorator, type ExecutionContext } from '@nestjs/common';
import type { Request } from 'express';
import type { ResolvedTenant } from './tenant-resolver.service';

/** What the guards attach to a request. Every customer-facing query is scoped by `customer.id` (plan §5). */
export interface AuthenticatedCustomer {
  id: string;
  sessionId: string;
  sourceCustomerId: string;
  defaultBranchId: string;
  priceListRef: string | null;
}

export interface AuthenticatedStaff {
  id: string;
  name: string;
}

export interface StorefrontRequest extends Request {
  storefrontTenant?: ResolvedTenant;
  customer?: AuthenticatedCustomer;
  staff?: AuthenticatedStaff;
}

const fromRequest = <K extends 'storefrontTenant' | 'customer' | 'staff'>(key: K) =>
  createParamDecorator((_: unknown, ctx: ExecutionContext) => {
    const value = ctx.switchToHttp().getRequest<StorefrontRequest>()[key];
    if (!value) throw new Error(`${key} missing: the route lacks its guard`);
    return value;
  });

export const CurrentTenant = fromRequest('storefrontTenant');
export const CurrentCustomer = fromRequest('customer');
export const CurrentStaff = fromRequest('staff');
