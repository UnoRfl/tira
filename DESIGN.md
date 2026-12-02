# Tira design rules

Read this before touching any screen. The look is **sport-tech editorial with technical linework**:
it should feel like a sports broadcast graphic, not a generic app.

## Colour (only these)

| Token | Hex | Use |
|---|---|---|
| black | `#0A0B09` | dark fields: header, hero, board, sheets, desk |
| panel / char | `#121310` / `#1B1D19` | surfaces on dark |
| cream | `#EEEADF` | light page background |
| bone / paper | `#F4F1E8` / `#FAF8F2` | light surfaces, text on dark |
| volt | `#C8F169` | the one accent: selection, underline, ticks, brackets |
| signal | `#5BE38A` | focus ring, "good" states |
| court green | `#1E6B47` | gradient end, accent text on light |

- Volt → green gradients (`--flow`) only on primary buttons, the ticket, bars, the ticker. Nowhere else.
- Light regions use the `:root` tokens; wrap anything dark in `.dark` (or `body:has(.page-dark)` for whole pages). Never hard-code a colour a token already covers.

## Dark-mode browsers

Tira ships its own dark theme (`prefers-color-scheme: dark` at the end of `styles.css`; `<meta name="color-scheme" content="light dark">` stops Chrome auto-dark / reader add-ons from inverting it). Cream sections become char `#111210`, ink becomes bone, and the dark-ink headline fills (`.tx-grid`, `.tx-scan`) switch to bone versions. Any new colour must work in both: use tokens, and if you hard-code a dark-ink effect, add its dark-mode twin.

## Type

- **Big Shoulders Display** 800–900, UPPERCASE for headings, numbers, court names. Line-height ≈ .94, never tighter; multi-line headings with accents (Ñ in Las Piñas) or long text get ~1.08 so marks don't touch the line above.
- **Inter Tight** for UI and body. **JetBrains Mono** for codes, times, counts.
- No other fonts, no serif or italic accent words.
- Big headings use clip-mask fills built only from shades of their own colour: `.tx-speed` (dark), `.tx-grid`, `.tx-scan` (light), `.tx-lite` (sheets).

## Shapes and linework

- Squared corners (`--r: 2px`). No pills except tiny tags; no rounded cards.
- Hairline borders (`inset 0 0 0 1px var(--hair)`), 48px grid backgrounds (`.gridbg`), corner brackets (`.br`), hatched fills for taken / blocked / warning states.
- Option cards for choices, `.chip` for quick picks (reasons, filters), `.tabs` underline track for sections.
- Status = coloured dot + uppercase word (`.status`), never a filled badge.

## Words

- Short. A title, or a 2–4 word hint. No paragraphs of help text in the UI (help lives on `#/help`, one line per answer).
- **Never**: eyebrow / kicker labels above headings, caption or subtext lines under headings or stats, coloured accent stripes on the left or top of cards.
- Units inline (`₱500/hr`), court numbers plain (`Court 1`, not `01`), spaces around range dashes (`5 – 9`), never say the same thing twice on a screen.
- Every new string goes through `t()` and gets a Tagalog line in `src/i18n/` (check with the key script before shipping).

## Motion

- Ease `cubic-bezier(.7, 0, .2, 1)`. Clip-path wipes for headings and rows, draw-in court lines, the lime ticker.
- Hover effects and the cursor grid glow only under `(hover: hover) and (pointer: fine)`; touch gets a tap pop.
- Nav underline: one volt line under the word, same spot for hover and the current page.
- Respect `prefers-reduced-motion`.

## Behaviour rules

- Anything that cancels, removes, rejects, voids or frees a court goes through `ask()` (the confirm sheet). Cancels and rejections offer quick-pick reasons (`REASONS` in `lib.ts`); the reason is always optional and free text. If the action costs the customer money (cancelling a paid fee inside the no-refund window), the sheet shows the amount in a `warn` note and needs a `mustTick` box before the button works; the button names the loss ("Cancel and lose ₱250").
- Sheets render through a portal (`Sheet.tsx`), so they cover the screen and scroll on every page.
- `html { scrollbar-gutter: stable }` stops tabs and sheets from shifting the page sideways. Keep it.
- The footer sits at the bottom of short pages (`#root` is a flex column). Phone layout overrides go at the **end** of `styles.css`.
- Design for every width: phone (bottom nav bar), tablet, laptop timeline (≥980px), wide desk.

## Map

The address card carries a small map (`ClubMap.tsx`): OpenStreetMap tiles, toned grayscale-inverted to black, a faint volt grid, a small (10px) volt ball pin with crosshair and ping. Zoom with +/− (squared black buttons, volt on hover), double-tap, pinch or ctrl+wheel; drag to pan; ◎ recentres. Plain wheel scrolling stays with the page. Keep the `© OpenStreetMap` credit (their licence requires it). Coordinates come from `maps_url` (`query=lat,lng`).

## Art

Logos and illustrations are AI-generated images in `public/brand` (prompts in `BRAND-PROMPTS.md`), never drawn in CSS.

## Desk (staff side) — 2026-12-03

- No cursor grid glow and no minimap on the desk. Glow stays on the public hero and booking board only.
- KPI numbers are plain ink (no gradient text); line-height .94 so digits never clip.
- "Go to…" search top-right of the desk heading: sections, actions, booking codes, people. Grey inline autofill (Tab / → accepts), ↑ ↓ + Enter, Ctrl/⌘ K or `/` to focus. New desk sections or actions get an entry in `DeskSearch.tsx`.
- Taking money always asks "Paid how?" (Cash, GCash, Maya, Bank, Card) so the Money tab knows the method.
- Money tab is owners only (`role = 'owner'`). Charts: volt → green gradient for money in, hatched ink for money out, heatmap = one hue (volt opacity). Every mark has a hover title; the Ledger is the table view.

## Sign-in

- Players: email → 6-digit code. Recent emails on the device are one-tap rows; a Google button shows only when Google is on in Supabase Auth → Providers. Agreeing is "By continuing you agree to the privacy notice" (no tick box). Name + mobile are asked inside the booking sheet at confirm time, not at sign-in.
- Staff: separate sign-in on `#/desk` — email + password, or a code for an existing account only (no sign-ups). Players who reach the desk get "Sign out and use a staff account".
