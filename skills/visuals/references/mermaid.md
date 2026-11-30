# Mermaid diagrams

A ` ```mermaid ` block holds Mermaid source: a diagram type on the first line, then its own syntax. It draws processes, sequences, states, schedules and structures. It does not draw data charts; those are Vega-Lite, in `references/vega-lite.md`.

Copy the closest template and change the labels. Colours, fonts and spacing come from the console, so leave `classDef`, `style` and `%%{init}%%` out.

## Templates

### Flowchart: steps, decisions, a pipeline

```mermaid
flowchart TD
  A[User sends a message] --> B{Needs a chart?}
  B -->|yes| C[Read the visuals skill]
  B -->|no| D[Answer in prose]
  C --> E[Write a vega-lite block]
  E --> F[Rendered in the message]
```

`TD` runs top down, `LR` runs left to right and suits a pipeline or a handoff between systems. Shapes: `A[Box]`, `B{Decision}`, `C(Rounded)`, `D[(Database)]`, `E((Circle))`.

### Sequence: who talks to whom, in order

```mermaid
sequenceDiagram
  participant U as User
  participant A as Saale
  participant D as Database
  U->>A: ask for last month
  A->>D: select sessions
  D-->>A: rows
  A-->>U: chart
```

`->>` is a request that expects an answer, `-->>` a reply, `-)` an asynchronous message. `Note over A,D: text` annotates, `alt` / `else` / `end` branches, `loop` / `end` repeats.

### States: what a thing can be, and what moves it

```mermaid
stateDiagram-v2
  [*] --> Queued
  Queued --> Running: worker picks it up
  Running --> Done: exit 0
  Running --> Failed: non-zero exit
  Failed --> Queued: retry
  Done --> [*]
```

### Gantt: scheduled work

```mermaid
gantt
  dateFormat YYYY-MM-DD
  axisFormat %d %b
  section Backend
  Migrations      :done,    m1, 2026-01-05, 4d
  API             :active,  a1, 2026-01-09, 6d
  section Frontend
  Chat panel      :         f1, after a1, 5d
```

### Timeline: history in order

```mermaid
timeline
  title Release history
  section 2025
    Q4 : First deploy
    Q4 : Skills shipped
  section 2026
    Q1 : Charts in chat
```

### Mind map: a topic and its parts

```mermaid
mindmap
  root((Message rendering))
    Text
      Markdown
      Code blocks
    Visuals
      Charts
      Diagrams
    Files
      Images
      Documents
```

Indentation is the nesting. A mind map is a good fit for a taxonomy and a bad fit for more than three levels.

### Entity relationships

```mermaid
erDiagram
  USER ||--o{ SESSION : opens
  SESSION ||--o{ MESSAGE : contains
  USER {
    string id
    string email
  }
```

`||--o{` is one to many, `}o--o{` many to many, `||--||` one to one.

## When the diagram does not draw

- **Labels with brackets, colons or parentheses.** Wrap the label in double quotes: `A["Deploy (staging)"]`. Unquoted, Mermaid reads the punctuation as syntax.
- **A stray arrow or bracket.** Every line is parsed on its own; a missing `end` for `subgraph`, `alt` or `loop` breaks the whole diagram.
- **Text that is not drawn as written.** Markdown does not apply inside labels, so `**bold**` shows the asterisks. Write plain words. A line break inside a label is `<br/>`.
- **Nothing at all.** The first line must be the diagram type, with no blank line before it and nothing else on it.
- **Charts.** `xychart`, `pie` and `quadrantChart` render but look out of place next to the console's own charts. Use Vega-Lite for data, Mermaid for relationships and flow.
- **Scale.** Past roughly 200 nodes or 40 sequence lines the drawing stops being readable at phone width. Split it, or describe the part that matters.
