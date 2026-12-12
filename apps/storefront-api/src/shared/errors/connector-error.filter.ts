import { Catch, type ArgumentsHost, type ExceptionFilter } from '@nestjs/common';
import type { Response } from 'express';
import { ConnectorError } from '../../modules/connectors/connector';

/** The source (ERP) failed or refused a call made on a request's behalf: 502, with no detail from the source. */
@Catch(ConnectorError)
export class ConnectorErrorFilter implements ExceptionFilter {
  catch(err: ConnectorError, host: ArgumentsHost): void {
    host.switchToHttp().getResponse<Response>().status(502).json({ statusCode: 502, code: 'source_unavailable', retryable: err.retryable });
  }
}
