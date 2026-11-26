// Copyright (c) 2026 Raahil Kulshreshtha

/** An error that maps to a specific HTTP status in the API error handler. */
export class HttpError extends Error {
  constructor(
    public readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = 'HttpError';
  }
}

export const badRequest = (message: string) => new HttpError(400, message);
export const notFound = (message: string) => new HttpError(404, message);
/** Domain-rule violation: the request is valid but the current state forbids it. */
export const conflict = (message: string) => new HttpError(409, message);
