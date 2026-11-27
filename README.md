# Espresso Log for Obsidian

Track espresso settings, time your shots, rate how they taste, keep tabs on your beans and equipment, and save your favourite drink recipes, right inside your vault. Works on desktop and mobile.

By **bearbaitdesigns** · MIT licensed

## Features

- **Full-page Espresso Log.** Opens as a tab in the main editor area (not the sidebar) with **Shots**, **Beans**, **Recipes** and **Guide** sections and a row of your favourite drinks along the top.
- **Log shot modal** with a built-in shot timer. The ring shades your target window (25–32 s by default) and fills in the shot time when you stop it.
- **Live brew ratio and dial-in hint.** Combines shot time with a sour / balanced / bitter taste call to suggest grinding finer or coarser, pulling longer or shorter, or changing the water temperature.
- **Taste ratings:** sweetness, acidity, body and finish (1–5) plus an overall rating (1–10 or 1–5).
- **Beans.** Add each bag with roaster, origin, process, roast level, roast date, bag size and flavour notes. Pick it from a list when you log a shot (or add a new one right there). Bean cards show days off roast, roughly how much coffee is left, your best recipe and a strip of shot times. Mark a bag finished when it runs out.
- **Espresso guide.** Starting points for each roast level (light to dark): ratio, shot time, water temperature, grind and rest time, with tips for each. Also covers when to grind finer or coarser, brew ratios (ristretto, normale, lungo), extraction time, fixing shots by taste, and prep technique. When you pick a bean with a roast level, the shot form shows that roast's targets.
- **Equipment.** Set your grinder and espresso machine once in settings; every new shot records them.
- **Smart prefill:** reuses your last bean, dose and temperature and that bean's last grind. **Repeat best for bean** loads the bean's highest-rated recipe.
- **Drink recipes with favourites.** Save drinks like a cortado, cappuccino or peppermint mocha with shots, milk and texture, hot water, syrups, toppings, cup size and steps. Star the ones you love, search them, and tap **Make it** to log a shot for that drink. Each card shows a little cup layered to the recipe, how often you've made it, and when.
- **Starter recipes:** cortado, cappuccino, flat white, latte, macchiato, Americano, peppermint mocha and iced latte, added with one click.
- **Shots page:** totals, average rating and your most-made drink, a card per bean with days off roast, best recipe and a strip of shot times coloured by taste, plus recent shots.
- **Everything is plain notes.** Shots and recipes are Markdown files with frontmatter properties, so search, Dataview and Bases all work with them.
- **Embeddable blocks:** `espresso-shots` for tables or cards, `espresso-recipe` for a recipe card.

## Usage

- Click the coffee cup in the ribbon, or run **Espresso Log: Open Espresso Log**.
- Other commands: **Log espresso shot**, **Add new bean**, **Open beans**, **Open espresso guide**, **Log shot using last settings**, **New drink recipe**, **Open drink recipes** and **Add starter drink recipes**.
- In the log form, <kbd>Ctrl/Cmd</kbd>+<kbd>Enter</kbd> saves.

### `espresso-shots` block

````markdown
```espresso-shots
bean: Guji Natural
limit: 20
```
````

Options (all optional):

| Option       | What it does                                                   |
| ------------ | -------------------------------------------------------------- |
| `bean`       | Only shots of this bean                                        |
| `roaster`    | Only shots from this roaster                                   |
| `drink`      | Only shots made for this drink                                 |
| `min_rating` | Only shots rated at least this                                 |
| `limit`      | Max rows (default 50)                                          |
| `view`       | `beans` for bean cards (add `status: all` to include finished), `recipes` or `favorites` for recipe cards |

### `espresso-bean` block

Bean notes include an empty `espresso-bean` block that renders the note's own bean card. Use `name: Guji Natural` to show a bean in any other note.

### `espresso-guide` block

Embed the full guide in any note, or one roast level with `roast: light` (also `medium-light`, `medium`, `medium-dark`, `dark`).

### `espresso-recipe` block

Recipe notes include an empty `espresso-recipe` block that renders the note's own recipe card with its steps. Use `name: Cortado` to show a recipe in any other note.

### Shot note format

```yaml
---
type: espresso-shot
date: "2026-11-26 08:30"
drink: "Cortado"        # or "Straight espresso"
bean: "Guji Natural"
roaster: "Hilltop Roasters"
roast_date: 2026-11-14
grinder: "Niche Zero"
machine: "Breville Bambino Plus"
grind: "11"
dose: 18
yield: 40
ratio: 2.22
time: 30
temp: 94
balance: balanced   # sour | balanced | bitter
sweetness: 4
acidity: 4
body: 3
finish: 4
rating: 9
tags:
  - espresso
---
```

### Bean note format

```yaml
---
type: espresso-bean
name: "Guji Natural"
roaster: "Hilltop Roasters"
origin: "Ethiopia"
process: "Natural"
roast_level: "Light"
roast_date: 2026-11-14
bag_g: 250
flavor_notes:
  - "Blueberry"
  - "Cocoa"
status: active          # active | finished
tags:
  - espresso
  - bean
---
```

### Recipe note format

```yaml
---
type: espresso-recipe
name: "Peppermint mocha"
favorite: true
temperature: hot        # hot | iced
shots: 2
water_ml: 0
milk: "Whole milk"
milk_ml: 240
texture: "Microfoam"    # None | Thin microfoam | Light microfoam | Microfoam | Thick foam
syrups:
  - "Chocolate sauce 20 g"
  - "Peppermint syrup 15 ml"
toppings: "Whipped cream, crushed candy cane"
cup_ml: 350
rating: 9
steps:
  - "Stir the chocolate sauce and peppermint syrup together in the cup."
  - "Pull a double shot over it and stir until the chocolate melts."
tags:
  - espresso
  - recipe
---
```

Any note with `type: espresso-shot`, `espresso-bean` or `espresso-recipe` counts, wherever it lives, so you can edit or move notes freely. A shot counts toward a recipe when its `drink` matches the recipe's `name`.

## Settings

Grinder and espresso machine; shots, beans and recipes folders; default dose and water temperature; target time window, rating scale, whether to open a shot note after saving, and a button to add the starter recipes.

## Install

### With BRAT (easiest until it is in the community list)

1. Install **BRAT** from Community plugins.
2. BRAT → *Add beta plugin* → `bearbaitdesigns/obsidian_espresso`.
3. Enable **Espresso Log** in Community plugins.

### Manually

1. Download `main.js`, `manifest.json` and `styles.css` from the latest [release](https://github.com/bearbaitdesigns/obsidian_espresso/releases).
2. Put them in `<your vault>/.obsidian/plugins/espresso-log/`.
3. Reload Obsidian and enable **Espresso Log**.

## Preview

`docs/preview.html` is a standalone interactive mock-up of the plugin with sample data. Open it in any browser.

## Releasing

There is no build step: `main.js` is the plugin.

1. Bump `version` in `manifest.json` and add the same version to `versions.json` (mapped to the minimum Obsidian version).
2. Commit and push to `main`.
3. Release, either way:
   - **From GitHub:** Actions → **Release Obsidian plugin** → **Run workflow**. It releases the version in `manifest.json` and creates the tag.
   - **From the command line:** `git tag 1.0.1 && git push origin 1.0.1`. The tag must match the manifest version.

The action publishes a release with `main.js`, `manifest.json` and `styles.css` attached.
