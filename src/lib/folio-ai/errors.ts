/**
 * A Folio AI request that failed in a way the person can understand and act on.
 * `message` is plain English and safe to show; `code` is a stable machine id.
 */
export class AIRequestError extends Error {
  constructor(message: string, public status: number, public code: string) {
    super(message);
    this.name = "AIRequestError";
  }
}
