/*
 * Espresso Log — an Obsidian plugin for dialing in espresso and keeping
 * your favourite drink recipes.
 * Author: bearbaitdesigns
 * License: MIT
 *
 * Plain CommonJS so it runs without a build step. Shots and recipes are
 * normal Markdown notes with frontmatter (type: espresso-shot /
 * espresso-recipe), so search, Dataview and Bases can read the same data.
 */
"use strict";

const {
  Plugin,
  Modal,
  ItemView,
  PluginSettingTab,
  Setting,
  Notice,
  TFile,
  MarkdownRenderChild,
  normalizePath,
  debounce,
  setIcon,
  moment,
} = require("obsidian");

const VIEW_TYPE = "espresso-log-view";
const SHOT_TYPE = "espresso-shot";
const RECIPE_TYPE = "espresso-recipe";
const CHANGED = "espresso-log:changed";
const BALANCE = { sour: -1, balanced: 0, bitter: 1 };
const BALANCE_NAME = { "-1": "Sour", "0": "Balanced", "1": "Bitter" };
const RING_MAX = 45; // seconds shown on the timer ring
const STRAIGHT = "Straight espresso";
const TEXTURES = ["None", "Thin microfoam", "Light microfoam", "Microfoam", "Thick foam"];
const FOAM_SHARE = { "thin microfoam": 0.08, "light microfoam": 0.12, microfoam: 0.15, "thick foam": 0.4 };

const DEFAULT_SETTINGS = {
  shotsFolder: "Espresso/Shots",
  recipesFolder: "Espresso/Recipes",
  defaultGrinder: "",
  defaultDose: 18,
  defaultTemp: 93,
  targetMin: 25,
  targetMax: 32,
  openAfterSave: false,
  ratingScale: 10,
};

const STARTER_RECIPES = [
  {
    name: "Cortado", temperature: "hot", shots: 2, milk: "Whole milk", milkMl: 60, texture: "Light microfoam", cupMl: 135,
    steps: ["Pull a double shot into a 4.5 oz glass.", "Steam milk with very little air to about 60 °C.", "Pour roughly equal parts milk to espresso."],
  },
  {
    name: "Cappuccino", temperature: "hot", shots: 2, milk: "Whole milk", milkMl: 120, texture: "Thick foam", cupMl: 180,
    steps: ["Pull a double shot into a 6 oz cup.", "Stretch the milk longer for a thick, airy foam, to 60–65 °C.", "Pour so the cup is about one third espresso, one third milk, one third foam."],
  },
  {
    name: "Flat white", temperature: "hot", shots: 2, milk: "Whole milk", milkMl: 110, texture: "Thin microfoam", cupMl: 160,
    steps: ["Pull a double ristretto (about 1:1.5).", "Steam milk with just a little air for a glossy, thin microfoam.", "Pour low and fast for a flat surface."],
  },
  {
    name: "Latte", temperature: "hot", shots: 2, milk: "Whole milk", milkMl: 240, texture: "Microfoam", cupMl: 350,
    steps: ["Pull a double shot into a 12 oz cup.", "Steam milk to 60–65 °C with a smooth microfoam.", "Pour and finish with latte art."],
  },
  {
    name: "Macchiato", temperature: "hot", shots: 2, milk: "Whole milk", milkMl: 15, texture: "Thick foam", cupMl: 90,
    steps: ["Pull a double shot into a demitasse.", "Spoon a dollop of thick foam on top."],
  },
  {
    name: "Americano", temperature: "hot", shots: 2, waterMl: 180, texture: "None", cupMl: 240,
    steps: ["Fill the cup with hot water just off the boil.", "Pull a double shot over the water to keep the crema."],
  },
  {
    name: "Peppermint mocha", temperature: "hot", shots: 2, milk: "Whole milk", milkMl: 240, texture: "Microfoam", cupMl: 350,
    syrups: ["Chocolate sauce 20 g", "Peppermint syrup 15 ml"], toppings: "Whipped cream, crushed candy cane",
    steps: ["Stir the chocolate sauce and peppermint syrup together in the cup.", "Pull a double shot over it and stir until the chocolate melts.", "Steam milk to 60–65 °C with a little foam and pour.", "Top with whipped cream and crushed candy cane."],
  },
  {
    name: "Iced latte", temperature: "iced", shots: 2, milk: "Whole milk", milkMl: 200, texture: "None", cupMl: 400, toppings: "Ice",
    steps: ["Fill a tall glass with ice and the cold milk.", "Pull a double shot and pour it over the top."],
  },
];

/* ---------- helpers ---------- */

const num = (v) => {
  const n = parseFloat(v);
  return Number.isFinite(n) ? n : 0;
};
const ratioOf = (s) => (s.dose ? s.yield / s.dose : 0);
const balanceName = (b) => BALANCE_NAME[String(b)] || "Balanced";
const safeName = (s) => String(s || "Untitled").replace(/[\\/:*?"<>|#^[\]]/g, "-").replace(/\s+/g, " ").trim();
const yamlStr = (v) => JSON.stringify(String(v ?? ""));
const toList = (v) => (Array.isArray(v) ? v.map(String) : v ? String(v).split(/\n|;/) : []).map((x) => x.trim()).filter(Boolean);
const same = (a, b) => String(a || "").toLowerCase() === String(b || "").toLowerCase();

const daysBetween = (from, to) => {
  if (!from) return null;
  const a = moment(from, ["YYYY-MM-DD", moment.ISO_8601]);
  if (!a.isValid()) return null;
  return Math.max(0, moment(to || undefined).startOf("day").diff(a.startOf("day"), "days"));
};

function dialInHint(time, balance, min, max) {
  if (!time) return { ok: false, title: "Pull the shot", text: "Start the timer with the pump and stop it when you stop the shot." };
  if (time < min) {
    return { ok: false, title: "Running fast: grind finer", text: balance < 0 ? "Fast and sour means under-extracted. Go 1–2 steps finer." : "Go 1 step finer to slow it into the window." };
  }
  if (time > max) {
    return { ok: false, title: "Running slow: grind coarser", text: balance > 0 ? "Slow and bitter means over-extracted. Go 1–2 steps coarser." : "Go 1 step coarser to speed it up." };
  }
  if (balance < 0) return { ok: false, title: "In time but sour", text: "Pull ~2 g longer or raise the water 1 °C." };
  if (balance > 0) return { ok: false, title: "In time but bitter", text: "Stop ~2 g earlier or drop the water 1 °C." };
  return { ok: true, title: "Dialed in", text: "Time and taste both land. Keep this recipe." };
}

function groupByBean(shots) {
  const map = new Map();
  for (const s of shots) {
    if (!map.has(s.bean)) map.set(s.bean, []);
    map.get(s.bean).push(s);
  }
  return [...map].map(([name, list]) => ({
    name,
    list,
    roaster: list[0].roaster,
    roastDate: list[0].roastDate,
    avg: list.reduce((a, s) => a + s.rating, 0) / list.length,
    best: [...list].sort((a, b) => b.rating - a.rating || b.date.localeCompare(a.date))[0],
  }));
}

function recipeSummary(r) {
  const parts = [`${r.shots || 0} shot${r.shots === 1 ? "" : "s"}`];
  if (r.waterMl) parts.push(`${r.waterMl} ml water`);
  if (r.milkMl) parts.push(`${r.milkMl} ml ${(r.milk || "milk").toLowerCase()}`);
  if (r.texture && !same(r.texture, "none")) parts.push(r.texture.toLowerCase());
  return parts.join(" · ");
}

function recipeFrontmatter(r) {
  const lines = [
    "---",
    `type: ${RECIPE_TYPE}`,
    `name: ${yamlStr(r.name)}`,
    `favorite: ${r.favorite ? "true" : "false"}`,
    `temperature: ${r.temperature === "iced" ? "iced" : "hot"}`,
    `shots: ${num(r.shots)}`,
    `water_ml: ${num(r.waterMl)}`,
    `milk: ${yamlStr(r.milk || "")}`,
    `milk_ml: ${num(r.milkMl)}`,
    `texture: ${yamlStr(r.texture || "None")}`,
  ];
  const syrups = toList(r.syrups);
  lines.push(syrups.length ? "syrups:" : "syrups: []", ...syrups.map((s) => `  - ${yamlStr(s)}`));
  lines.push(`toppings: ${yamlStr(r.toppings || "")}`, `cup_ml: ${num(r.cupMl)}`, `rating: ${num(r.rating)}`);
  const steps = toList(r.steps);
  lines.push(steps.length ? "steps:" : "steps: []", ...steps.map((s) => `  - ${yamlStr(s)}`));
  lines.push("tags:", "  - espresso", "  - recipe", "---");
  return lines.join("\n");
}

/* ---------- plugin ---------- */

module.exports = class EspressoLogPlugin extends Plugin {
  async onload() {
    await this.loadSettings();

    this.registerView(VIEW_TYPE, (leaf) => new EspressoView(leaf, this));

    this.addRibbonIcon("coffee", "Open Espresso Log", () => this.activateView());

    this.addCommand({ id: "open-dashboard", name: "Open Espresso Log", callback: () => this.activateView() });
    this.addCommand({ id: "open-recipes", name: "Open drink recipes", callback: () => this.activateView("recipes") });
    this.addCommand({ id: "log-shot", name: "Log espresso shot", callback: () => this.openLogModal() });
    this.addCommand({ id: "repeat-last-shot", name: "Log shot using last settings", callback: () => this.openLogModal({ repeatLast: true }) });
    this.addCommand({ id: "new-recipe", name: "New drink recipe", callback: () => new RecipeModal(this.app, this).open() });
    this.addCommand({ id: "add-starter-recipes", name: "Add starter drink recipes", callback: () => this.addStarterRecipes() });

    this.registerMarkdownCodeBlockProcessor("espresso-shots", (source, el, ctx) => ctx.addChild(new ShotsTable(el, this, source)));
    this.registerMarkdownCodeBlockProcessor("espresso-recipe", (source, el, ctx) => ctx.addChild(new RecipeBlock(el, this, source, ctx.sourcePath)));

    this.addSettingTab(new EspressoSettingTab(this.app, this));

    const refresh = debounce(() => this.app.workspace.trigger(CHANGED), 300, true);
    this.registerEvent(this.app.metadataCache.on("changed", refresh));
    this.registerEvent(this.app.vault.on("delete", refresh));
    this.registerEvent(this.app.vault.on("rename", refresh));
  }

  async loadSettings() {
    this.settings = Object.assign({}, DEFAULT_SETTINGS, await this.loadData());
  }

  async saveSettings() {
    await this.saveData(this.settings);
    this.app.workspace.trigger(CHANGED);
  }

  frontmatterOf(type) {
    const out = [];
    for (const file of this.app.vault.getMarkdownFiles()) {
      const fm = this.app.metadataCache.getFileCache(file)?.frontmatter;
      if (fm && fm.type === type) out.push([file, fm]);
    }
    return out;
  }

  /** All shots in the vault, newest first. */
  getShots() {
    return this.frontmatterOf(SHOT_TYPE)
      .map(([file, fm]) => ({
        file,
        date: String(fm.date || ""),
        drink: fm.drink ? String(fm.drink) : STRAIGHT,
        bean: String(fm.bean || "Unknown bean"),
        roaster: String(fm.roaster || ""),
        roastDate: fm.roast_date ? String(fm.roast_date) : "",
        grinder: String(fm.grinder || ""),
        grind: fm.grind == null ? "" : String(fm.grind),
        dose: num(fm.dose),
        yield: num(fm.yield),
        time: num(fm.time),
        temp: num(fm.temp),
        balance: typeof fm.balance === "number" ? fm.balance : BALANCE[String(fm.balance || "").toLowerCase()] ?? 0,
        sweetness: num(fm.sweetness),
        acidity: num(fm.acidity),
        body: num(fm.body),
        finish: num(fm.finish),
        rating: num(fm.rating),
      }))
      .sort((a, b) => b.date.localeCompare(a.date));
  }

  /** All drink recipes: favourites first, then most made. */
  getRecipes(shots = this.getShots()) {
    return this.frontmatterOf(RECIPE_TYPE)
      .map(([file, fm]) => {
        const name = String(fm.name || file.basename);
        const made = shots.filter((s) => same(s.drink, name));
        return {
          file,
          name,
          favorite: fm.favorite === true || fm.favorite === "true",
          temperature: same(fm.temperature, "iced") ? "iced" : "hot",
          shots: num(fm.shots),
          waterMl: num(fm.water_ml),
          milk: String(fm.milk || ""),
          milkMl: num(fm.milk_ml),
          texture: String(fm.texture || "None"),
          syrups: toList(fm.syrups),
          toppings: String(fm.toppings || ""),
          cupMl: num(fm.cup_ml),
          rating: num(fm.rating),
          steps: toList(fm.steps),
          made: made.length,
          lastMade: made[0]?.date || "",
        };
      })
      .sort((a, b) => Number(b.favorite) - Number(a.favorite) || b.made - a.made || a.name.localeCompare(b.name));
  }

  openLogModal(opts = {}) {
    new ShotModal(this.app, this, opts).open();
  }

  /** Open the Espresso Log page in the main editor area. */
  async activateView(tab) {
    const { workspace } = this.app;
    let leaf = workspace.getLeavesOfType(VIEW_TYPE)[0];
    if (!leaf) {
      leaf = workspace.getLeaf("tab");
      await leaf.setViewState({ type: VIEW_TYPE, active: true, state: tab ? { tab } : {} });
    } else if (tab) {
      await leaf.setViewState({ type: VIEW_TYPE, active: true, state: { tab } });
    }
    workspace.revealLeaf(leaf);
  }

  async openFile(file) {
    if (file instanceof TFile) await this.app.workspace.getLeaf("tab").openFile(file);
  }

  async ensureFolder(path) {
    const parts = normalizePath(path).split("/").filter(Boolean);
    let cur = "";
    for (const p of parts) {
      cur = cur ? `${cur}/${p}` : p;
      if (!this.app.vault.getAbstractFileByPath(cur)) await this.app.vault.createFolder(cur);
    }
  }

  async uniquePath(folder, base) {
    await this.ensureFolder(folder);
    let path = normalizePath(`${folder}/${base}.md`);
    for (let i = 2; this.app.vault.getAbstractFileByPath(path); i++) path = normalizePath(`${folder}/${base} ${i}.md`);
    return path;
  }

  async saveShot(s) {
    const stamp = moment(s.date, "YYYY-MM-DD HH:mm");
    const label = s.drink && s.drink !== STRAIGHT ? `${s.bean} (${s.drink})` : s.bean;
    const path = await this.uniquePath(this.settings.shotsFolder || "Espresso/Shots", `${stamp.format("YYYY-MM-DD HHmm")} ${safeName(label)}`);
    const balKey = s.balance < 0 ? "sour" : s.balance > 0 ? "bitter" : "balanced";
    const hint = dialInHint(s.time, s.balance, this.settings.targetMin, this.settings.targetMax);
    const recipe = s.drink && s.drink !== STRAIGHT ? this.getRecipes().find((r) => same(r.name, s.drink)) : null;
    const lines = [
      "---",
      `type: ${SHOT_TYPE}`,
      `date: ${yamlStr(s.date)}`,
      `drink: ${yamlStr(s.drink || STRAIGHT)}`,
      `bean: ${yamlStr(s.bean)}`,
      `roaster: ${yamlStr(s.roaster)}`,
      s.roastDate ? `roast_date: ${s.roastDate}` : "roast_date:",
      `grinder: ${yamlStr(s.grinder)}`,
      `grind: ${yamlStr(s.grind)}`,
      `dose: ${s.dose}`,
      `yield: ${s.yield}`,
      `ratio: ${s.dose ? (s.yield / s.dose).toFixed(2) : 0}`,
      `time: ${s.time}`,
      `temp: ${s.temp}`,
      `balance: ${balKey}`,
      `sweetness: ${s.sweetness}`,
      `acidity: ${s.acidity}`,
      `body: ${s.body}`,
      `finish: ${s.finish}`,
      `rating: ${s.rating}`,
      "tags:",
      "  - espresso",
      "---",
      "",
      `**Recipe:** ${s.dose} g → ${s.yield} g in ${s.time} s at ${s.temp} °C, grind ${s.grind || "–"} on ${s.grinder || "grinder"}`,
      recipe ? `**Drink:** [[${recipe.file.basename}|${recipe.name}]]` : "",
      "",
      "## Tasting notes",
      s.notes || "",
      "",
      "## Dial-in",
      `> [!${hint.ok ? "success" : "tip"}] ${hint.title}`,
      `> ${hint.text}`,
      "",
      "## All shots of this bean",
      "```espresso-shots",
      `bean: ${s.bean}`,
      "```",
      "",
    ];
    const file = await this.app.vault.create(path, lines.join("\n"));
    new Notice(`Shot saved: ${file.basename}`);
    if (this.settings.openAfterSave) await this.openFile(file);
    return file;
  }

  recipeBody(r) {
    return [
      "",
      "```espresso-recipe",
      "```",
      "",
      "## Notes",
      r.notes || "",
      "",
      "## Shots pulled for this drink",
      "```espresso-shots",
      `drink: ${r.name}`,
      "```",
      "",
    ].join("\n");
  }

  async createRecipe(r, { silent } = {}) {
    const path = await this.uniquePath(this.settings.recipesFolder || "Espresso/Recipes", safeName(r.name));
    const file = await this.app.vault.create(path, recipeFrontmatter(r) + "\n" + this.recipeBody(r));
    if (!silent) new Notice(`Recipe saved: ${r.name}`);
    return file;
  }

  async updateRecipe(file, r) {
    await this.app.fileManager.processFrontMatter(file, (fm) => {
      fm.type = RECIPE_TYPE;
      fm.name = r.name;
      fm.favorite = !!r.favorite;
      fm.temperature = r.temperature === "iced" ? "iced" : "hot";
      fm.shots = num(r.shots);
      fm.water_ml = num(r.waterMl);
      fm.milk = r.milk || "";
      fm.milk_ml = num(r.milkMl);
      fm.texture = r.texture || "None";
      fm.syrups = toList(r.syrups);
      fm.toppings = r.toppings || "";
      fm.cup_ml = num(r.cupMl);
      fm.rating = num(r.rating);
      fm.steps = toList(r.steps);
    });
    if (safeName(r.name) !== file.basename) {
      const target = normalizePath(`${file.parent ? file.parent.path : ""}/${safeName(r.name)}.md`);
      if (!this.app.vault.getAbstractFileByPath(target)) await this.app.fileManager.renameFile(file, target);
    }
    new Notice(`Recipe updated: ${r.name}`);
  }

  async toggleFavorite(file) {
    await this.app.fileManager.processFrontMatter(file, (fm) => {
      fm.favorite = !(fm.favorite === true || fm.favorite === "true");
    });
  }

  async addStarterRecipes() {
    const have = new Set(this.getRecipes([]).map((r) => r.name.toLowerCase()));
    let added = 0;
    for (const r of STARTER_RECIPES) {
      if (have.has(r.name.toLowerCase())) continue;
      await this.createRecipe(r, { silent: true });
      added++;
    }
    new Notice(added ? `Added ${added} starter recipe${added > 1 ? "s" : ""}` : "All starter recipes are already in your vault");
  }
};

/* ---------- log shot modal ---------- */

class ShotModal extends Modal {
  constructor(app, plugin, opts) {
    super(app);
    this.plugin = plugin;
    this.opts = opts || {};
    this.timer = null;
    this.elapsed = 0;
  }

  onOpen() {
    const { contentEl, modalEl } = this;
    const S = this.plugin.settings;
    const shots = this.plugin.getShots();
    this.beans = groupByBean(shots);
    const recipes = this.plugin.getRecipes(shots);
    const last = shots[0] || {};
    modalEl.addClass("esp-modal");
    const title = this.opts.drink ? `Make ${this.opts.drink}` : "Log espresso shot";
    if (this.setTitle) this.setTitle(title);
    else contentEl.createEl("h2", { text: title });

    this.state = { balance: 0, rating: Math.round(S.ratingScale * 0.7) };
    const body = contentEl.createDiv("esp-body");

    /* timer column */
    const left = body.createDiv("esp-timer");
    const ring = left.createDiv("esp-ring");
    const NS = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(NS, "svg");
    svg.setAttribute("viewBox", "0 0 200 200");
    const C = 2 * Math.PI * 86;
    const mk = (cls, w) => {
      const c = document.createElementNS(NS, "circle");
      for (const [k, v] of [["cx", "100"], ["cy", "100"], ["r", "86"], ["fill", "none"], ["stroke-width", String(w)], ["class", cls]]) c.setAttribute(k, v);
      svg.appendChild(c);
      return c;
    };
    mk("esp-ring-track", 14);
    const win = mk("esp-ring-win", 14);
    win.setAttribute("stroke-dasharray", `${(C * (S.targetMax - S.targetMin)) / RING_MAX} ${C}`);
    win.setAttribute("stroke-dashoffset", `${(-C * S.targetMin) / RING_MAX}`);
    this.prog = mk("esp-ring-prog", 8);
    this.prog.setAttribute("stroke-linecap", "round");
    ring.appendChild(svg);
    const val = ring.createDiv("esp-ring-val");
    this.tVal = val.createEl("b", { text: "0.0" });
    val.createSpan({ text: `seconds · target ${S.targetMin}–${S.targetMax}` });
    this.C = C;

    const tb = left.createDiv("esp-row");
    this.startBtn = tb.createEl("button", { text: "Start", cls: "mod-cta" });
    const resetBtn = tb.createEl("button", { text: "Reset" });
    this.startBtn.onclick = () => this.toggleTimer();
    resetBtn.onclick = () => {
      this.stopTimer(true);
      this.f.time.value = "";
      this.sync();
    };
    const ratioBox = left.createDiv("esp-ratio");
    ratioBox.createSpan({ text: "Brew ratio" });
    this.ratioEl = ratioBox.createEl("b", { text: "1 : –" });
    this.hintEl = left.createDiv("esp-hint");

    /* fields */
    const grid = body.createDiv("esp-grid");
    this.f = {};
    const stamp = Date.now();
    const field = (key, label, type = "text", o = {}) => {
      const wrap = grid.createDiv("esp-field" + (o.full ? " esp-full" : "") + (o.unit ? " esp-unit" : ""));
      const id = `esp-${key}-${stamp}`;
      wrap.createEl("label", { text: label, attr: { for: id } });
      const input = wrap.createEl(type === "textarea" ? "textarea" : type === "select" ? "select" : "input", { attr: { id } });
      if (type !== "textarea" && type !== "select") input.type = type;
      if (o.step) input.step = o.step;
      if (o.inputmode) input.setAttr("inputmode", o.inputmode);
      if (o.placeholder) input.placeholder = o.placeholder;
      if (o.unit) wrap.createEl("i", { text: o.unit });
      this.f[key] = input;
      return input;
    };

    const drink = field("drink", "Drink", "select", { full: true });
    drink.addClass("dropdown");
    drink.createEl("option", { text: STRAIGHT, value: STRAIGHT });
    for (const r of recipes) drink.createEl("option", { text: (r.favorite ? "★ " : "") + r.name, value: r.name });
    drink.value = this.opts.drink && recipes.some((r) => r.name === this.opts.drink) ? this.opts.drink : STRAIGHT;

    const bean = field("bean", "Bean", "text", { full: true });
    const listId = `esp-beans-${stamp}`;
    const dl = grid.createEl("datalist", { attr: { id: listId } });
    this.beans.forEach((b) => dl.createEl("option", { attr: { value: b.name } }));
    bean.setAttr("list", listId);
    field("roaster", "Roaster");
    field("roastDate", "Roast date", "date");
    field("grinder", "Grinder");
    field("grind", "Grind setting", "text", { inputmode: "decimal" });
    field("dose", "Dose in", "number", { step: "0.1", unit: "g", inputmode: "decimal" });
    field("yield", "Yield out", "number", { step: "0.1", unit: "g", inputmode: "decimal" });
    field("time", "Shot time", "number", { step: "0.1", unit: "s", inputmode: "decimal" });
    field("temp", "Water temp", "number", { step: "0.5", unit: "°C", inputmode: "decimal" });

    const segWrap = grid.createDiv("esp-field esp-full");
    segWrap.createEl("label", { text: "Taste balance" });
    const seg = segWrap.createDiv("esp-seg");
    this.segBtns = [-1, 0, 1].map((b) => {
      const btn = seg.createEl("button");
      btn.createSpan({ cls: `esp-dot esp-d${b}` });
      btn.appendText(balanceName(b));
      btn.dataset.b = String(b);
      btn.onclick = () => {
        this.state.balance = b;
        this.sync();
      };
      return btn;
    });

    this.ranges = {};
    for (const [key, label] of [["sweetness", "Sweetness"], ["acidity", "Acidity"], ["body", "Body"], ["finish", "Finish"]]) {
      const w = grid.createDiv("esp-field");
      w.createEl("label", { text: label });
      const r = w.createDiv("esp-range");
      const input = r.createEl("input", { type: "range", attr: { min: "1", max: "5", step: "1", "aria-label": label } });
      input.value = "3";
      const out = r.createEl("output", { text: "3" });
      input.oninput = () => (out.textContent = input.value);
      this.ranges[key] = input;
    }

    const rWrap = grid.createDiv("esp-field esp-full");
    rWrap.createEl("label", { text: `Overall rating (out of ${S.ratingScale})` });
    const stars = rWrap.createDiv("esp-stars");
    this.starBtns = Array.from({ length: S.ratingScale }, (_, i) => {
      const b = stars.createEl("button", { text: String(i + 1), attr: { "aria-label": `${i + 1} out of ${S.ratingScale}` } });
      b.onclick = () => {
        this.state.rating = i + 1;
        this.sync();
      };
      return b;
    });
    field("notes", "Tasting notes", "textarea", { full: true, placeholder: "Stone fruit, syrupy, slight dryness at the end" });

    /* footer */
    const foot = contentEl.createDiv("esp-foot");
    const bestBtn = foot.createEl("button", { text: "Repeat best for bean" });
    foot.createDiv("esp-spacer");
    foot.createEl("button", { text: "Cancel" }).onclick = () => this.close();
    foot.createEl("button", { text: "Save shot", cls: "mod-cta" }).onclick = () => this.save();
    bestBtn.onclick = () => {
      const b = this.beans.find((x) => x.name === this.f.bean.value.trim());
      if (!b) return new Notice("No shots of this bean yet");
      const s = b.best;
      this.f.grinder.value = s.grinder;
      this.f.grind.value = s.grind;
      this.f.dose.value = s.dose || "";
      this.f.yield.value = s.yield || "";
      this.f.temp.value = s.temp || "";
      this.sync();
      new Notice(`Loaded ${s.rating}/${S.ratingScale} recipe`);
    };

    /* prefill */
    this.f.bean.value = last.bean || "";
    this.f.roaster.value = last.roaster || "";
    this.f.roastDate.value = last.roastDate || "";
    this.f.grinder.value = last.grinder || S.defaultGrinder || "";
    this.f.grind.value = last.grind || "";
    this.f.dose.value = last.dose || S.defaultDose || "";
    this.f.temp.value = last.temp || S.defaultTemp || "";
    if (this.opts.repeatLast && last.file) {
      this.f.yield.value = last.yield || "";
      if (last.drink) drink.value = recipes.some((r) => r.name === last.drink) ? last.drink : STRAIGHT;
    }

    bean.addEventListener("input", () => {
      const b = this.beans.find((x) => x.name === bean.value.trim());
      if (b) {
        this.f.roaster.value = b.roaster;
        this.f.roastDate.value = b.roastDate;
        this.f.grind.value = b.list[0].grind;
      }
    });
    contentEl.addEventListener("input", () => this.sync());
    this.scope.register(["Mod"], "Enter", () => {
      this.save();
      return false;
    });
    this.sync();
    window.setTimeout(() => (this.f.bean.value ? this.startBtn : this.f.bean).focus(), 30);
  }

  toggleTimer() {
    if (this.timer) return this.stopTimer(false);
    this.elapsed = 0;
    const t0 = performance.now();
    this.f.time.value = "";
    this.timer = window.setInterval(() => {
      this.elapsed = (performance.now() - t0) / 1000;
      this.sync();
    }, 100);
    this.startBtn.textContent = "Stop";
  }

  stopTimer(reset) {
    if (this.timer) {
      window.clearInterval(this.timer);
      this.timer = null;
      if (!reset) this.f.time.value = this.elapsed.toFixed(1);
    }
    if (reset) this.elapsed = 0;
    if (this.startBtn) this.startBtn.textContent = this.elapsed && !reset ? "Restart" : "Start";
    this.sync();
  }

  sync() {
    if (!this.f) return;
    const S = this.plugin.settings;
    this.segBtns.forEach((b) => b.toggleClass("is-active", Number(b.dataset.b) === this.state.balance));
    this.starBtns.forEach((b, i) => b.toggleClass("is-active", i < this.state.rating));
    const d = num(this.f.dose.value);
    const y = num(this.f.yield.value);
    const t = num(this.f.time.value);
    this.ratioEl.textContent = d && y ? `1 : ${(y / d).toFixed(2)}` : "1 : –";
    const shown = this.timer ? this.elapsed : t;
    this.tVal.textContent = shown.toFixed(1);
    this.prog.setAttribute("stroke-dasharray", `${(this.C * Math.min(shown, RING_MAX)) / RING_MAX} ${this.C}`);
    const h = dialInHint(this.timer ? 0 : t, this.state.balance, S.targetMin, S.targetMax);
    this.hintEl.empty();
    this.hintEl.toggleClass("is-ok", h.ok);
    this.hintEl.createEl("b", { text: h.title });
    this.hintEl.createSpan({ text: h.text });
  }

  async save() {
    if (this.timer) this.stopTimer(false);
    const bean = this.f.bean.value.trim();
    if (!bean) {
      new Notice("Add a bean name first");
      this.f.bean.focus();
      return;
    }
    const shot = {
      date: moment().format("YYYY-MM-DD HH:mm"),
      drink: this.f.drink.value || STRAIGHT,
      bean,
      roaster: this.f.roaster.value.trim(),
      roastDate: this.f.roastDate.value,
      grinder: this.f.grinder.value.trim(),
      grind: this.f.grind.value.trim(),
      dose: num(this.f.dose.value),
      yield: num(this.f.yield.value),
      time: num(this.f.time.value),
      temp: num(this.f.temp.value),
      balance: this.state.balance,
      sweetness: num(this.ranges.sweetness.value),
      acidity: num(this.ranges.acidity.value),
      body: num(this.ranges.body.value),
      finish: num(this.ranges.finish.value),
      rating: this.state.rating,
      notes: this.f.notes.value.trim(),
    };
    try {
      await this.plugin.saveShot(shot);
      this.close();
    } catch (e) {
      console.error(e);
      new Notice("Could not save shot: " + e.message);
    }
  }

  onClose() {
    if (this.timer) window.clearInterval(this.timer);
    this.timer = null;
    this.contentEl.empty();
  }
}

/* ---------- recipe modal (new / edit) ---------- */

class RecipeModal extends Modal {
  constructor(app, plugin, recipe) {
    super(app);
    this.plugin = plugin;
    this.recipe = recipe || null;
  }

  onOpen() {
    const { contentEl, modalEl } = this;
    const r = this.recipe || { temperature: "hot", shots: 2, milk: "Whole milk", texture: "Microfoam", syrups: [], steps: [] };
    modalEl.addClass("esp-modal", "esp-recipe-modal");
    const title = this.recipe ? `Edit ${r.name}` : "New drink recipe";
    if (this.setTitle) this.setTitle(title);
    else contentEl.createEl("h2", { text: title });

    const body = contentEl.createDiv("esp-body");
    const preview = body.createDiv("esp-recipe-preview");
    const grid = body.createDiv("esp-grid");
    this.f = {};
    const stamp = Date.now();
    const field = (key, label, type = "text", o = {}) => {
      const wrap = grid.createDiv("esp-field" + (o.full ? " esp-full" : "") + (o.unit ? " esp-unit" : ""));
      const id = `esp-r-${key}-${stamp}`;
      wrap.createEl("label", { text: label, attr: { for: id } });
      const tag = type === "textarea" ? "textarea" : type === "select" ? "select" : "input";
      const input = wrap.createEl(tag, { attr: { id } });
      if (tag === "input") input.type = type;
      if (tag === "select") {
        input.addClass("dropdown");
        for (const opt of o.options) input.createEl("option", { text: opt, value: opt });
      }
      if (o.placeholder) input.placeholder = o.placeholder;
      if (o.inputmode) input.setAttr("inputmode", o.inputmode);
      if (o.unit) wrap.createEl("i", { text: o.unit });
      this.f[key] = input;
      return input;
    };

    field("name", "Drink name", "text", { full: true, placeholder: "Peppermint mocha" }).value = r.name || "";
    field("temperature", "Served", "select", { options: ["hot", "iced"] }).value = r.temperature;
    field("shots", "Espresso shots", "number", { inputmode: "decimal" }).value = r.shots ?? 2;
    field("milk", "Milk", "text", { placeholder: "Whole, oat…" }).value = r.milk || "";
    field("milkMl", "Milk amount", "number", { unit: "ml", inputmode: "decimal" }).value = r.milkMl || "";
    field("texture", "Milk texture", "select", { options: TEXTURES }).value = TEXTURES.find((t) => same(t, r.texture)) || "None";
    field("waterMl", "Hot water", "number", { unit: "ml", inputmode: "decimal" }).value = r.waterMl || "";
    field("cupMl", "Cup size", "number", { unit: "ml", inputmode: "decimal" }).value = r.cupMl || "";
    field("rating", "Rating (0–10)", "number", { inputmode: "decimal" }).value = r.rating || "";
    field("syrups", "Syrups and sauces (one per line)", "textarea", { full: true, placeholder: "Chocolate sauce 20 g\nPeppermint syrup 15 ml" }).value = toList(r.syrups).join("\n");
    field("toppings", "Toppings", "text", { full: true, placeholder: "Whipped cream, crushed candy cane" }).value = r.toppings || "";
    field("steps", "Steps (one per line)", "textarea", { full: true, placeholder: "Pull a double shot…" }).value = toList(r.steps).join("\n");

    const favWrap = grid.createDiv("esp-field esp-full esp-fav-row");
    const fav = favWrap.createEl("input", { type: "checkbox", attr: { id: `esp-r-fav-${stamp}` } });
    fav.checked = !!r.favorite;
    favWrap.createEl("label", { text: "Favourite", attr: { for: `esp-r-fav-${stamp}` } });
    this.f.favorite = fav;

    const read = () => ({
      name: this.f.name.value.trim(),
      temperature: this.f.temperature.value,
      shots: num(this.f.shots.value),
      milk: this.f.milk.value.trim(),
      milkMl: num(this.f.milkMl.value),
      texture: this.f.texture.value,
      waterMl: num(this.f.waterMl.value),
      cupMl: num(this.f.cupMl.value),
      rating: num(this.f.rating.value),
      syrups: toList(this.f.syrups.value),
      toppings: this.f.toppings.value.trim(),
      steps: toList(this.f.steps.value),
      favorite: this.f.favorite.checked,
    });
    const draw = () => {
      preview.empty();
      const d = read();
      renderCup(preview, d);
      preview.createDiv({ cls: "esp-recipe-sum", text: recipeSummary(d) });
    };
    contentEl.addEventListener("input", draw);
    contentEl.addEventListener("change", draw);
    draw();

    const foot = contentEl.createDiv("esp-foot");
    if (this.recipe) foot.createEl("button", { text: "Open note" }).onclick = () => {
      this.plugin.openFile(this.recipe.file);
      this.close();
    };
    foot.createDiv("esp-spacer");
    foot.createEl("button", { text: "Cancel" }).onclick = () => this.close();
    foot.createEl("button", { text: "Save recipe", cls: "mod-cta" }).onclick = async () => {
      const d = read();
      if (!d.name) {
        new Notice("Give the drink a name");
        this.f.name.focus();
        return;
      }
      try {
        if (this.recipe) await this.plugin.updateRecipe(this.recipe.file, d);
        else await this.plugin.createRecipe(d);
        this.close();
      } catch (e) {
        console.error(e);
        new Notice("Could not save recipe: " + e.message);
      }
    };
    window.setTimeout(() => this.f.name.focus(), 30);
  }

  onClose() {
    this.contentEl.empty();
  }
}

/* ---------- shared renderers ---------- */

/** A small cup drawing whose layers follow the recipe's volumes. */
function renderCup(el, r) {
  const espresso = (r.shots || 0) * 30;
  const water = r.waterMl || 0;
  const milkTotal = r.milkMl || 0;
  const foam = milkTotal * (FOAM_SHARE[String(r.texture || "").toLowerCase()] || 0);
  const syrup = r.syrups && r.syrups.length ? Math.max(15, espresso * 0.25) : 0;
  const total = espresso + water + milkTotal + syrup;
  const cap = Math.max(total, r.cupMl || 0, 60);
  const cup = el.createDiv({ cls: "esp-cup" + (r.temperature === "iced" ? " is-iced" : "") });
  cup.setAttr("aria-hidden", "true");
  const layers = [
    ["syrup", syrup],
    ["espresso", espresso],
    ["water", water],
    ["milk", milkTotal - foam],
    ["foam", foam],
  ];
  for (const [kind, ml] of layers) {
    if (ml <= 0) continue;
    const l = cup.createDiv(`esp-layer esp-layer-${kind}`);
    l.style.height = `${(ml / cap) * 100}%`;
  }
  return cup;
}

function renderRecipeCard(el, plugin, r, { full } = {}) {
  const S = plugin.settings;
  const card = el.createDiv("esp-recipe" + (r.favorite ? " is-fav" : ""));
  const top = card.createDiv("esp-recipe-top");
  renderCup(top, r);
  const head = top.createDiv("esp-recipe-head");
  const name = head.createEl("b", { text: r.name });
  name.onclick = () => plugin.openFile(r.file);
  head.createDiv({ cls: "esp-muted esp-small", text: [r.temperature === "iced" ? "Iced" : "Hot", r.cupMl ? `${r.cupMl} ml cup` : ""].filter(Boolean).join(" · ") });
  const star = top.createEl("button", { cls: "esp-star clickable-icon", attr: { "aria-label": r.favorite ? "Remove from favourites" : "Add to favourites", "aria-pressed": String(r.favorite) } });
  setIcon(star, "star");
  star.onclick = (e) => {
    e.stopPropagation();
    plugin.toggleFavorite(r.file);
  };

  card.createDiv({ cls: "esp-recipe-sum", text: recipeSummary(r) });
  if (r.syrups.length || r.toppings) {
    const chips = card.createDiv("esp-chips");
    r.syrups.forEach((s) => chips.createSpan({ cls: "esp-chip", text: s }));
    if (r.toppings) chips.createSpan({ cls: "esp-chip esp-chip-top", text: r.toppings });
  }
  if (full && r.steps.length) {
    const ol = card.createEl("ol", { cls: "esp-steps" });
    r.steps.forEach((s) => ol.createEl("li", { text: s }));
  }
  const meta = card.createDiv("esp-recipe-meta esp-small esp-muted");
  const bits = [r.made ? `Made ${r.made}×` : "Not made yet"];
  if (r.lastMade) bits.push(`last ${moment(r.lastMade, "YYYY-MM-DD HH:mm").format("MMM D")}`);
  if (r.rating) bits.push(`rated ${r.rating}/10`);
  meta.setText(bits.join(" · "));

  const actions = card.createDiv("esp-recipe-actions");
  actions.createEl("button", { text: "Make it", cls: "mod-cta" }).onclick = () => plugin.openLogModal({ drink: r.name });
  actions.createEl("button", { text: "Edit" }).onclick = () => new RecipeModal(plugin.app, plugin, r).open();
  if (!full) actions.createEl("button", { text: "Open" }).onclick = () => plugin.openFile(r.file);
  return card;
}

function renderTable(el, plugin, shots) {
  const S = plugin.settings;
  if (!shots.length) {
    el.createEl("p", { text: "No espresso shots yet.", cls: "esp-muted" });
    return;
  }
  const showDrink = shots.some((s) => s.drink !== STRAIGHT);
  const wrap = el.createDiv("esp-scroll");
  const table = wrap.createEl("table", { cls: "esp-table" });
  const head = table.createEl("thead").createEl("tr");
  const cols = [["Date"], ["Bean"]];
  if (showDrink) cols.push(["Drink"]);
  cols.push(["Grind", 1], ["In→Out", 1], ["Ratio", 1], ["Time", 1], ["Taste"], ["Rating", 1]);
  cols.forEach(([c, n]) => head.createEl("th", { text: c, cls: n ? "esp-n" : "" }));
  const tb = table.createEl("tbody");
  for (const s of shots) {
    const tr = tb.createEl("tr");
    tr.createEl("td", { text: s.date.slice(0, 10) });
    tr.createEl("td", { text: s.bean });
    if (showDrink) tr.createEl("td", { text: s.drink === STRAIGHT ? "–" : s.drink });
    tr.createEl("td", { text: s.grind || "–", cls: "esp-n" });
    tr.createEl("td", { text: `${s.dose}→${s.yield}`, cls: "esp-n" });
    tr.createEl("td", { text: `1:${ratioOf(s).toFixed(1)}`, cls: "esp-n" });
    tr.createEl("td", { text: `${s.time}s`, cls: "esp-n" });
    const taste = tr.createEl("td");
    taste.createSpan({ cls: `esp-dot esp-d${s.balance}` });
    taste.appendText(" " + balanceName(s.balance));
    tr.createEl("td", { text: `${s.rating}/${S.ratingScale}`, cls: "esp-n" });
    tr.onclick = () => plugin.openFile(s.file);
  }
}

function renderBeanCard(el, plugin, b) {
  const S = plugin.settings;
  const [lo, hi] = [15, RING_MAX];
  const pct = (t) => Math.min(100, Math.max(0, ((t - lo) / (hi - lo)) * 100));
  const card = el.createDiv("esp-bean");
  const t = card.createDiv("esp-bean-top");
  t.createEl("b", { text: b.name });
  t.createSpan({ text: `${b.list.length} shot${b.list.length > 1 ? "s" : ""} · avg ${b.avg.toFixed(1)}` });
  const days = daysBetween(b.roastDate);
  const sub = [b.roaster, days != null ? `${days} days off roast` : ""].filter(Boolean).join(" · ");
  if (sub) card.createDiv({ cls: "esp-muted esp-small", text: sub });

  const track = card.createDiv("esp-track");
  const w = track.createDiv("esp-track-win");
  w.style.left = `${pct(S.targetMin)}%`;
  w.style.width = `${pct(S.targetMax) - pct(S.targetMin)}%`;
  const chron = [...b.list].reverse();
  chron.forEach((s, i) => {
    const d = track.createSpan({ cls: `esp-dot esp-d${s.balance}` });
    d.style.left = `${pct(s.time)}%`;
    d.style.opacity = (0.35 + (0.65 * (i + 1)) / chron.length).toFixed(2);
    d.setAttr("aria-label", `${s.time}s, ${balanceName(s.balance)}, ${s.rating}/${S.ratingScale}`);
  });
  const axis = card.createDiv("esp-axis");
  axis.createSpan({ text: `${lo}s` });
  axis.createSpan({ text: `${hi}s` });

  const best = card.createDiv("esp-best");
  best.appendText("Best: ");
  best.createEl("em", { text: `${b.best.rating}/${S.ratingScale}` });
  best.appendText(` · ${b.best.grind || "–"} · ${b.best.dose}→${b.best.yield} g · ${b.best.time}s · ${b.best.temp}°C`);
  best.onclick = () => plugin.openFile(b.best.file);
}

/* ---------- code blocks ---------- */

function parseOpts(source) {
  const opts = {};
  for (const line of source.split("\n")) {
    const m = line.match(/^\s*(\w+)\s*:\s*(.+?)\s*$/);
    if (m) opts[m[1].toLowerCase()] = m[2];
  }
  return opts;
}

class ShotsTable extends MarkdownRenderChild {
  constructor(el, plugin, source) {
    super(el);
    this.plugin = plugin;
    this.opts = parseOpts(source);
  }
  onload() {
    this.render();
    this.registerEvent(this.plugin.app.workspace.on(CHANGED, () => this.render()));
  }
  render() {
    const o = this.opts;
    this.containerEl.empty();
    this.containerEl.addClass("esp-block");
    let shots = this.plugin.getShots();
    if (o.bean) shots = shots.filter((s) => same(s.bean, o.bean));
    if (o.roaster) shots = shots.filter((s) => same(s.roaster, o.roaster));
    if (o.drink) shots = shots.filter((s) => same(s.drink, o.drink));
    if (o.min_rating) shots = shots.filter((s) => s.rating >= num(o.min_rating));
    if (o.view === "beans") {
      groupByBean(shots).forEach((b) => renderBeanCard(this.containerEl, this.plugin, b));
      return;
    }
    if (o.view === "recipes" || o.view === "favorites" || o.view === "favourites") {
      let recipes = this.plugin.getRecipes();
      if (o.view !== "recipes") recipes = recipes.filter((r) => r.favorite);
      const grid = this.containerEl.createDiv("esp-recipe-grid");
      recipes.forEach((r) => renderRecipeCard(grid, this.plugin, r));
      if (!recipes.length) this.containerEl.createEl("p", { cls: "esp-muted", text: "No recipes here yet." });
      return;
    }
    renderTable(this.containerEl, this.plugin, shots.slice(0, Math.max(1, num(o.limit) || 50)));
  }
}

/** ```espresso-recipe``` — shows the recipe card for this note (or `name: X`). */
class RecipeBlock extends MarkdownRenderChild {
  constructor(el, plugin, source, sourcePath) {
    super(el);
    this.plugin = plugin;
    this.opts = parseOpts(source);
    this.sourcePath = sourcePath;
  }
  onload() {
    this.render();
    this.registerEvent(this.plugin.app.workspace.on(CHANGED, () => this.render()));
  }
  render() {
    this.containerEl.empty();
    this.containerEl.addClass("esp-block");
    const recipes = this.plugin.getRecipes();
    const r = this.opts.name ? recipes.find((x) => same(x.name, this.opts.name)) : recipes.find((x) => x.file.path === this.sourcePath);
    if (!r) {
      this.containerEl.createEl("p", { cls: "esp-muted", text: "Recipe not found. Add type: espresso-recipe to this note, or use name: <drink>." });
      return;
    }
    renderRecipeCard(this.containerEl, this.plugin, r, { full: true });
  }
}

/* ---------- main page ---------- */

class EspressoView extends ItemView {
  constructor(leaf, plugin) {
    super(leaf);
    this.plugin = plugin;
    this.tab = "shots";
    this.query = "";
    this.favOnly = false;
  }
  getViewType() {
    return VIEW_TYPE;
  }
  getDisplayText() {
    return "Espresso Log";
  }
  getIcon() {
    return "coffee";
  }
  getState() {
    return { tab: this.tab, favOnly: this.favOnly };
  }
  async setState(state, result) {
    if (state && state.tab) this.tab = state.tab === "recipes" ? "recipes" : "shots";
    if (state && typeof state.favOnly === "boolean") this.favOnly = state.favOnly;
    this.render();
    return super.setState(state, result);
  }
  async onOpen() {
    this.registerEvent(this.app.workspace.on(CHANGED, () => this.render()));
    this.app.workspace.onLayoutReady(() => this.render());
    this.render();
  }

  render() {
    const el = this.contentEl;
    el.empty();
    el.addClass("esp-view");
    const page = el.createDiv("esp-page");
    const shots = this.plugin.getShots();
    const recipes = this.plugin.getRecipes(shots);

    const head = page.createDiv("esp-page-head");
    head.createEl("h1", { text: "Espresso Log" });
    const tabs = head.createDiv("esp-tabs");
    tabs.setAttr("role", "tablist");
    for (const [id, label] of [["shots", "Shots"], ["recipes", "Recipes"]]) {
      const b = tabs.createEl("button", { text: label, attr: { role: "tab", "aria-selected": String(this.tab === id) } });
      b.toggleClass("is-active", this.tab === id);
      b.onclick = () => {
        this.tab = id;
        this.app.workspace.requestSaveLayout();
        this.render();
      };
    }
    const actions = head.createDiv("esp-page-actions");
    actions.createEl("button", { text: "Log shot", cls: "mod-cta" }).onclick = () => this.plugin.openLogModal();
    actions.createEl("button", { text: "New recipe" }).onclick = () => new RecipeModal(this.app, this.plugin).open();

    const favs = recipes.filter((r) => r.favorite);
    if (favs.length) {
      const strip = page.createDiv("esp-fav-strip");
      strip.createSpan({ cls: "esp-fav-label", text: "Favourites" });
      for (const r of favs) {
        const b = strip.createEl("button", { cls: "esp-fav-pill", attr: { "aria-label": `Make ${r.name}` } });
        setIcon(b.createSpan("esp-fav-icon"), "star");
        b.appendText(r.name);
        b.onclick = () => this.plugin.openLogModal({ drink: r.name });
      }
    }

    if (this.tab === "recipes") this.renderRecipes(page, recipes);
    else this.renderShots(page, shots, recipes);
  }

  renderShots(page, shots, recipes) {
    const S = this.plugin.settings;
    const week = shots.filter((s) => moment().diff(moment(s.date, "YYYY-MM-DD HH:mm"), "days") < 7);
    const avg = shots.length ? (shots.reduce((a, s) => a + s.rating, 0) / shots.length).toFixed(1) : "–";
    const top = recipes.filter((r) => r.made).sort((a, b) => b.made - a.made)[0];
    const stats = page.createDiv("esp-stats");
    for (const [v, l] of [[shots.length, "shots logged"], [week.length, "this week"], [avg, "avg rating"], [top ? top.name : "–", "most made drink"]]) {
      const s = stats.createDiv("esp-stat");
      s.createEl("b", { text: String(v) });
      s.createSpan({ text: l });
    }

    if (!shots.length) {
      const empty = page.createDiv("esp-empty");
      empty.createEl("p", { text: "No shots yet. Pull one and log it with the timer." });
      empty.createEl("button", { text: "Log your first shot", cls: "mod-cta" }).onclick = () => this.plugin.openLogModal();
      return;
    }

    const cols = page.createDiv("esp-cols");
    const left = cols.createDiv("esp-col");
    left.createEl("h4", { text: "Beans in rotation" });
    const legend = left.createDiv("esp-legend");
    [-1, 0, 1].forEach((b) => {
      const s = legend.createSpan();
      s.createSpan({ cls: `esp-dot esp-d${b}` });
      s.appendText(" " + balanceName(b));
    });
    legend.createSpan({ text: `Shaded: ${S.targetMin}–${S.targetMax}s target` });
    groupByBean(shots).forEach((b) => renderBeanCard(left, this.plugin, b));

    const right = cols.createDiv("esp-col");
    right.createEl("h4", { text: "Recent shots" });
    renderTable(right, this.plugin, shots.slice(0, 15));
  }

  renderRecipes(page, recipes) {
    const bar = page.createDiv("esp-toolbar");
    const search = bar.createEl("input", { type: "search", attr: { placeholder: "Search drinks, milk, syrups…", "aria-label": "Search recipes" } });
    search.value = this.query;
    const favBtn = bar.createEl("button", { text: "Favourites only", attr: { "aria-pressed": String(this.favOnly) } });
    favBtn.toggleClass("is-active", this.favOnly);
    favBtn.onclick = () => {
      this.favOnly = !this.favOnly;
      this.app.workspace.requestSaveLayout();
      this.render();
    };
    if (recipes.length < STARTER_RECIPES.length) {
      bar.createEl("button", { text: "Add starter recipes" }).onclick = () => this.plugin.addStarterRecipes();
    }

    const grid = page.createDiv("esp-recipe-grid");
    const draw = () => {
      grid.empty();
      const q = this.query.toLowerCase();
      const list = recipes.filter(
        (r) =>
          (!this.favOnly || r.favorite) &&
          (!q || [r.name, r.milk, r.texture, r.toppings, ...r.syrups].join(" ").toLowerCase().includes(q))
      );
      list.forEach((r) => renderRecipeCard(grid, this.plugin, r));
      if (!list.length) {
        const empty = grid.createDiv("esp-empty");
        if (!recipes.length) {
          empty.createEl("p", { text: "No drink recipes yet. Start with classics like a cortado, cappuccino and peppermint mocha, then make them your own." });
          empty.createEl("button", { text: "Add starter recipes", cls: "mod-cta" }).onclick = () => this.plugin.addStarterRecipes();
        } else {
          empty.createEl("p", { text: this.favOnly && !q ? "No favourites yet. Tap the star on a recipe." : "No recipes match." });
        }
      }
    };
    search.oninput = () => {
      this.query = search.value;
      draw();
    };
    draw();
  }
}

/* ---------- settings ---------- */

class EspressoSettingTab extends PluginSettingTab {
  constructor(app, plugin) {
    super(app, plugin);
    this.plugin = plugin;
  }
  display() {
    const { containerEl } = this;
    const p = this.plugin;
    containerEl.empty();
    const text = (name, desc, key, isNum) =>
      new Setting(containerEl)
        .setName(name)
        .setDesc(desc)
        .addText((t) =>
          t.setValue(String(p.settings[key] ?? "")).onChange(async (v) => {
            p.settings[key] = isNum ? num(v) : v.trim();
            await p.saveSettings();
          })
        );

    text("Shots folder", "Where new shot notes are created.", "shotsFolder");
    text("Recipes folder", "Where new drink recipes are created.", "recipesFolder");
    text("Default grinder", "Used when no previous shot exists.", "defaultGrinder");
    text("Default dose (g)", "Starting dose for a new bean.", "defaultDose", true);
    text("Default water temperature (°C)", "", "defaultTemp", true);
    text("Target time: fastest (s)", "Lower edge of the shaded window on the timer.", "targetMin", true);
    text("Target time: slowest (s)", "Upper edge of the shaded window on the timer.", "targetMax", true);

    new Setting(containerEl)
      .setName("Rating scale")
      .setDesc("Overall shot rating out of 5 or 10.")
      .addDropdown((d) =>
        d.addOption("5", "1–5").addOption("10", "1–10").setValue(String(p.settings.ratingScale)).onChange(async (v) => {
          p.settings.ratingScale = Number(v);
          await p.saveSettings();
        })
      );

    new Setting(containerEl)
      .setName("Open shot note after saving")
      .setDesc("Off keeps you on the Espresso Log page.")
      .addToggle((t) =>
        t.setValue(p.settings.openAfterSave).onChange(async (v) => {
          p.settings.openAfterSave = v;
          await p.saveSettings();
        })
      );

    new Setting(containerEl)
      .setName("Starter recipes")
      .setDesc("Cortado, cappuccino, flat white, latte, macchiato, Americano, peppermint mocha and iced latte. Skips any you already have.")
      .addButton((b) => b.setButtonText("Add starter recipes").onClick(() => p.addStarterRecipes()));
  }
}
