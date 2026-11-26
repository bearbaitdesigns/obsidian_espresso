# Espresso Log for Obsidian

Track espresso settings, time your shots and rate how they taste, right inside your vault. Works on desktop and mobile.

By **bearbaitdesigns** · MIT licensed

## Features

- **Log shot modal** with a built-in shot timer. The ring shades your target window (25–32 s by default) and fills in the shot time when you stop it.
- **Live brew ratio and dial-in hint.** Combines shot time with a sour / balanced / bitter taste call to suggest grinding finer or coarser, pulling longer or shorter, or changing the water temperature.
- **Taste ratings:** sweetness, acidity, body and finish (1–5) plus an overall rating (1–10 or 1–5).
- **Smart prefill:** reuses your last bean, grinder, dose and temperature. Picking a known bean fills its roaster, roast date and last grind, and **Repeat best for bean** loads that bean's highest-rated recipe.
- **Dashboard sidebar:** shot counts, average rating, a card per bean with days off roast, best recipe and a strip of recent shot times coloured by taste, plus your recent shots.
- **Shots are plain notes.** Each shot is a Markdown file with frontmatter properties, so search, Dataview and Bases all work with it.
- **Embeddable tables** with an `espresso-shots` code block.

## Usage

- Click the coffee cup in the ribbon, or run **Espresso Log: Log espresso shot** from the command palette.
- **Espresso Log: Open espresso dashboard** opens the sidebar.
- **Espresso Log: Log shot using last settings** prefills the form from your previous shot, yield included.
- In the log form, <kbd>Ctrl/Cmd</kbd>+<kbd>Enter</kbd> saves.

### Code block

````markdown
```espresso-shots
bean: Guji Natural
limit: 20
```
````

Options (all optional):

| Option       | What it does                                   |
| ------------ | ---------------------------------------------- |
| `bean`       | Only shots of this bean                        |
| `roaster`    | Only shots from this roaster                   |
| `min_rating` | Only shots rated at least this                 |
| `limit`      | Max rows (default 50)                          |
| `view`       | `beans` shows per-bean cards instead of a table |

### Shot note format

```yaml
---
type: espresso-shot
date: "2026-11-26 08:30"
bean: "Guji Natural"
roaster: "Hilltop Roasters"
roast_date: 2026-11-14
grinder: "Niche Zero"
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

Any note with `type: espresso-shot` counts, wherever it lives, so you can edit or move shots freely.

## Settings

Shots folder, default grinder, dose and water temperature, target time window, rating scale, and whether to open the note after saving.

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
