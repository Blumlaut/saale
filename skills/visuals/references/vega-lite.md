# Vega-Lite charts

A ` ```vega-lite ` block holds one JSON object with a `data` key, a `mark` key and an `encoding` key. That is the whole shape of it.

Copy the closest template below and change the field names, the values and the title. Field names in `encoding` must match the keys in your data exactly.

## Every spec, in order

1. `data.values`: an array of flat objects, one per row. Numbers stay numbers, no thousand separators, no currency symbols, no percent signs.
2. `mark`: the shape.
3. `encoding`: which field drives which channel, and its `type`: `"nominal"` for categories and names, `"quantitative"` for numbers, `"temporal"` for real dates and times, `"ordinal"` for ordered categories such as small, medium, large.
4. `title`: what the chart shows. Leave it out if the sentence above already says it.
5. An axis `format` is a d3-format specifier. A value that is already a percent (9.6 for 9.6%) takes `".0f"` or no format at all. The `%` type expects a fraction, so `".0%"` turns 9.6 into 960%, and `".0f%"` is not a valid specifier at all.

## Templates

### Bar, one series

```vega-lite
{
  "title": "Ticket volume by team",
  "data": { "values": [
    { "team": "Platform", "tickets": 42 },
    { "team": "Billing", "tickets": 27 },
    { "team": "Onboarding", "tickets": 15 }
  ] },
  "mark": "bar",
  "encoding": {
    "x": { "field": "team", "type": "nominal", "axis": { "labelAngle": 0 } },
    "y": { "field": "tickets", "type": "quantitative" }
  }
}
```

Long category names read better across: put the category on `y` and the number on `x`.

### Stacked or grouped bar, one series per group

Stacked is what you get when a second nominal field goes on `color`:

```vega-lite
{
  "data": { "values": [
    { "month": "Jan", "region": "EU", "revenue": 120 },
    { "month": "Jan", "region": "US", "revenue": 90 },
    { "month": "Feb", "region": "EU", "revenue": 140 },
    { "month": "Feb", "region": "US", "revenue": 110 }
  ] },
  "mark": "bar",
  "encoding": {
    "x": { "field": "month", "type": "nominal" },
    "y": { "field": "revenue", "type": "quantitative" },
    "color": { "field": "region", "type": "nominal" }
  }
}
```

For side by side bars, keep the same spec and move the group field to `xOffset` instead of `color`.

### Line over time

```vega-lite
{
  "data": { "values": [
    { "date": "2026-01-01", "users": 120 },
    { "date": "2026-02-01", "users": 180 },
    { "date": "2026-03-01", "users": 240 }
  ] },
  "mark": { "type": "line", "point": true },
  "encoding": {
    "x": { "field": "date", "type": "temporal" },
    "y": { "field": "users", "type": "quantitative" }
  }
}
```

`"temporal"` parses ISO dates. Month names such as `"Jan"` are not dates: give those `"nominal"` and an explicit `"sort": null` on the axis if the order matters.

One line per series: same spec with `"color": { "field": "channel", "type": "nominal" }` and one more row per date per channel.

### Area

```vega-lite
{
  "data": { "values": [
    { "day": "Mon", "requests": 820 },
    { "day": "Tue", "requests": 940 },
    { "day": "Wed", "requests": 760 }
  ] },
  "mark": { "type": "area", "line": true },
  "encoding": {
    "x": { "field": "day", "type": "nominal", "axis": { "labelAngle": 0 } },
    "y": { "field": "requests", "type": "quantitative" }
  }
}
```

### Pie and donut

An arc chart puts the value on `theta`, never on `x` or `y`:

```vega-lite
{
  "title": "Where the time went",
  "data": { "values": [
    { "kind": "Chat", "hours": 12 },
    { "kind": "Mail", "hours": 6 },
    { "kind": "Coding", "hours": 20 }
  ] },
  "mark": { "type": "arc", "innerRadius": 60 },
  "encoding": {
    "theta": { "field": "hours", "type": "quantitative" },
    "color": { "field": "kind", "type": "nominal" }
  }
}
```

Drop `innerRadius` for a filled pie. More than about six slices: use a bar chart, and group the small ones into one slice only when a slice would be too thin to read.

### Scatter

```vega-lite
{
  "data": { "values": [
    { "cost": 12, "latency": 210 },
    { "cost": 30, "latency": 180 },
    { "cost": 45, "latency": 90 }
  ] },
  "mark": { "type": "point", "filled": true },
  "encoding": {
    "x": { "field": "cost", "type": "quantitative" },
    "y": { "field": "latency", "type": "quantitative" }
  }
}
```

A third measure can drive `"size": { "field": …, "type": "quantitative" }`, and a category can drive `color`.

### Histogram

Binning happens in the encoding, and the count comes from the rows:

```vega-lite
{
  "data": { "values": [
    { "seconds": 1.2 }, { "seconds": 1.8 }, { "seconds": 2.4 }, { "seconds": 3.1 }
  ] },
  "mark": "bar",
  "encoding": {
    "x": { "field": "seconds", "type": "quantitative", "bin": true },
    "y": { "aggregate": "count", "type": "quantitative" }
  }
}
```

### Heatmap

```vega-lite
{
  "data": { "values": [
    { "day": "Mon", "hour": "09", "count": 12 },
    { "day": "Mon", "hour": "10", "count": 30 },
    { "day": "Tue", "hour": "09", "count": 8 }
  ] },
  "mark": "rect",
  "encoding": {
    "x": { "field": "hour", "type": "ordinal" },
    "y": { "field": "day", "type": "ordinal" },
    "color": { "field": "count", "type": "quantitative" }
  }
}
```

### Box plot

```vega-lite
{
  "data": { "values": [
    { "team": "Platform", "minutes": 42 },
    { "team": "Platform", "minutes": 51 },
    { "team": "Billing", "minutes": 63 },
    { "team": "Billing", "minutes": 78 }
  ] },
  "mark": { "type": "boxplot", "extent": "min-max" },
  "encoding": {
    "x": { "field": "team", "type": "nominal" },
    "y": { "field": "minutes", "type": "quantitative" }
  }
}
```

## When the chart is wrong

- **Nothing drawn, or the source shown instead.** The JSON did not parse, usually a trailing comma or an unquoted key. Rewrite the object, not just the offending line.
- **An empty chart box.** An axis `format` that is not a valid d3-format specifier, such as `".0f%"`. Drop the format or use `".0f"` for percent-scale values.
- **Everything in one colour, no legend.** The field on `color` is missing from the data rows, or its name is spelled differently there.
- **A field reads as text.** Give the channel its `type`: `"quantitative"` for a number, `"temporal"` for a date.
- **Empty axis with a count.** `"aggregate": "count"` counts rows, so the same value must appear once per row. A single row with a `count` field is a plain `"quantitative"` y.
- **The chart is a hairline.** A spec with `"width": 0` or a container size the message cannot hold: remove every `width` and let the message decide.
- **Months come out as Feb, Jan, Mar.** A `nominal` axis sorts by value, and the alphabet does not know what a year is. Name the order: `"sort": ["Jan", "Feb", "Mar"]`.
