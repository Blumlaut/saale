import { describe, it, expect } from "vitest";
import { validateJobConfig } from "@/lib/queue/job-schemas";

describe("validateJobConfig", () => {
  it("accepts a known type with a cron expression", () => {
    expect(validateJobConfig("task_reminders", { cronExpression: "0 * * * *" })).toBeNull();
    expect(
      validateJobConfig("email_sync", { cronExpression: "*/15 * * * *", accountId: "acc-1" }),
    ).toBeNull();
  });

  it("rejects unknown types and bad configs", () => {
    expect(validateJobConfig("nope", { cronExpression: "0 * * * *" })).toMatch(/Unknown job type/);
    expect(validateJobConfig("task_reminders", {})).toMatch(/cronExpression is required/);
    expect(validateJobConfig("task_reminders", { cronExpression: "61 * * * *" })).toMatch(
      /Invalid cronExpression/,
    );
    expect(validateJobConfig("task_reminders", { cronExpression: "0 * * * *" })).toBeNull();
    expect(validateJobConfig("task_reminders", "nope")).toMatch(/must be an object/);
    expect(
      validateJobConfig("task_reminders", { cronExpression: "0 * * * *", surprise: 1 }),
    ).toMatch(/Unknown config field/);
  });

  it("enforces field types and ranges", () => {
    expect(
      validateJobConfig("chat_title_generation", {
        cronExpression: "0 * * * *",
        maxSessionsPerRun: 0,
      }),
    ).toMatch(/at least 1/);
    expect(
      validateJobConfig("chat_title_generation", {
        cronExpression: "0 * * * *",
        maxSessionsPerRun: "10",
      }),
    ).toMatch(/must be a number/);
    expect(validateJobConfig("email_sync", { cronExpression: "0 * * * *", accountId: 42 })).toMatch(
      /must be a string/,
    );
  });
});
