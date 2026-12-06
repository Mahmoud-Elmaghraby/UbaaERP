import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { randomUUID } from 'node:crypto';
import type { Kysely } from 'kysely';
import { createE2eApp } from './app';
import { authHeader, loginAs, type LoggedInSession } from './auth-helpers';
import { E2E_OWNER_EMAIL, E2E_OWNER_PASSWORD } from './global-setup';
import { createTenantKyselyClient, type TenantDatabase } from '../../src/database/tenant/kysely-client';
import { mustGetTestDatabaseUrl } from '../support/test-tenant';

/**
 * W5 (docs/handover/10-simulation-report.md): a confirmed document whose background work (stock movement, journal
 * entry) failed after every retry says so on the document itself. GET /background-status/:entityId counts that
 * document's open outbox rows — waiting (pending / processing) and failed, with the failure reasons — and ignores
 * processed rows and other documents' rows.
 */
describe('Document background status (e2e)', () => {
  let app: INestApplication;
  let owner: LoggedInSession;
  let db: Kysely<TenantDatabase>;
  const schema = () => process.env.TEST_E2E_TENANT_SCHEMA as string;

  beforeAll(async () => {
    app = await createE2eApp();
    owner = await loginAs(app, schema(), E2E_OWNER_EMAIL, E2E_OWNER_PASSWORD);
    db = createTenantKyselyClient(mustGetTestDatabaseUrl(), schema());
  });

  afterAll(async () => {
    await db.destroy();
    await app.close();
  });

  const insertRow = (entityId: string, status: string, lastError: string | null = null) =>
    db
      .insertInto('outbox_events')
      .values({
        id: randomUUID(),
        // A type no handler listens to: the dispatcher must not be what turns these rows into something else.
        event_type: 'e2e.background_status.probe',
        payload: JSON.stringify({ entityType: 'delivery', entityId }),
        status,
        attempts: status === 'failed' ? 12 : 0,
        last_error: lastError,
        processed_at: status === 'processed' ? new Date() : null,
        // A fresh claim, so a stale-claim sweep does not hand the "processing" row back during the test.
        claimed_at: status === 'processing' ? new Date() : null,
        next_attempt_at: null,
      })
      .execute();

  it('counts the waiting and failed work of one document, with the reasons', async () => {
    const documentId = randomUUID();
    const otherDocumentId = randomUUID();
    await insertRow(documentId, 'failed', 'الكمية غير كافية في المخزن [STOCK_MOVEMENT.INSUFFICIENT_STOCK]');
    await insertRow(documentId, 'processing');
    await insertRow(documentId, 'processed');
    await insertRow(otherDocumentId, 'failed', 'سبب آخر');

    const res = await request(app.getHttpServer())
      .get(`/background-status/${documentId}`)
      .set(...authHeader(owner))
      .expect(200);
    expect(res.body).toEqual({
      waiting: 1,
      failed: 1,
      failures: [
        {
          eventType: 'e2e.background_status.probe',
          reason: 'الكمية غير كافية في المخزن [STOCK_MOVEMENT.INSUFFICIENT_STOCK]',
        },
      ],
    });
  });

  it('says nothing for a document with no open background work', async () => {
    const res = await request(app.getHttpServer())
      .get(`/background-status/${randomUUID()}`)
      .set(...authHeader(owner))
      .expect(200);
    expect(res.body).toEqual({ waiting: 0, failed: 0, failures: [] });
  });

  it('rejects an id that is not a uuid, and an anonymous caller', async () => {
    await request(app.getHttpServer()).get('/background-status/not-a-uuid').set(...authHeader(owner)).expect(400);
    await request(app.getHttpServer()).get(`/background-status/${randomUUID()}`).expect(401);
  });
});
