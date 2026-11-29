# design.md — NIRMAQ (nirmaq.in)

> **Status: in the repo on branch `codex/prompt-i-addendum-design-m` (draft PR, [DO NOT MERGE]) — awaiting Aditi's merge decision.**
> Added 29 Nov 2026, after Aditi's go-ahead (29 Nov ~23:52 IST) to resume the
> build. This is the single design source of truth for NIRMAQ: every future
> Codex/Muse screen must match these tokens before it ships.
>
> **How it was made:** the Context.dev Design.md Generator
> (https://www.context.dev/free-tools/design-md-generator — free, no account)
> is an **interactive form that cannot be submitted from here**, so no
> generator output exists. This file was instead built by **direct extraction
> from the live site's own source on `main` (commit `45f62ab`)** in
> `aditidave0-ship-it/NIRMAQ-Redevelopment`: `artifacts/renova/src/index.css`,
> `artifacts/renova/src/brand.ts`, `artifacts/renova/src/experience/page-meta.ts`,
> `artifacts/renova/index.html`, `artifacts/renova/src/experience/Home.tsx`,
> `artifacts/renova/src/experience/Header.tsx`,
> `artifacts/renova/src/experience/experience.css` and `artifacts/renova/src/App.tsx`
> (hero wiring only). Every value below cites its source file and line.
>
> **Correction rule applied throughout:** the generator copies what it sees; it
> does not know the locked decisions. Where the shipped code disagrees with the
> locked theme, **the locked theme wins and the disagreement is flagged** in
> §10 rather than silently copied. Nothing here invents figures, areas, FSI/TDR
> numbers, an address, a price or a phone number. No Apple / Stripe / Linear
> patterns were copied.

## 0. What NIRMAQ is

- **Product:** NIRMAQ — independent redevelopment consultant for Mumbai housing
  societies, coordinating between societies and developers, guiding from the
  first feasibility look to the right match. (`index.html`, `page-meta.ts`)
- **Site line:** "NIRMAQ | Redevelopment, Reimagined". Tagline in metadata:
  "Renew. Connect. Redevelop. A better-connected redevelopment ecosystem for
  Mumbai." (`artifacts/renova/index.html:5,11,14`; `page-meta.ts:16-19`)
- **Description (canonical copy):** "NIRMAQ connects Mumbai housing societies,
  developers, PMCs, architects and professionals to make redevelopment simpler
  and better connected." (`page-meta.ts:18-19`)
- **Audience:** housing societies, developers, PMCs, professionals (architects,
  advocates, specialists). (`page-meta.ts`, `Home.tsx:60-80`)
- **Founder:** **Aziz Parihar only — never Aditi.** Founder's Thought is live on
  the homepage (`Home.tsx:304-345`). Contact: `info@nirmaq.in`
  (`brand.ts:14`; display-only — the mailbox/DNS are not verified in source).
- **Logo:** line mark — old low-rise society building on the left, a rising
  bridge curve up to a tall new tower on the right, "NIRMAQ" wordmark beneath.
  Files in `artifacts/renova/public/brand/`: `nirmaq-logo-navy.png` (99,218 B),
  `nirmaq-logo-ivory.png` (14,277 B), `nirmaq-mark-navy.png` (64,326 B),
  `nirmaq-mark-ivory.png` (8,688 B). Header uses the navy logo at 46 px high
  (`Header.tsx:23`; `experience.css:86-90`).

## 1. Palette — locked canonical colours

Locked theme: **navy `#141D39` on ivory**. Ivory is recorded as the shipped
cream `#FAF7F1` — no separate ivory hex exists anywhere in source.

| Token | Hex | Use |
|---|---|---|
| Navy / ink (locked) | `#141D39` | Primary text, headings, primary buttons, dark panels, focus outlines, selected states |
| Ivory / cream | `#FAF7F1` | Page background (`--cream`, `experience.css:2`) |
| Paper white | `#FFFDF9` | Cards, forms (`experience.css:300,463`) |
| Warm sand | `#EEE8DF` | Footer background (`experience.css:529`) |
| Hairline / sand border | `#E7E0D6` | Card and form borders (`experience.css:299,463`) |
| Muted text | `#566174` | Secondary text, eyebrows, hero note (`experience.css:4,156,182`) |
| Deep navy panel | `#172943` | Feasibility dark panel (`experience.css:357`) |
| Panel text | `#D8E0EE` | Text on the dark feasibility panel (`experience.css:363`) |
| Gold (single warm accent) | `#EDD3A2` | Sparing warm accent only (`--gold`, `experience.css:5`); pale gold tile `#F7EAD2` with `#825D23` icon on alternating audience cards (`experience.css:323-326`) |
| Icon tile blue-grey | `#E8EDF5` | Default audience icon tile, navy icon (`experience.css:318-321`) |
| Focus ring | `#456CAA` | `:focus-visible` outline, 3 px, offset 4 px (`experience.css:149-152`); `#141D39` inside the home scope (`experience.css:1163-1165`) |
| Error | `#9B2430` on `#FFF0F1`, border `#E7BAC2` | Form errors only (`experience.css:508-514`) |
| Success / verified green | `#445A3F` | Confirmation icon only (`experience.css:519-522`) |

### Shipped token layer — read, do not copy blindly

`index.css` (`:root`, light mode) defines an HSL token system whose hex
equivalents were computed from the source values (HSL→hex, 29 Nov 2026):

| Token | HSL in source | Hex | Note |
|---|---|---|---|
| `--background` | `204 38% 95%` | `#EDF3F7` | Pale blue-grey — **not** the locked ivory; the experience layer overrides it with `#FAF7F1` |
| `--foreground` / `--primary` | `210 77% 10%` | `#06192D` | Near-navy, **not** locked `#141D39` |
| `--card` | `204 100% 99%` | `#FAFDFF` | Near-white blue tint |
| `--secondary` | `202 58% 91%` | `#DBECF5` | Pale blue |
| `--muted` | `205 29% 91%` | `#E1E9EF` | Pale blue-grey |
| `--muted-foreground` | `207 20% 43%` | `#587084` | Slate |
| `--accent` / `--ring` / `--chart-1` | `201 72% 53%` | `#31A1DD` | Bright sky blue — use sparingly or not at all; navy is the primary action colour |
| `--destructive` | `4 67% 53%` | `#D74237` | |
| `--chart-2` | `163 39% 38%` | `#3B8771` | Teal green |
| `--chart-3` | `211 36% 17%` | `#1C2B3B` | Dark slate |
| `--chart-4` | `41 73% 67%` | `#E8C16D` | Warm gold |
| `--border` | `207 31% 84%` | `#CAD7E3` | |
| `--input` | `207 31% 80%` | `#BCCEDC` | |

Other shipped values that are **not** part of the locked palette and must be
removed or replaced when touched (see §10): `--lavender: #EEEBF7`
(`experience.css:6`, declared but **never used as a variable**; the same hex is
hard-coded once as the contact-confirmation background, `experience.css:514-515`);
hero `<em>` grey-violet `#62607F` (base scope, `experience.css:175` — overridden
to `#141D39` on the homepage, `experience.css:1095`); benefits icons `#766389`
(`experience.css:399`); step icons `#6B668D` (`experience.css:275`); step active
background `#F0EEF8` and border `#526B9C` (`experience.css:256-259`); app-shell
`--ink: #061A2F`, `--paper: #EDF4F8`, `--orange: #2F9FDF` (a blue misnamed
"orange", `index.css:438-443`).

**Dark mode:** `index.css` `.dark` tokens exist (background `#141E2A`, primary
becomes orange `#E9964E`, accent teal `#3B8771`), but the experience layer is
light-only and dark mode is **not** part of the locked theme. Do not ship a dark
homepage from these tokens.

## 2. Typography

Loaded in `index.css:1` (Google Fonts import):

| Role | Family | Weights shipped |
|---|---|---|
| Headings / display | **Playfair Display**, Georgia, serif (`--app-font-serif`) | 600, 700 |
| Body / UI | **DM Sans**, sans-serif (`--app-font-sans`) | 400, 500, 600, 700 |
| Chapter numbers / meta | **DM Mono**, monospace (`--app-font-mono`) | 400, 500 |

**Scale (as shipped on the homepage, `.renova-home-reference` scope):**

| Element | Size | Weight | Line-height / tracking | Source |
|---|---|---|---|---|
| Hero H1 | `clamp(54px, 6.1vw, 88px)` | 650 | 0.99 / −0.045em | `experience.css:1088-1096` |
| H1 (other pages) | `clamp(40px, 5.1vw, 72px)` | 650 | 1.15 / −0.035em | `experience.css:28-31` |
| H2 | `clamp(28px, 3.2vw, 43px)` | 600 | 1.15 / −0.035em | `experience.css:32-35` |
| H3 | 20px (18px in step cards) | 600 | 1.15 | `experience.css:36-38,277-279` |
| Hero lede | `clamp(18px, 1.65vw, 22px)`, max-width 400px | 400 | 1.5 | `experience.css:1097-1103` |
| Body | 14–15px, max-width 65ch | 400 | 1.6 | `experience.css:40-44` |
| Eyebrow / kicker | 11px, weight 700, **uppercase, 0.17em tracking** | 700 | — | `experience.css:153-160` |
| Step number | 11px in a 32px circle | 400 | — | `experience.css:261-271` |
| Buttons / nav | 13–14px | 600–650 | — | `experience.css:94-98,100-118` |
| Small / meta / footer | 12px | 400–700 | — | `experience.css:182,331,542` |

**Rules:**

- Headings are Playfair Display; body and UI are DM Sans; chapter numbers and
  short meta labels may use DM Mono (locked theme). **Inter is not a brand
  font** — it is still the base font in `experience.css:9,55` outside the
  homepage scope; the Phase 1 override (`experience.css:1251-1265`) switches
  only `.renova-home-reference` to DM Sans / Playfair. Align all pages to the
  locked families (§10).
- The eyebrow (11px, uppercase, 0.17em) is the **one** deliberate
  uppercase-tracked style on the site. Everything else is sentence case.
- Headline `<em>` is not italic — `font-style: normal` with the accent colour
  (`experience.css:173-176`); on the homepage the `<em>` is navy `#141D39`.
- Body copy is muted `#566174` on ivory; headings are ink. Paragraphs cap at
  65ch.
- Weights above 600 (hero 650, labels 650–700) are shipped values; keep new
  work at 400–600 unless matching an existing locked element.

## 3. Components

### Buttons

- **Primary `.experience-button`** — flat navy, white text, `min-height 48px`,
  `padding 12px 23px`, `gap 12px`, font 14px / 600, `border-radius 12px`
  (`experience.css:100-118`). Hover: `#253C60` + `translateY(-1px)`.
  **Homepage override:** background `#141D39`, `border-radius: 999px` (pill)
  (`experience.css:1037-1046`). No glow, no shadow, no gradient on any button.
  Disabled: opacity 0.65, cursor wait. **Open alignment:** the 12px base vs
  the homepage pill disagree — the pill is the locked homepage treatment; align
  the base to it (§10).
- **Secondary / discover `.experience-discover`** — text button, no background
  or border, ink text, weight 650, with a 48px circle outline (1px `#141D39`,
  `border-radius: 50%`) holding the play glyph (`experience.css:1110-1128,1272-1280`).
- **Text link `.experience-text-link`** — plain link with `→`, no underline
  (`Home.tsx:246-251`).
- **Focus:** 3px `#456CAA` outline, 4px offset; `#141D39` on the homepage.

### Header / navigation

- Sticky-feel header, ivory `rgba(250,247,241,0.98)`, 1px bottom border
  `#E4DFD4`, inner width `min(1280px, 100% − 64px)`, `min-height 88px`
  (`experience.css:49-67`). Homepage: header is absolute over the hero with an
  ivory fade gradient (`experience.css:1015-1024`).
- Nav links: 13px, weight 600, ink; gap 23px (`experience.css:89-98`). Links:
  How it works, Feasibility, Ecosystem, Knowledge centre, Contact, Log in
  (quiet text link), Get Started (primary button) (`Header.tsx:40-48`).
- Mobile: links collapse into one menu button (44px min touch target),
  `aria-expanded` / Escape to close (`Header.tsx:25-33,600-623`).
- Skip link "Skip to content" (`Header.tsx:18-20`).

### Hero (homepage)

- Full-viewport scene: `min-height min(900px, 100svh)`, padding
  `130px … 115px`, text over a full-bleed photographic composite
  (`/homepage/hero-composite-desktop.webp`; portrait variant on small screens)
  with **ivory legibility scrims only** — 90° ivory fade
  (`rgba(248,242,239,0.92→0.04)`) plus a 0° navy scrim (`rgba(14,20,37,0.16)`)
  (`experience.css:1051-1074,1195-1214`). No purple gradient, no glow, no blob.
- Copy block max 650px / 54vw; eyebrow = brand name; H1 "Redevelopment,
  / Reimagined."; lede 19–22px; one primary + one secondary action
  (`Home.tsx:111-138`). The hero note ("A clearer beginning. A connected
  journey.") is hidden on the homepage treatment (`experience.css:1125-1127`).
- **Stakeholder bar** — dark translucent strip (`rgba(28,27,23,0.86)`,
  `backdrop-filter: blur(12px)`, 1px `rgba(255,255,255,0.18)` border, radius
  18px), 4 role links with 20px lucide icons, white 14px/600 text, hover
  `#BFD4F6` (`experience.css:1130-1165`; `Home.tsx:145-161`). **Do not touch
  the hero** — its overlap fix at narrow widths belongs to Codex.
- Intro-video overlay: fixed, `rgba(14,20,37,0.88)` backdrop, ivory frame
  `#F7F2EA`, radius 18px, padding 14px (`experience.css:1282-1297`).

### Cards

- **Audience cards** (`.experience-audience`): `#FFFDF9`, 1px `#E7E0D6`,
  radius 18px, padding `28px 24px`, 4-column grid, gap 20px. Icon tile 54px,
  radius 15px, `#E8EDF5` / navy icon (alternating cards: `#F7EAD2` / `#825D23`).
  Hover: `translateY(-3px)` + soft shadow (`experience.css:293-335`).
- **Step cards** (`.experience-steps button`): `#FFFDF9`, 1px `#E7E0D6`, radius
  18px, padding 22px, 4-column grid, gap 20px, joined by a dashed connector
  line `#99ACC8` (`experience.css:228-259`). Active: border `#526B9C`,
  background `#F0EEF8` (lavender-tinted — flagged in §10). Step number: 32px
  navy circle, white 11px (`experience.css:261-271`). Detail strip below:
  `#EEF1F6`, radius 12px, padding `20px 24px`, 14px (`experience.css:284-292`).
- **Feasibility dark panel** (`.experience-feasibility`): `#172943`, white text,
  radius 24px, padding 48px, 2-column grid, gap 40px; outline Building2 icon
  (92px, stroke 1) + "INFORMATION → REVIEW → NEXT STEPS"
  (`experience.css:354-389`; `Home.tsx:223-257`).
- **Contact form** (`.experience-contact-form`): `#FFFDF9`, 1px `#E7E0D6`,
  radius 20px, padding 30px, gap 18px; labels 12px/650 stacked with 8px gap;
  consent row with 18px checkbox, `accent-color #14223B`
  (`experience.css:460-507`).
- **Option / chip cards** (`.experience-option-card`, feasibility + intake):
  full-width, inherits font/colour; selected state = 1px navy border +
  `box-shadow: 0 0 0 1px #141D39` — a ring, not a glow
  (`experience.css:1448-1457`).
- **Other cards:** tentative-feasibility card, document card, DCPR card,
  ecosystem card, organisation detail/claim cards — same language: paper
  `#FFFDF9`, hairline `#E7E0D6`, radius 18–24px
  (`experience.css:1339-1400,1528,1644,811-860,949-990`).

### Inputs

- Text inputs, selects, textareas: 1px border `#D6D8DC`, radius 9px, padding
  12px, 14px, white background, ink text, full width
  (`experience.css:477-490`). Dashboard variants use the same treatment
  (`experience.css:1793-1816`). Two-column form rows: grid, gap 16px.
- No floating labels, no pill inputs, no coloured input borders.

### Chips / badges / links

- No `PRO` / `New` / `Beta` badges anywhere on the homepage. Counts and meta
  are quiet text (often mono). Links inherit colour, no underline except in
  running text contexts. Footer: `#EEE8DF`, 2-column grid, nav in 2 columns,
  13px, 12px notes (`experience.css:528-552`; `Header.tsx:54-81`).

### Icons

- **One set: lucide line icons** (`Home.tsx:3-12`). Sizes in use: 16–18px on
  buttons, 20px in the stakeholder bar, 25–26px on cards, 92px outline for the
  feasibility motif. Icon colour = text-role colour, never a colour of its own
  (except the two audience-tile treatments above). No emoji anywhere on the
  homepage — the only glyphs are `▶` (play, `Home.tsx:133`) and `→` arrows.

## 4. Spacing and elevation

- **Containers:** `min(1200px, 100% − 64px)` centred; header inner
  `min(1280px, 100% − 64px)`; homepage content `min(1296px, 100% − 10vw)`
  (`experience.css:45-47,57-63,1025-1028`).
- **Rhythm:** hero gap 38px; section gaps 20–40px; audience/step grids gap
  20px (12px ≤1100px); card padding 22–30px; form gap 18px; feasibility panel
  margin-top 70px, padding 48px.
- **4px grid:** most spacing is on a 4px grid, but several shipped values are
  not (hero padding 130/115px, hero gap 38px, header padding 23px, nav gap
  23px, breakpoint gaps 15px/35px). New work must use multiples of 4; fix the
  off-grid values when a component is next touched (§10).
- **Breakpoints:** 1100px, 900px, 600px (`experience.css:564-760,1170-1244`).
  Mobile: hero `min-height 820px`, padding `145px 22px 172px`, stakeholder bar
  becomes 2 columns, buttons full-width.
- **Radius scale:** base token `--radius: 0.5rem` (8px) in `index.css:147`
  (sm −4, md −2, lg 8, xl +4). In practice: inputs 9px, buttons 12px (pill
  999px on homepage), detail strip 12px, cards 18–20px, feasibility panel
  24px, hero tower arch `170px 170px 24px 24px` (non-home treatment).
  Nested radius: inner = outer − padding, never below 4px.
- **Elevation:** shadows are **neutral, soft, small** — `0 24px 50px #26395018`
  (tower), `0 12px 30px #29365012` (card hover), `0 8px 26px #2936500C`,
  `0 10px 20px #14223B18`, video frame `0 24px 60px rgba(10,14,26,0.45)`.
  The `index.css` shadow tokens are all zero-alpha (`hsl(… / 0)`) — effectively
  no shadow; **do not copy them**. No coloured shadows, no glows.
- **Motion:** named transitions only — `background 0.2s, transform 0.2s`
  (buttons), `transform 0.2s, box-shadow 0.2s` (cards). Hover lift is 1px
  (button) / 3px (card); press is a tiny scale-down. One looping animation
  exists — the dashed step-connector `blueprint-connect 4s ease-in-out infinite`
  (`experience.css:234-242`, keyframes 559-562) — flagged for removal or
  one-shot use (§10). `prefers-reduced-motion` is honoured only for stakeholder
  links today; extend it to every animation.

## 5. Imagery

- Hero: photographic composites `/homepage/hero-composite-desktop.webp` and
  `/homepage/hero-composite-portrait.webp`; legacy tower
  `/renova-hero-tower-44.webp` (also the `og:image`, `index.html:14`). Intro
  video `/renova-intro.mp4` (placeholder source; owner-supplied video replaces
  it in one line, `Home.tsx:22-26`).
- No stock blobs, orbs, robots, glowing brains or holograms. The one visual
  moment per screen is the real product/photography, never decoration.
- Logo: see §0. Never a gradient wordmark, sparkle tile, glossy orb or glow.

## 6. Aesthetic

Calm, consulting, editorial. Ivory paper, deep navy ink, Playfair Display
headlines with tight tracking and a navy (non-italic) emphasis word, DM Sans
body in muted slate-blue, one warm gold note, hairline sand borders, generous
white space, real photography of Mumbai towers. The visual richness lives in
one place per screen — the hero photograph and the logo's bridge curve — while
the chrome (nav, buttons, cards, forms) stays quiet. It should read as a
trusted adviser for a housing society's biggest decision, not as a startup
landing page: no shouting, no glow, no purple, no emoji, no hype.

## 7. Design do's

- Do use navy `#141D39` for text, headings and primary actions on ivory
  `#FAF7F1`; keep surfaces paper `#FFFDF9` with `#E7E0D6` hairlines.
- Do use Playfair Display for headings, DM Sans for everything else, DM Mono
  for chapter numbers and short meta.
- Do keep one primary action and at most one secondary action per section.
- Do keep copy plain and specific: what NIRMAQ does, for whom, in plain words;
  never invent figures, promises or claims. Feasibility is "a first look, never
  a commitment" (`Home.tsx:237-239,281-283`).
- Do use lucide line icons at one size per context, in the text colour.
- Do keep gradients to legibility scrims inside one neutral (ivory or navy
  fading to transparent) — never hue-to-hue.
- Do keep shadows neutral, soft and small; depth from surface steps + hairlines.
- Do keep spacing on a 4px grid, equal things equal, groups tighter inside
  than between.
- Do keep the logo as the flat navy/ivory line mark; founder is Aziz Parihar.
- Do honour `prefers-reduced-motion` and keep a visible focus ring.

## 8. Design don'ts

- Don't use purple/violet/pink gradients, gradient text, glows, coloured
  shadows, radial washes or blobs. (Residue to remove: `--lavender #EEEBF7`,
  `#62607F`, `#766389`, `#6B668D`, `#F0EEF8`.)
- Don't use Inter, or any font outside Playfair Display / DM Sans / DM Mono.
- Don't use emoji as icons, labels or decoration; don't use `▶`/`→` as a
  substitute for a real icon where an icon exists (lucide `Play`).
- Don't shout: no all-caps tracked labels except the single 11px eyebrow style;
  no exclamation marks; no hype words (supercharge, seamless, unlock, magic,
  revolutionize, game-changing, AI-powered).
- Don't use weights above 600 for new type (hero 650 is a shipped exception).
- Don't make every button/card a pill; don't use `999px` except the locked
  homepage primary button.
- Don't invent features, figures, areas, FSI/TDR numbers, addresses, prices or
  phone numbers. Don't add `PRO` / `New` / `Beta` badges.
- Don't copy Apple / Stripe / Linear. Don't swap one trend for another (glass,
  grain, neon, bento).
- Don't touch the hero, safety, auth, DB, theme, logo or factual copy without
  Aditi's explicit go-ahead.

## 9. Sources (main `45f62ab`, read 29 Nov 2026)

| File | Used for |
|---|---|
| `artifacts/renova/src/index.css` (631 lines) | Font import, HSL tokens, radius/shadow tokens, app-shell vars, elevate system |
| `artifacts/renova/src/experience/experience.css` (1,927 lines) | All component styles cited above |
| `artifacts/renova/src/brand.ts` | Brand name, origin, contact email |
| `artifacts/renova/src/experience/page-meta.ts` | Titles, descriptions, canonical URLs |
| `artifacts/renova/index.html` | Title, meta/OG, favicon, hero OG image |
| `artifacts/renova/src/experience/Home.tsx` (395 lines) | Homepage structure, copy, icons |
| `artifacts/renova/src/experience/Header.tsx` (81 lines) | Header, nav, footer |
| `artifacts/renova/src/App.tsx` (2,584 lines) | Hero wiring only (`RenovaHome`, intro-splash decision) |
| `artifacts/renova/public/brand/` | Logo PNGs (4 files, sizes above) |

## 10. Open corrections — locked theme vs shipped code (decisions needed)

1. **Fonts outside the homepage:** `experience.css` base still sets Inter and
   ink `#14223B`; only `.renova-home-reference` was corrected to DM Sans /
   Playfair / `#141D39` (Phase 1, `experience.css:1251-1265`). Extend the
   locked families and ink to every page.
2. **Button radius split:** base 12px vs homepage pill 999px. Decide: pill
   everywhere (recommended — matches the locked homepage) or 12px everywhere.
3. **Lavender / purple-grey residue:** delete `--lavender #EEEBF7`,
   recolour `#62607F` → `#141D39`, `#766389` / `#6B668D` → navy/muted,
   step-active `#F0EEF8` → a neutral tint.
4. **Token layer:** `index.css` HSL system (`#EDF3F7` background,
   `#06192D` primary, `#31A1DD` accent, dark-mode orange `#E9964E`) conflicts
   with the locked palette. Reconcile or stop using it for the experience layer.
5. **Off-grid spacing:** 115px, 130px, 38px, 23px, 15px, 35px — normalise to
   multiples of 4 when each component is next touched.
6. **Looping motion:** `blueprint-connect 4s infinite` — make it one-shot or
   static; extend `prefers-reduced-motion` beyond stakeholder links.
7. **Hero weight 650** exceeds the 600 cap used elsewhere; confirm or reduce.
8. **Ivory mapping:** ivory = shipped cream `#FAF7F1` (no other ivory hex in
   source) — confirm with Aditi when this file is reviewed.
9. **Unverified in this extraction (not in source):** whether the live site at
   nirmaq.in currently serves exactly `main 45f62ab`; the rendered hero at
   narrow widths (Codex-owned overlap fix); mail deliverability of
   `info@nirmaq.in` (source marks it display-only, unverified).

---
*Prepared by Muse (subagent, Prompt M Task 1), 29 Nov 2026, from source on
`main 45f62ab`. Added to the repo on branch `codex/prompt-i-addendum-design-m`,
29 Nov 2026, after Aditi's go-ahead to resume the build.*
