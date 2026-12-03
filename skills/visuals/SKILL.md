---
name: visuals
description: How to put a chart, plot or diagram in a chat message to present statistics and numbers, and how to write math that typesets.
---

# Visuals

A chat message renders two fenced blocks as pictures:

- ` ```vega-lite ` holds a Vega-Lite JSON spec and renders a chart: bars, lines, areas, scatter, pie and donut, histogram, heatmap, box plot.
- ` ```mermaid ` holds Mermaid source and renders a diagram: flowcharts, sequences, states, gantt charts, timelines, mind maps, entity relationships.

Both render in place of the code block, inside the message. Nothing is saved as a file.

## Math

A message typesets LaTeX. `$...$` draws a formula inside a sentence. `$$` on a line of its own draws the formula as a display equation, centred. Anything KaTeX understands works: fractions, integrals, matrices, aligned environments.

- Keep a formula in one pair of dollars; a stray `$` closes the one before it.
- A paragraph that holds nothing but a formula is drawn as a display equation, so a lone line needs no blank lines around it.
- Write currency as `\$5`. Two dollar signs on one line turn the text between them into math.

## When to draw

Draw when the shape of the data is the point: a comparison across categories, a trend over time, parts of a whole, a distribution, a flow of steps or a decision tree. Do not draw a handful of numbers, a single value, or a list a sentence already carries. One chart per message is usually right; the prose says what the chart shows, the chart does not repeat the prose.

Before writing a visual, read the matching reference in this skill's directory:

- `references/vega-lite.md` for charts.
- `references/mermaid.md` for diagrams.

They carry working templates. Copy one and replace the data. Do not invent grammar: copy the closest template and change only fields, values and labels.

## What the renderer does with a block

- Put the data in the spec itself, under `data.values`. A spec that fetches from `url` is refused and shows as a code block.
- One fence per visual, with a blank line before and after it.
- Omit `width`; the chart is fitted to the message. `height` is 260 by default, and anything from 160 to 420 is honoured.
- Leave colours and fonts out. The console themes every mark, axis and legend from its own palette, in light and dark mode.
- Every `field` in `encoding` has to name a key in the rows. A spec that names one the rows do not have shows as the code block.
- Keep a spec under 64 KB: past that it shows as the code block. A diagram past a couple of hundred nodes is unreadable in a message anyway; send a summary and say the full data is in a file.
- A spec that does not parse or does not compile shows as the code block it was written in. Nothing is lost, but the user sees source instead of a picture, so check the spec against the reference before you write it.
