# Defaults

A default is a treatment that arrives without a decision. Every item here is legitimate for some brief. The failure is not the treatment, it is reaching for it while the axis was free. When the brief pins a direction, the brief wins and the item is a choice; when the brief is silent, the item is a tell. The test for the whole surface: if the look could be guessed from the product category alone, it is a default.

Recognising one means rewriting the element, not softening it, in a build, a target that names it, or a direction.

## In a refine

A refine keeps the current look, so the defaults here are sorted by one question: does the default break a floor rule in [essentials.md](essentials.md), such as contrast, visible focus, reflow at 320 CSS pixels, target size or motion safety. When it does, the refine fixes the floor with the smallest change that meets it, such as darkening the gradient stop behind a heading or adding a reduced motion block, and leaves the treatment in place. When it does not, the default is the look itself: a centred hero with identical cards, a decorative gradient, a system display face, a palette cluster or template chrome is reported as open with its fix and waits for a yes. Moving literal values onto tokens changes no pixel and stays in the pass.

## Template chrome

These carry no information and appear whatever the subject.

- A tracked, all-caps label above every heading of a marketing page. Rationed, a few such labels can orient a long page; on every section they are noise. In an app shell, a small label naming a card's kind is a choice.
- Section numbers such as 01, 02, 03 when the content is not a sequence the reader has to follow in order.
- Metadata strings joined with middle dots, more than one separator per line, and labels built as a word plus a spaced dash.
- An arrow glyph appended to link or button text.
- A sentence of meta commentary under a heading or under a field, explaining what the element already says.
- Step labels that are numbers alone, where a verb would say what happens.
- Monospace used as a costume for technical subject matter rather than for code, commands, paths, identifiers or measurement.
- Emoji or stray Unicode glyphs standing in for an icon set.
- A sparkle glyph marking anything as smart or generated, and a check mark as the bullet of every list.
- A decorative terminal window or code block on a page that sells nothing technical.
- A badge, pill or capsule around ordinary metadata. A status that changes what the person does next, such as paid or overdue, is state rather than metadata: it is shown as its word in the status colour, with a second cue from [data-display](categories/data-display.md#live-and-changing-values).
- Version or build labels, scroll cues, rotated vertical text and decorative crosshair lines on a page that is not about any of them.
- A word of a heading set in italic for decoration, where the sentence asks for no emphasis.
- An announcement pill or a "New" badge above a hero that announces nothing the visitor can act on.

Source for the last two items: Tom's note on the reel "20 Ways to Unslop AI Designs" (https://www.instagram.com/reel/DfcnAJFhAa1/), 2026-11-10.

## Page scaffolds

- A centred hero paragraph followed by a row of identical icon, heading and text cards as the structure of the page.
- The hero metric template: one big number, a small label, three supporting stats and an accent, when no figure drives a decision.
- Cards nested inside cards. The inner level becomes spacing. Cards that group one concept each are a valid choice, not a default.
- A bento grid, or three pricing tiers with the middle one highlighted, reached for before the content asked for that shape.
- Testimonials, logos or figures that are invented. Real ones or none, as in [site-polish.md](site-polish.md).
- Borders added to repair a hierarchy that typography failed to establish.
- Repeated sections that restate one conclusion at equal prominence. Each section answers a new question or it is cut.
- A modal for a task that needs neither interruption nor protected focus.
- Content bands stretched to the viewport height so each one fills a screen.

## Surface habits

- Decorative gradients, glows, blobs, stripes, grid backgrounds, glass and simulated paper, cloth or metal made from CSS.
- Gradient text. Emphasis comes from weight, size or position.
- A coloured left or right border thicker than 1 pixel on cards, callouts or alerts. The selection indicator of a navigation item is the exception.
- A shadow with no offset, a hard offset shadow with no blur outside a world that actually chose it, or a 1 pixel border under a wide soft shadow on the same card.
- Sparklines, progress rings and soft rounded rectangles standing in for content that does not exist.
- A fake product screenshot built from styled boxes, a gradient where the hero's real visual belongs, and round invented numbers presented as data.
- A system font as the display voice of a page that claims its own world.
- Light or dark picked by product category rather than by the scene the interface is used in.
- Motion used as the concept: parallax, hover lifts and reveals scattered over every section instead of one committed gesture. A fade and lift entrance is a finished default and not a tell by itself.

## Palette and type clusters

Generated interfaces cluster. Landing on one of these by accident means the axis was never decided:

- A warm cream page near #F4F1EA with a high contrast serif display and a terracotta accent near #D97757, or the same cream with brass, clay or oxblood accents and espresso text.
- A near black or blue-black slate page with one acid green, neon or vermilion accent and glowing edges.
- A broadsheet with hairline rules, zero radius, an italic display serif and small tracked monospace labels.
- The card kit: one radius on everything regardless of hierarchy and gradient washes as decoration.
- A tinted near black such as #0B0B0B or #111 standing in for black.
- A serif chosen because the brief is creative, or a bookish subject defaulting to cream and serif.
- Violet on black, rainbow or neon multicolour gradients, untouched default pastels, or a pure #FFFFFF page with no tone of its own.
- Inter, Geist or Space Grotesk as the face because nothing was chosen, and one stock icon set, such as Lucide, used untouched across the whole interface. Each is fine when picked for the subject; together and by default they are the generated look.

## Searches

Run these over the stylesheets, markup and scripts of the components, with the token file excluded, in the forms given in [evidence.md](evidence.md#portable-commands), and record the folders and globs searched. Each should return no hits, or each hit should carry a line reference and the sentence in the brief that earns it; a zero counts only after the same command found a hit in a planted line, as [evidence.md](evidence.md#search-that-returns-no-hits) sets out. The colour search runs over stylesheets and `style` attributes only, because an anchor such as `href="#tasks"` or an id selector matches a hex pattern. When the tokens live in a `:root` block at the top of the only stylesheet, that block is the token file: the searches run from the line after it, and the start line is recorded with the result. The `theme-color` meta in the document head is the one place a colour value may sit outside the token file, one per scheme, equal to the page surface token.

- `text-transform:\s*uppercase`: all-caps labels and eyebrows.
- `letter-spacing:\s*0?\.(0[6-9]|[1-9])`: tracked-out small text.
- `>\s*0[0-9]\s*<`: decorative section numbers.
- `→|·`: appended arrows and middle-dot metadata.
- `font-family:[^;]*mono`: monospace outside code and measurement.
- `(repeating-)?(linear|radial|conic)-gradient`: decorative gradients, stripes and gradient text.
- `feTurbulence`: fake grain and paper texture.
- `#[0-9a-fA-F]{3,8}|rgba?\(|hsla?\(|hwb\(|(ok)?(lab|lch)\(|color\(`, in stylesheets: colour written outside the token file.
- `border-radius:\s*[0-9.]`: radius written as a literal instead of a shape token.
- `font-size:\s*[0-9.]`: font size written as a literal instead of a type role, `.875rem` included.
- `box-shadow:([^;]*[ ,])?0(px)?\s+0(px)?\s+[1-9]`: zero offset halos; a focus ring drawn as a spread, `0 0 0 3px`, is an expected survivor.
- `min-height:\s*100[sdl]?vh`: content bands stretched to the viewport.
- `transition(-property)?:\s*all`: unlisted transition properties.
- `scale\(\s*0\s*[,)]|scale:\s*0\s*[;}]`: scale entrances from nothing.
- `outline(-style)?:\s*(none|0)\s*([;}!]|$)`: focus rings removed.
