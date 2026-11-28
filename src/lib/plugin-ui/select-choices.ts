/**
 * A `ctx.ui.select` list, split into its choices and its submit entry.
 *
 * A questionnaire extension in Pi's rpc mode asks one select per round and
 * carries its own keyboard UI in the labels: "( ) 1. First option", "[x] 2.
 * Second option", and a separate "Done" entry. In the chat the prefix becomes
 * the choice's state and the submit entry becomes the dialog's primary button.
 */

/** `( ) 1. Label` or `[x] Label`, the questionnaire fallback's own prefixes. */
const MARKED = /^(\([ xX•]\)|\[[ xX]\])\s*(?:\d+\.\s*)?([\s\S]*)$/;

/** The entry the questionnaire expects the user to press to submit. */
const SUBMIT_LABEL = "done";

export interface SelectChoice {
  /** The string the plugin gets back. */
  value: string;
  label: string;
  /** A checked marker from a previous round. */
  selected: boolean;
}

export interface SelectChoices {
  choices: SelectChoice[];
  /** The submit entry, shown as the dialog's primary button. */
  submit: SelectChoice | null;
  /** The marker style, when the list carries one. */
  kind: "single" | "multiple" | null;
}

interface Entry extends SelectChoice {
  /** The label carried one of the questionnaire's markers. */
  marked: boolean;
}

/**
 * Read a select's options into choices and an optional submit entry.
 *
 * A list without markers is returned untouched: a plain select has no submit
 * step, and an option that happens to be called "Done" is still an option.
 */
export function parseSelectChoices(options: readonly string[]): SelectChoices {
  const entries: Entry[] = options.map((option) => {
    const match = MARKED.exec(option);
    if (!match) return { value: option, label: option, selected: false, marked: false };
    const marker = match[1] ?? "";
    return {
      value: option,
      label: (match[2] ?? "").trim(),
      selected: marker.includes("x") || marker.includes("X") || marker.includes("•"),
      marked: true,
    };
  });

  if (!entries.some((entry) => entry.marked)) {
    return { choices: entries.map(toChoice), submit: null, kind: null };
  }

  const submit = entries.find(
    (entry) => !entry.marked && entry.label.trim().toLowerCase() === SUBMIT_LABEL,
  );
  const first = entries.find((entry) => entry.marked);

  return {
    // `marked` is UI state now, so it does not travel with the choice.
    choices: entries.filter((entry) => entry !== submit).map(toChoice),
    submit: submit ? toChoice(submit) : null,
    // `[ ]` is a checkbox, `( )` a radio.
    kind: first ? (first.value.startsWith("[") ? "multiple" : "single") : null,
  };
}

function toChoice({ value, label, selected }: Entry): SelectChoice {
  return { value, label, selected };
}
