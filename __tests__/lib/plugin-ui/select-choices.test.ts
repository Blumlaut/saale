import { describe, it, expect } from "vitest";
import { parseSelectChoices } from "@/lib/plugin-ui/select-choices";

describe("parseSelectChoices", () => {
  it("strips the questionnaire's markers and numbering", () => {
    const { choices, kind } = parseSelectChoices([
      "( ) 1. First option",
      "( ) 2. Second option",
      "(•) 3. Third option",
    ]);

    expect(kind).toBe("single");
    expect(choices).toEqual([
      { value: "( ) 1. First option", label: "First option", selected: false },
      { value: "( ) 2. Second option", label: "Second option", selected: false },
      { value: "(•) 3. Third option", label: "Third option", selected: true },
    ]);
  });

  it("reads a multiple-choice list as checkboxes", () => {
    const { choices, kind } = parseSelectChoices(["[x] 1. Core", "[ ] 2. CLI"]);

    expect(kind).toBe("multiple");
    expect(choices.map((choice) => choice.selected)).toEqual([true, false]);
  });

  it("hoists Done out of the choices", () => {
    const { choices, submit } = parseSelectChoices([
      "( ) 1. Deploy",
      "Done",
      "Type something... (type an answer)",
    ]);

    expect(choices.map((choice) => choice.label)).toEqual([
      "Deploy",
      "Type something... (type an answer)",
    ]);
    expect(submit).toEqual({ value: "Done", label: "Done", selected: false });
  });

  it("leaves a plain select alone, including an option called Done", () => {
    const options = ["Deploy now", "Deploy to staging first", "Done"];
    const { choices, submit, kind } = parseSelectChoices(options);

    expect(kind).toBeNull();
    expect(submit).toBeNull();
    expect(choices).toEqual(
      options.map((option) => ({ value: option, label: option, selected: false })),
    );
  });

  it("keeps a marked label that carries no number", () => {
    expect(parseSelectChoices(["[ ] Core"]).choices[0]?.label).toBe("Core");
  });
});
