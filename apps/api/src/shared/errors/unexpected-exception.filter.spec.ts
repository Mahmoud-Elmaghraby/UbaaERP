import { UnexpectedExceptionFilter } from './unexpected-exception.filter';

function host() {
  const res = { statusCode: 0, body: undefined as unknown, status(code: number) { this.statusCode = code; return this; }, json(body: unknown) { this.body = body; return this; } };
  const argumentsHost = { switchToHttp: () => ({ getResponse: () => res, getRequest: () => ({}) }) };
  return { res, argumentsHost: argumentsHost as never };
}

describe('UnexpectedExceptionFilter', () => {
  it('answers 404 for a malformed id that Postgres refused as a uuid', () => {
    const { res, argumentsHost } = host();
    const pgError = Object.assign(new Error('invalid input syntax for type uuid: "register"'), { code: '22P02' });
    new UnexpectedExceptionFilter().catch(pgError, argumentsHost);
    expect(res.statusCode).toBe(404);
    expect(res.body).toMatchObject({ code: 'REQUEST.INVALID_ID' });
  });

  it('keeps any other database error a 500', () => {
    const { res, argumentsHost } = host();
    const spy = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    new UnexpectedExceptionFilter().catch(Object.assign(new Error('invalid input syntax for type integer'), { code: '22P02' }), argumentsHost);
    spy.mockRestore();
    expect(res.statusCode).toBe(500);
  });
});
