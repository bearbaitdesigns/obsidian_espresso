/*
 * Espresso Log — an Obsidian plugin for dialing in espresso.
 * Author: bearbaitdesigns
 * License: MIT
 *
 * Plain CommonJS so it runs without a build step. Each shot is saved as a
 * normal Markdown note with frontmatter (type: espresso-shot), so Dataview,
 * search and Bases can read the same data.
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
  moment,
} = require("obsidian");

const VIEW_TYPE = "espresso-log-view";
const SHOT_TYPE = "espresso-shot";
const BALANCE = { sour: -1, balanced: 0, bitter: 1 };
const BALANCE_NAME = { "-1": "Sour", "0": "Balanced", "1": "Bitter" };
const RING_MAX = 45; // seconds shown on the timer ring

const DEFAULT_SETTINGS = {
  shotsFolder: "Espresso/Shots",
  defaultGrinder: "",
  defaultDose: 18,
  defaultTemp: 93,
  targetMin: 25,
  targetMax: 32,
  openAfterSave: true,
  ratingScale: 10,
};

/* ---------- helpers ---------- */

const num = (v) => {
  const n = parseFloat(v);
  return Number.isFinite(n) ? n : 0;
};

const ratioOf = (s) => (s.dose ? s.yield / s.dose : 0);

const balanceName = (b) => BALANCE_NAME[String(b)] || "Balanced";

const daysBetween = (from, to) => {
  if (!from) return null;
  const a = moment(from, ["YYYY-MM-DD", moment.ISO_8601]);
  if (!a.isValid()) return null;
  return Math.max(0, moment(to || undefined).startOf("day").diff(a.startOf("day"), "days"));
};

const safeName = (s) =>
  String(s || "Shot").replace(/[\\/:*?"<>|#^[\]]/g, "-").replace(/\s+/g, " ").trim();

const yamlStr = (v) => JSON.stringify(String(v ?? ""));

function dialInHint(time, balance, min, max) {
  if (!time) {
    return { ok: false, title: "Pull the shot", text: "Start the timer with the pump and stop it when you stop the shot." };
  }
  if (time < min) {
    return {
      ok: false,
      title: "Running fast: grind finer",
      text: balance < 0 ? "Fast and sour means under-extracted. Go 1–2 steps finer." : "Go 1 step finer to slow it into the window.",
    };
  }
  if (time > max) {
    return {
      ok: false,
      title: "Running slow: grind coarser",
      text: balance > 0 ? "Slow and bitter means over-extracted. Go 1–2 steps coarser." : "Go 1 step coarser to speed it up.",
    };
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

/* ---------- plugin ---------- */

module.exports = class EspressoLogPlugin extends Plugin {
  async onload() {
    await this.loadSettings();

    this.registerView(VIEW_TYPE, (leaf) => new EspressoView(leaf, this));

    this.addRibbonIcon("coffee", "Log espresso shot", () => this.openLogModal());

    this.addCommand({ id: "log-shot", name: "Log espresso shot", callback: () => this.openLogModal() });
    this.addCommand({ id: "open-dashboard", name: "Open espresso dashboard", callback: () => this.activateView() });
    this.addCommand({
      id: "repeat-last-shot",
      name: "Log shot using last settings",
      callback: () => this.openLogModal({ repeatLast: true }),
    });

    this.registerMarkdownCodeBlockProcessor("espresso-shots", (source, el, ctx) => {
      ctx.addChild(new ShotsTable(el, this, source));
    });

    this.addSettingTab(new EspressoSettingTab(this.app, this));

    const refresh = debounce(() => this.app.workspace.trigger("espresso-log:changed"), 300, true);
    this.registerEvent(this.app.metadataCache.on("changed", refresh));
    this.registerEvent(this.app.vault.on("delete", refresh));
    this.registerEvent(this.app.vault.on("rename", refresh));
  }

  onunload() {}

  async loadSettings() {
    this.settings = Object.assign({}, DEFAULT_SETTINGS, await this.loadData());
  }

  async saveSettings() {
    await this.saveData(this.settings);
    this.app.workspace.trigger("espresso-log:changed");
  }

  /** All shots in the vault, newest first. */
  getShots() {
    const out = [];
    for (const file of this.app.vault.getMarkdownFiles()) {
      const fm = this.app.metadataCache.getFileCache(file)?.frontmatter;
      if (!fm || fm.type !== SHOT_TYPE) continue;
      const bal = typeof fm.balance === "number" ? fm.balance : BALANCE[String(fm.balance || "").toLowerCase()] ?? 0;
      out.push({
        file,
        date: String(fm.date || ""),
        bean: String(fm.bean || "Unknown bean"),
        roaster: String(fm.roaster || ""),
        roastDate: fm.roast_date ? String(fm.roast_date) : "",
        grinder: String(fm.grinder || ""),
        grind: fm.grind == null ? "" : String(fm.grind),
        dose: num(fm.dose),
        yield: num(fm.yield),
        time: num(fm.time),
        temp: num(fm.temp),
        balance: bal,
        sweetness: num(fm.sweetness),
        acidity: num(fm.acidity),
        body: num(fm.body),
        finish: num(fm.finish),
        rating: num(fm.rating),
      });
    }
    return out.sort((a, b) => b.date.localeCompare(a.date));
  }

  openLogModal(opts = {}) {
    new ShotModal(this.app, this, opts).open();
  }

  async activateView() {
    const { workspace } = this.app;
    let leaf = workspace.getLeavesOfType(VIEW_TYPE)[0];
    if (!leaf) {
      leaf = workspace.getRightLeaf(false);
      await leaf.setViewState({ type: VIEW_TYPE, active: true });
    }
    workspace.revealLeaf(leaf);
  }

  async openFile(file) {
    if (file instanceof TFile) await this.app.workspace.getLeaf(false).openFile(file);
  }

  async ensureFolder(path) {
    const parts = normalizePath(path).split("/").filter(Boolean);
    let cur = "";
    for (const p of parts) {
      cur = cur ? `${cur}/${p}` : p;
      if (!this.app.vault.getAbstractFileByPath(cur)) await this.app.vault.createFolder(cur);
    }
  }

  async saveShot(s) {
    const folder = normalizePath(this.settings.shotsFolder || "Espresso/Shots");
    await this.ensureFolder(folder);
    const stamp = moment(s.date, "YYYY-MM-DD HH:mm");
    let base = `${stamp.format("YYYY-MM-DD HHmm")} ${safeName(s.bean)}`;
    let path = normalizePath(`${folder}/${base}.md`);
    for (let i = 2; this.app.vault.getAbstractFileByPath(path); i++) path = normalizePath(`${folder}/${base} ${i}.md`);

    const balKey = s.balance < 0 ? "sour" : s.balance > 0 ? "bitter" : "balanced";
    const hint = dialInHint(s.time, s.balance, this.settings.targetMin, this.settings.targetMax);
    const lines = [
      "---",
      `type: ${SHOT_TYPE}`,
      `date: ${yamlStr(s.date)}`,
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
      "",
      "## Tasting notes",
      s.notes ? s.notes : "",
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
    const last = shots[0] || {};
    modalEl.addClass("esp-modal");
    this.setTitle ? this.setTitle("Log espresso shot") : contentEl.createEl("h2", { text: "Log espresso shot" });

    this.state = {
      balance: 0,
      rating: Math.round(S.ratingScale * 0.7),
    };

    const body = contentEl.createDiv("esp-body");

    /* left: timer column */
    const left = body.createDiv("esp-timer");
    const ring = left.createDiv("esp-ring");
    const NS = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(NS, "svg");
    svg.setAttribute("viewBox", "0 0 200 200");
    const C = 2 * Math.PI * 86;
    const mk = (cls, w) => {
      const c = document.createElementNS(NS, "circle");
      c.setAttribute("cx", "100");
      c.setAttribute("cy", "100");
      c.setAttribute("r", "86");
      c.setAttribute("fill", "none");
      c.setAttribute("stroke-width", String(w));
      c.setAttribute("class", cls);
      svg.appendChild(c);
      return c;
    };
    mk("esp-ring-track", 14);
    const win = mk("esp-ring-win", 14);
    win.setAttribute("stroke-dasharray", `${(C * (S.targetMax - S.targetMin)) / RING_MAX} ${C}`);
    win.setAttribute("stroke-dashoffset", `${(-C * S.targetMin) / RING_MAX}`);
    const prog = mk("esp-ring-prog", 8);
    prog.setAttribute("stroke-linecap", "round");
    ring.appendChild(svg);
    const val = ring.createDiv("esp-ring-val");
    this.tVal = val.createEl("b", { text: "0.0" });
    val.createSpan({ text: `seconds · target ${S.targetMin}–${S.targetMax}` });
    this.prog = prog;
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

    /* right: fields */
    const grid = body.createDiv("esp-grid");
    this.f = {};
    const field = (key, label, type = "text", opts = {}) => {
      const wrap = grid.createDiv("esp-field" + (opts.full ? " esp-full" : "") + (opts.unit ? " esp-unit" : ""));
      const id = `esp-${key}-${Date.now()}`;
      wrap.createEl("label", { text: label, attr: { for: id } });
      const input = wrap.createEl(type === "textarea" ? "textarea" : "input", { attr: { id } });
      if (type !== "textarea") input.type = type;
      if (opts.step) input.step = opts.step;
      if (opts.inputmode) input.setAttr("inputmode", opts.inputmode);
      if (opts.placeholder) input.placeholder = opts.placeholder;
      if (opts.unit) wrap.createEl("i", { text: opts.unit });
      this.f[key] = input;
      return input;
    };

    const bean = field("bean", "Bean", "text", { full: true });
    const listId = `esp-beans-${Date.now()}`;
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
      btn.onclick = () => {
        this.state.balance = b;
        this.sync();
      };
      btn.dataset.b = String(b);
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
    const cancel = foot.createEl("button", { text: "Cancel" });
    const saveBtn = foot.createEl("button", { text: "Save shot", cls: "mod-cta" });
    cancel.onclick = () => this.close();
    saveBtn.onclick = () => this.save();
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

/* ---------- shared renderers ---------- */

function renderTable(el, plugin, shots) {
  const S = plugin.settings;
  if (!shots.length) {
    el.createEl("p", { text: "No espresso shots yet.", cls: "esp-muted" });
    return;
  }
  const wrap = el.createDiv("esp-scroll");
  const table = wrap.createEl("table", { cls: "esp-table" });
  const head = table.createEl("thead").createEl("tr");
  const cols = [["Date"], ["Bean"], ["Grind", 1], ["In→Out", 1], ["Ratio", 1], ["Time", 1], ["Taste"], ["Rating", 1]];
  cols.forEach(([c, n]) => head.createEl("th", { text: c, cls: n ? "esp-n" : "" }));
  const tb = table.createEl("tbody");
  for (const s of shots) {
    const tr = tb.createEl("tr");
    tr.createEl("td", { text: s.date.slice(0, 10) });
    tr.createEl("td", { text: s.bean });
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

/* ---------- code block: ```espresso-shots``` ---------- */

class ShotsTable extends MarkdownRenderChild {
  constructor(el, plugin, source) {
    super(el);
    this.plugin = plugin;
    this.opts = {};
    for (const line of source.split("\n")) {
      const m = line.match(/^\s*(\w+)\s*:\s*(.+?)\s*$/);
      if (m) this.opts[m[1].toLowerCase()] = m[2];
    }
  }
  onload() {
    this.render();
    this.registerEvent(this.plugin.app.workspace.on("espresso-log:changed", () => this.render()));
  }
  render() {
    this.containerEl.empty();
    this.containerEl.addClass("esp-block");
    let shots = this.plugin.getShots();
    if (this.opts.bean) shots = shots.filter((s) => s.bean.toLowerCase() === this.opts.bean.toLowerCase());
    if (this.opts.roaster) shots = shots.filter((s) => s.roaster.toLowerCase() === this.opts.roaster.toLowerCase());
    if (this.opts.min_rating) shots = shots.filter((s) => s.rating >= num(this.opts.min_rating));
    if (this.opts.view === "beans") {
      groupByBean(shots).forEach((b) => renderBeanCard(this.containerEl, this.plugin, b));
      return;
    }
    const limit = Math.max(1, num(this.opts.limit) || 50);
    renderTable(this.containerEl, this.plugin, shots.slice(0, limit));
  }
}

/* ---------- sidebar dashboard ---------- */

class EspressoView extends ItemView {
  constructor(leaf, plugin) {
    super(leaf);
    this.plugin = plugin;
  }
  getViewType() {
    return VIEW_TYPE;
  }
  getDisplayText() {
    return "Espresso log";
  }
  getIcon() {
    return "coffee";
  }
  async onOpen() {
    this.registerEvent(this.app.workspace.on("espresso-log:changed", () => this.render()));
    this.app.workspace.onLayoutReady(() => this.render());
    this.render();
  }
  render() {
    const S = this.plugin.settings;
    const el = this.contentEl;
    el.empty();
    el.addClass("esp-dash");
    const shots = this.plugin.getShots();

    const head = el.createDiv("esp-dash-head");
    head.createEl("h3", { text: "Espresso log" });
    const log = head.createEl("button", { text: "Log shot", cls: "mod-cta" });
    log.onclick = () => this.plugin.openLogModal();

    const week = shots.filter((s) => moment().diff(moment(s.date, "YYYY-MM-DD HH:mm"), "days") < 7);
    const avg = shots.length ? (shots.reduce((a, s) => a + s.rating, 0) / shots.length).toFixed(1) : "–";
    const stats = el.createDiv("esp-stats");
    for (const [v, l] of [[shots.length, "shots"], [week.length, "this week"], [avg, "avg rating"]]) {
      const s = stats.createDiv("esp-stat");
      s.createEl("b", { text: String(v) });
      s.createSpan({ text: l });
    }

    if (!shots.length) {
      el.createEl("p", { cls: "esp-muted", text: "No shots yet. Log your first one with the button above or the coffee icon in the ribbon." });
      return;
    }

    el.createEl("h4", { text: "Beans in rotation" });
    const legend = el.createDiv("esp-legend");
    [-1, 0, 1].forEach((b) => {
      const s = legend.createSpan();
      s.createSpan({ cls: `esp-dot esp-d${b}` });
      s.appendText(" " + balanceName(b));
    });
    legend.createSpan({ text: `Shaded: ${S.targetMin}–${S.targetMax}s target` });
    groupByBean(shots).forEach((b) => renderBeanCard(el, this.plugin, b));

    el.createEl("h4", { text: "Recent shots" });
    const recent = el.createDiv("esp-recent");
    for (const s of shots.slice(0, 8)) {
      const row = recent.createEl("button");
      row.createSpan({ cls: `esp-dot esp-d${s.balance}` });
      const txt = row.createSpan({ cls: "esp-recent-txt" });
      txt.createSpan({ text: s.bean });
      txt.createEl("small", { text: `${s.date.slice(5, 10)} · ${s.time}s · 1:${ratioOf(s).toFixed(1)}` });
      row.createSpan({ cls: "esp-recent-r", text: `${s.rating}/${S.ratingScale}` });
      row.onclick = () => this.plugin.openFile(s.file);
    }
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
          t
            .setValue(String(p.settings[key] ?? ""))
            .onChange(async (v) => {
              p.settings[key] = isNum ? num(v) : v.trim();
              await p.saveSettings();
            })
        );

    text("Shots folder", "Where new shot notes are created.", "shotsFolder");
    text("Default grinder", "Used when no previous shot exists.", "defaultGrinder");
    text("Default dose (g)", "Starting dose for a new bean.", "defaultDose", true);
    text("Default water temperature (°C)", "", "defaultTemp", true);
    text("Target time: fastest (s)", "Lower edge of the shaded window on the timer.", "targetMin", true);
    text("Target time: slowest (s)", "Upper edge of the shaded window on the timer.", "targetMax", true);

    new Setting(containerEl)
      .setName("Rating scale")
      .setDesc("Overall rating out of 5 or 10.")
      .addDropdown((d) =>
        d
          .addOption("5", "1–5")
          .addOption("10", "1–10")
          .setValue(String(p.settings.ratingScale))
          .onChange(async (v) => {
            p.settings.ratingScale = Number(v);
            await p.saveSettings();
          })
      );

    new Setting(containerEl)
      .setName("Open note after saving")
      .addToggle((t) =>
        t.setValue(p.settings.openAfterSave).onChange(async (v) => {
          p.settings.openAfterSave = v;
          await p.saveSettings();
        })
      );
  }
}
