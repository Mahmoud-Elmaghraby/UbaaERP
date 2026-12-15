import type { NextFunction, Request, Response } from 'express';

/**
 * Express 5 turned `req.query` into a getter that parses the URL again on every read, so a write to it
 * is lost. The branch-access and sales-scope interceptors narrow a report by writing to the query
 * (`branchIds` for a branch-limited user, `salesRepId` for a rep): without this, a rep or a branch
 * user got the whole company's sales analysis. Parse once and pin the result as a plain, writable
 * property for the rest of the request.
 */
export function stableQueryMiddleware(req: Request, _res: Response, next: NextFunction): void {
  const query = req.query;
  Object.defineProperty(req, 'query', { value: query, writable: true, enumerable: true, configurable: true });
  next();
}
