# Moneyfile — Graphite & Citron

![Moneyfile across the terminal, web, favicon and document icon](preview.png)

The flat top and three strokes of the lowercase `m` come from the terminal lettering. Use **Moneyfile** in prose, `moneyfile` for the command and `.moneyfile` for the extension.

## Palette

| Color | Hex | Use |
| --- | --- | --- |
| Graphite | `#212522` | Wordmark on paper, mark on citron |
| Citron | `#D8FA66` | Terminal lettering and mark on dark surfaces |
| Ink | `#171A18` | Terminal background |
| Paper | `#F6F6F0` | Web background and primary terminal text |
| Olive | `#3B5227` | Selected row |
| Pale citron | `#F5FFDB` | Selected row text |
| Sage | `#A1AA9C` | Secondary terminal text |

## Terminal

From the kit folder, preview the five-line logo in a truecolor terminal.

```sh
cat terminal/moneyfile.ans
```

For Moneyfile’s renderer, use the [plain UTF-8 artwork](terminal/moneyfile.txt). Preserve the leading spaces and style the five lines in your renderer. The [ANSI preview](terminal/moneyfile.ans) includes its own foreground, background and color resets.

Home has room for the logo when it has 42 columns inside the margins and 20 terminal rows. Use the single line `moneyfile` for compact windows, screen readers and fonts without single-cell box drawing.

## Web

Use the [graphite wordmark](web/moneyfile.svg) on paper and the [citron wordmark](web/moneyfile-citron.svg) on ink. Both contain vector outlines and work offline without fonts. Give the lettering at least the height of the `o` in clear space. For tight placements, use the [graphite](web/mark.svg) or [citron](web/mark-citron.svg) mark.

The [SVG favicon](favicon/favicon.svg) uses wider strokes and switches from graphite to citron in dark mode. The [ICO](favicon/favicon.ico) and PNG fallbacks have their own graphite background. The following example assumes the kit is served from `/brand/`.

```html
<link rel="icon" href="/brand/favicon/favicon.ico" sizes="16x16 32x32 48x48 64x64">
<link rel="icon" href="/brand/favicon/favicon.svg" type="image/svg+xml" sizes="any">
<img src="/brand/web/moneyfile.svg" width="190" alt="Moneyfile">
```

## Document

The [macOS ICNS](document/Moneyfile.icns) and [Windows ICO](document/Moneyfile.ico) include simplified small sizes for file lists. Use the [SVG](document/Moneyfile.svg) or [1024-pixel PNG](document/Moneyfile.png) for large displays.
