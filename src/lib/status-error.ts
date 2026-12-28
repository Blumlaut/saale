/** An error that carries the HTTP status a route answers with. */
export class StatusError extends Error {
  readonly status: number;

  constructor(name: string, message: string, status: number) {
    super(message);
    this.name = name;
    this.status = status;
  }
}
