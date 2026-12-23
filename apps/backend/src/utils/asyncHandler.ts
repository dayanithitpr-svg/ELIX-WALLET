import type { NextFunction, Request, RequestHandler, Response } from 'express';

/**
 * Wraps an Express route handler so both synchronous throws and rejected promises
 * are forwarded to Express error middleware via next(err).
 */
export function asyncHandler<
  P = Request['params'],
  ResBody = unknown,
  ReqBody = unknown,
  ReqQuery = Request['query'],
>(
  fn: (
    req: Request<P, ResBody, ReqBody, ReqQuery>,
    res: Response<ResBody>,
    next: NextFunction
  ) => unknown
): RequestHandler<P, ResBody, ReqBody, ReqQuery> {
  return (req, res, next) => {
    try {
      Promise.resolve(fn(req, res, next)).catch(next);
    } catch (err) {
      next(err);
    }
  };
}
