export class AppError extends Error {
  constructor(status, code, message, details) {
    super(message);
    Object.assign(this, { status, code, details });
  }
}

export const notFound = (what = 'Resource') => new AppError(404, 'NOT_FOUND', `${what} not found`);
export const forbidden = (message = 'You do not have access to this resource') =>
  new AppError(403, 'FORBIDDEN', message);
export const conflict = (code, message, details) => new AppError(409, code, message, details);

const body = (code, message, details) => ({ error: { code, message, ...(details && { details }) } });

export function installErrorHandling(app) {
  app.setNotFoundHandler((req, reply) => reply.code(404).send(body('NOT_FOUND', 'Route not found')));
  app.setErrorHandler((err, req, reply) => {
    if (err instanceof AppError) return reply.code(err.status).send(body(err.code, err.message, err.details));
    if (err.validation) {
      return reply.code(400).send(body('VALIDATION_ERROR', err.message, err.validation));
    }
    // malformed UUID in a path parameter
    if (err.code === '22P02') return reply.code(400).send(body('VALIDATION_ERROR', 'Invalid identifier'));
    if (err.statusCode === 429) return reply.code(429).send(body('RATE_LIMITED', err.message));
    if (err.statusCode >= 400 && err.statusCode < 500) {
      return reply.code(err.statusCode).send(body('BAD_REQUEST', err.message));
    }
    req.log.error(err);
    return reply.code(500).send(body('INTERNAL_ERROR', 'Something went wrong'));
  });
}
