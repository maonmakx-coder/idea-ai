export class HttpError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
    public details?: Record<string, unknown>,
  ) {
    super(message);
  }
}

/** Thrown when a feature needs an API key / provider that the server operator has not configured. */
export class NotConfiguredError extends HttpError {
  constructor(feature: string, requirement: string) {
    super(503, 'NOT_CONFIGURED', `${feature} is not available: ${requirement}`, { feature, requirement });
  }
}

export const badRequest = (msg: string, details?: Record<string, unknown>) =>
  new HttpError(400, 'BAD_REQUEST', msg, details);
export const notFound = (msg = 'Not found') => new HttpError(404, 'NOT_FOUND', msg);
export const forbidden = (msg = 'Forbidden') => new HttpError(403, 'FORBIDDEN', msg);
