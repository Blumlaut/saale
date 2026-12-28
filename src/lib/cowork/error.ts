import { StatusError } from "@/lib/status-error";

/** An error a cowork route answers with the status it carries. */
export class CoworkError extends StatusError {
  constructor(message: string, status = 400) {
    super("CoworkError", message, status);
  }
}
