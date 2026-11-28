import { Reflector } from '@nestjs/core';
import { Controller, Delete, Patch, Post } from '@nestjs/common';
import type { EventEmitter2 } from '@nestjs/event-emitter';
import { lastValueFrom, of } from 'rxjs';
import type { CallHandler, ExecutionContext } from '@nestjs/common';
import type { TenantConnectionManager } from '../tenancy/tenant-connection-manager';
import { AuditChanges, AuditChangesInterceptor, AuditEntity, NoAudit, auditActionOf, auditableChanges } from './audit-changes.interceptor';

@AuditChanges('hr', 'loan')
@Controller('hr/loans')
class LoansTestController {
  @Patch(':id')
  update(): void {}

  @Post(':id/approve')
  approve(): void {}

  @Post(':id/disburse')
  @NoAudit('the service emits the hr.loan.disbursed Outbox event')
  disburse(): void {}

  @Delete(':id/repayments/:repaymentId')
  @AuditEntity('loan_repayment', { idParam: 'repaymentId', action: 'repayment_removed' })
  removeRepayment(): void {}
}

const connections = { getClient: jest.fn() } as unknown as TenantConnectionManager;

function context(handler: keyof LoansTestController, method: string, body?: unknown, params: Record<string, string> = { id: 'loan-1' }): ExecutionContext {
  return {
    getClass: () => LoansTestController,
    getHandler: () => LoansTestController.prototype[handler],
    switchToHttp: () => ({ getRequest: () => ({ method, body, params, user: { sub: 'u1', schema: 'tenant_x' } }) }),
  } as unknown as ExecutionContext;
}

async function run(handler: keyof LoansTestController, method: string, body?: unknown, params?: Record<string, string>) {
  const emitter = { emit: jest.fn() } as unknown as EventEmitter2;
  const interceptor = new AuditChangesInterceptor(new Reflector(), emitter, connections);
  const next: CallHandler = { handle: () => of({ id: 'loan-1' }) };
  await lastValueFrom(interceptor.intercept(context(handler, method, body, params), next));
  return emitter.emit as jest.Mock;
}

describe('AuditChangesInterceptor', () => {
  it('emits audit.<module>.<entity>.<action> — never the module’s own event name — without secrets', async () => {
    const emit = await run('update', 'PATCH', { amount: '500', apiSecret: 'x' });
    expect(emit).toHaveBeenCalledWith(
      'audit.hr.loan.updated',
      expect.objectContaining({
        entityType: 'loan',
        entityId: 'loan-1',
        actorUserId: 'u1',
        schema: 'tenant_x',
        metadata: { changes: { amount: '500', apiSecret: '••••' } },
      }),
    );
  });

  it('names the action from the route verb', async () => {
    expect(await run('approve', 'POST')).toHaveBeenCalledWith('audit.hr.loan.approved', expect.anything());
  });

  it('skips a route marked @NoAudit', async () => {
    expect(await run('disburse', 'POST')).not.toHaveBeenCalled();
  });

  it('a route’s own entity, key and action win over the controller’s', async () => {
    const emit = await run('removeRepayment', 'DELETE', undefined, { id: 'loan-1', repaymentId: 'rep-9' });
    expect(emit).toHaveBeenCalledWith('audit.hr.loan_repayment.repayment_removed', expect.objectContaining({ entityId: 'rep-9' }));
  });

  it('does nothing on GET', async () => {
    expect(await run('update', 'GET')).not.toHaveBeenCalled();
  });

  it('derives actions from method and path', () => {
    expect(auditActionOf('POST', '')).toBe('created');
    expect(auditActionOf('POST', ':id/variants')).toBe('created');
    expect(auditActionOf('POST', ':id/cancel')).toBe('cancelled');
    expect(auditActionOf('POST', 'import')).toBe('imported');
    expect(auditActionOf('PUT', ':id')).toBe('updated');
    expect(auditActionOf('DELETE', ':id')).toBe('deleted');
  });

  it('keeps small values and drops large ones', () => {
    expect(auditableChanges({ a: 1, b: { c: 'x' }, d: { big: 'y'.repeat(600) } })).toEqual({ a: 1, b: { c: 'x' } });
  });
});
