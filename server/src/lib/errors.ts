export class HttpError extends Error {
  constructor(public status: number, message: string, public code?: string, public details?: unknown) {
    super(message);
  }
}
export const badRequest = (msg: string, details?: unknown) => new HttpError(400, msg, 'bad_request', details);
export const unauthorized = (msg = 'Je bent niet ingelogd.') => new HttpError(401, msg, 'unauthorized');
export const forbidden = (msg = 'Je hebt hier geen toegang toe.') => new HttpError(403, msg, 'forbidden');
export const notFound = (msg = 'Niet gevonden.') => new HttpError(404, msg, 'not_found');
export const conflict = (msg: string, code = 'conflict') => new HttpError(409, msg, code);
export const tooMany = (msg = 'Te veel pogingen. Probeer het over een paar minuten opnieuw.') => new HttpError(429, msg, 'rate_limited');
