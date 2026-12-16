// Byte measurement for the OGD 1.0 enrichment round -- Waves.
//
//   node test/ogdbytes.js          (run `make bundle` first)
//   node test/ogdbytes.js --json   (machine-readable)
//
// Measures MEAN BYTES PER EVENT ON THE WIRE, baseline vs enriched, by capturing
// the ACTUAL POST bodies the real bundled logger sends. Nothing here is an
// estimate: every byte counted comes from a captured request body.
//
// Baseline  = the OGD1.0 branch HEAD shim, bundled fresh from
//             `git show OGD1.0:src/utils/ogdlog.entry.js` (event_id and
//             game_segment already present from the migration PR; game_state,
//             player_history and game_configuration unset).
// Enriched  = the working-tree shim, i.e. this round's plan as implemented.
//
// Building the baseline from git rather than toggling flags in the enriched shim
// is deliberate: it measures the two real artifacts against each other, so the
// number cannot drift as the implementation changes.
//
// WHY EVENTS ARE DRIVEN ONE PER TICK: the logger flushes on setTimeout(0), and
// in a browser each user action lands in its own task, so a POST usually carries
// ONE event. The per-POST session fields (player_history, game_configuration,
// player_id, platform...) are therefore paid per event in practice. Batching the
// whole session into one POST would badly understate their cost, so the harness
// reproduces the browser's timing instead.
"use strict";
const fs = require("fs");
const vm = require("vm");
const os = require("os");
const path = require("path");
const { execFileSync } = require("child_process");

const REPO = path.join(__dirname, "..");

// A real browser UA. The package copies navigator.userAgent into `platform`
// automatically, so a short fake UA would shrink the baseline and inflate the
// enrichment percentage.
const REAL_UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 " +
    "(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

const ENRICHED_BUNDLE = path.join(REPO, "src", "utils", "ogdlog.bundle.js");
if (!fs.existsSync(ENRICHED_BUNDLE)) {
    console.error("missing " + ENRICHED_BUNDLE + " -- run `make bundle` first");
    process.exit(1);
}

// Bundles the branch-head (pre-enrichment) shim to a temp file, so the baseline
// is the real previous artifact rather than a flag-toggled approximation.
function buildBaselineBundle() {
    const ref = process.env.OGD_BASELINE_REF || "OGD1.0";
    const rel = "src/utils/ogdlog.entry.js";
    const src = execFileSync("git", ["show", ref + ":" + rel], { cwd: REPO, maxBuffer: 1 << 24 });
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ogdbase-"));
    // The entry must stay inside the repo: esbuild resolves the bare
    // "opengamedata-log-js" import relative to the entry file.
    const entry = path.join(REPO, "src", "utils", ".ogdlog.baseline.entry.js");
    const out = path.join(tmp, "baseline.bundle.js");
    fs.writeFileSync(entry, src);
    try {
        execFileSync("npx", ["esbuild", entry,
            "--bundle", "--format=iife", "--global-name=OGDLogBundle", "--target=es2017",
            "--alias:firebase/app=./src/utils/firebase-stub.js",
            "--alias:firebase/analytics=./src/utils/firebase-stub.js",
            "--outfile=" + out,
        ], { cwd: REPO, stdio: ["ignore", "ignore", "pipe"] });
    } finally {
        fs.unlinkSync(entry);
    }
    return out;
}

function makeSandbox(bundleSrc) {
    const sent = [];
    class FakeXHR {
        constructor() { this.readyState = 0; this.status = 200; this.responseText = ""; }
        open(m, u) { this.method = m; this.url = u; }
        setRequestHeader() {}
        send(body) {
            sent.push(body);
            // A real XMLHttpRequest assigns onreadystatechange AFTER send()
            // returns, so the 200 must be acknowledged on a later tick. Calling
            // it synchronously here would leave the logger's _flushing latched
            // true and silently capture only the first POST of the session.
            setTimeout(() => {
                this.readyState = 4;
                if (this.onreadystatechange) this.onreadystatechange();
            }, 0);
        }
    }
    FakeXHR.DONE = 4;
    const box = {
        console: { log: () => {}, warn: () => {}, error: () => {} },
        setTimeout, clearTimeout,
        XMLHttpRequest: FakeXHR,
        TextEncoder,
        btoa: (s) => Buffer.from(s, "binary").toString("base64"),
        performance: { now: () => Date.now() },
        navigator: { userAgent: REAL_UA },
        Date, Math, JSON, encodeURIComponent, URLSearchParams,
        location: { search: "?player_id=a123", replace: () => {} },
        document: { cookie: "" },
    };
    box.window = box; box.globalThis = box;
    vm.createContext(box);
    vm.runInContext(bundleSrc, box);
    return { box, sent };
}

// ---------------------------------------------------------------------------
// REPRESENTATIVE SESSION, derived from the call sites in
// src/scenes/gameplayScene.js.
//
// Waves is a wave-matching game: the player drags amplitude / wavelength /
// offset sliders (and an offset arrow) on two waveforms until their
// superposition matches a goal curve, then presses ready. Slider drags dominate
// the event mix by a wide margin -- each one is a separate logged release, and
// a level takes many of them to converge.
//
// Per level: 1 BEGIN, 18 SLIDER_MOVE_RELEASE (log_slider_move, the three slider
// types x two waves, dragged repeatedly), 5 ARROW_MOVE_RELEASE (log_arrow_move),
// 1 RESET_BTN_PRESS (log_reset_btn), and the validator toggling as the player
// converges: 2 FAIL + 1 SUCCEED (log_level_fail / log_level_succeed fire from
// the tick loop when global_lvl_complete flips), then 1 COMPLETE when the player
// presses ready (log_level_complete).
// Five levels played, plus the session-level UI events: 4 QUESTION_ANSWER (the
// four question call sites), 2 MENU_BUTTON, 2 DISMISS_MENU_BUTTON, 1 SKIP_BUTTON.
//
//   5 * (1 + 18 + 5 + 1 + 2 + 1 + 1) = 145, + 4 + 2 + 2 + 1 = 154 events.
// ---------------------------------------------------------------------------
const LEVELS = 5;

// Builds the session as a list of {kind, make} steps. `make` returns the exact
// legacy log_data object the game's own logging functions assemble.
function buildSession() {
    const steps = [];
    const waveParams = (closeness) => ({
        amplitude_left: 3, wavelength_left: 2, offset_left: 0.5,
        amplitude_right: 1, wavelength_right: 4, offset_right: 1.25,
        closeness: closeness,
    });

    for (let lv = 1; lv <= LEVELS; lv++) {
        steps.push({ kind: "BEGIN", make: () => ({ level: lv, event: "BEGIN" }) });

        // log_slider_move(): the heaviest payload in the game, and the most
        // frequent event. Three slider types, two waves, dragged repeatedly.
        const sliders = ["AMPLITUDE", "WAVELENGTH", "OFFSET"];
        for (let i = 0; i < 18; i++) {
            const type = sliders[i % 3];
            const side = i % 2 === 0 ? "left" : "right";
            steps.push({ kind: "SLIDER_MOVE_RELEASE", closeness: 400 - i * 18, make: () => ({
                level: lv, event: "CUSTOM", event_custom: 1,
                event_data_complex: JSON.stringify({
                    event_custom: "SLIDER_MOVE_RELEASE",
                    slider: type, wave: side,
                    begin_val: 0.4125, end_val: 0.6375,
                    min_val: 0.4125, max_val: 0.6375, ave_val: 0.525,
                    begin_closeness: 418 - i * 18, end_closeness: 400 - i * 18,
                    drag_length_ticks: 14, direction_shifts: 2, stdev_val: 0.0712,
                    correct_val: 0.5825,
                }),
            })});
        }
        for (let i = 0; i < 5; i++) {
            steps.push({ kind: "ARROW_MOVE_RELEASE", closeness: 90 - i * 12, make: () => ({
                level: lv, event: "CUSTOM", event_custom: 2,
                event_data_complex: JSON.stringify({
                    event_custom: "ARROW_MOVE_RELEASE",
                    slider: "OFFSET", wave: i % 2 === 0 ? "left" : "right",
                    begin_val: 0.5, end_val: 0.625, closeness: 90 - i * 12,
                }),
            })});
        }
        steps.push({ kind: "RESET_BTN_PRESS", closeness: 300, make: () => ({
            level: lv, event: "CUSTOM", event_custom: 4,
            event_data_complex: JSON.stringify(Object.assign(
                { event_custom: "RESET_BTN_PRESS" }, waveParams(300))),
        })});
        // the validator flipping in and out of a match as the player converges
        for (const kind of ["FAIL", "SUCCEED", "FAIL", "SUCCEED"].slice(0, 3)) {
            steps.push({ kind, make: () => ({
                level: lv, event: kind,
                event_data_complex: JSON.stringify(Object.assign(
                    { event_custom: kind }, waveParams(kind === "SUCCEED" ? 12 : 140))),
            })});
        }
        steps.push({ kind: "COMPLETE", make: () => ({
            level: lv, event: "COMPLETE",
            event_data_complex: JSON.stringify(Object.assign(
                { event_custom: "COMPLETE" }, waveParams(9))),
        })});
    }

    for (let i = 0; i < 4; i++) {
        steps.push({ kind: "QUESTION_ANSWER", make: () => ({
            level: LEVELS, event: "CUSTOM", event_custom: 3,
            event_data_complex: JSON.stringify({
                event_custom: "QUESTION_ANSWER", question: i + 1, answered: 0, answer: 1,
            }),
        })});
    }
    for (let i = 0; i < 2; i++) {
        steps.push({ kind: "MENU_BUTTON", make: () => ({
            level: LEVELS, event: "CUSTOM", event_custom: 5,
            event_data_complex: JSON.stringify({ event_custom: "MENU_BUTTON" }),
        })});
        steps.push({ kind: "DISMISS_MENU_BUTTON", make: () => ({
            level: LEVELS, event: "CUSTOM", event_custom: 7,
            event_data_complex: JSON.stringify({ event_custom: "DISMISS_MENU_BUTTON" }),
        })});
    }
    steps.push({ kind: "SKIP_BUTTON", make: () => ({
        level: LEVELS, event: "CUSTOM", event_custom: 6,
        event_data_complex: JSON.stringify({ event_custom: "SKIP_BUTTON" }),
    })});
    return steps;
}

// Per-field probes, applied to the BASELINE bundle so each field's cost is
// measured in isolation against the unenriched artifact.
//
//  game_state:         how close the player was to the goal waveform, which
//                      only the slider/arrow/reset payloads carry today.
//  player_history:     cumulative progress not visible in a single session.
//  game_configuration: MEASURED AND REJECTED. Waves' levels are content, not a
//                      developer-set parameter set, so this would ship a
//                      literal `{}` on every POST for zero information.
const PROBES = {
    game_state: (lg, st) => lg.setGameState({ cls: st.closeness, done: st.done }),
    player_history: (lg, st) => lg.setUserId("a123", { lv: st.levelsDone, sc: st.succeeds }),
    game_configuration: (lg) => lg.setGameConfiguration({}),
};

// The fields the shipped plan actually sends (game_configuration excluded).
const SHIPPED = ["game_state", "player_history"];

// Drives the representative session through one bundle. `probes` is only used
// for per-field attribution against the baseline bundle; the enriched bundle is
// driven with no probes at all, since it enriches itself.
function runSession(bundleSrc, probes) {
    const { box, sent } = makeSandbox(bundleSrc);
    const mySlog = new box.slog("WAVES", 4);
    const steps = buildSession();
    const st = { closeness: null, done: 0, levelsDone: 0, succeeds: 0 };

    return steps.reduce((p, step) => p.then(() => {
        // keep the probe's simulated state moving, as the real game would
        if (typeof step.closeness === "number") st.closeness = step.closeness;
        if (step.kind === "SUCCEED") { st.done = 1; st.succeeds++; }
        if (step.kind === "FAIL") { st.done = 0; }
        if (step.kind === "BEGIN") { st.done = 0; st.closeness = null; }
        if (step.kind === "COMPLETE") { st.levelsDone++; }

        for (const f of probes) PROBES[f](mySlog.logger, st);
        mySlog.log(step.make());
        // two ticks: one for the logger's flush timer, one for the XHR ack
        return new Promise((r) => setTimeout(r, 0)).then(() => new Promise((r) => setTimeout(r, 0)));
    }), Promise.resolve()).then(() => {
        mySlog.flush();
        return new Promise((r) => setTimeout(r, 0));
    }).then(() => {
        const bytes = sent.reduce((n, b) => n + Buffer.byteLength(b, "utf8"), 0);
        const events = sent.reduce((n, b) => {
            const d = new URLSearchParams(b).get("data");
            return n + JSON.parse(Buffer.from(d, "base64").toString("utf8")).length;
        }, 0);
        return { bytes, events, posts: sent.length };
    });
}

async function main() {
    const baselineSrc = fs.readFileSync(buildBaselineBundle(), "utf8");
    const enrichedSrc = fs.readFileSync(ENRICHED_BUNDLE, "utf8");

    const baseline = await runSession(baselineSrc, []);
    const enriched = await runSession(enrichedSrc, []);

    // Sanity: the two bundles must describe the same session, or the comparison
    // is meaningless.
    if (baseline.events !== enriched.events) {
        console.error("baseline and enriched disagree on event count (" +
            baseline.events + " vs " + enriched.events + ") -- the shim is dropping events");
        process.exit(1);
    }

    // Per-field contribution: each field probed onto the baseline on its own.
    const perField = {};
    for (const f of Object.keys(PROBES)) {
        const r = await runSession(baselineSrc, [f]);
        perField[f] = r.bytes - baseline.bytes;
    }

    const delta = enriched.bytes - baseline.bytes;
    const pct = (delta / baseline.bytes) * 100;
    const out = {
        game: "WAVES",
        session: {
            events: baseline.events, posts: baseline.posts,
            description: LEVELS + " levels x (1 BEGIN + 18 SLIDER_MOVE_RELEASE + 5 ARROW_MOVE_RELEASE" +
                " + 1 RESET_BTN_PRESS + 2 FAIL + 1 SUCCEED + 1 COMPLETE) + 4 QUESTION_ANSWER" +
                " + 2 MENU_BUTTON + 2 DISMISS_MENU_BUTTON + 1 SKIP_BUTTON",
        },
        baseline_bytes: baseline.bytes,
        enriched_bytes: enriched.bytes,
        delta_bytes: delta,
        delta_pct: Number(pct.toFixed(2)),
        baseline_bytes_per_event: Number((baseline.bytes / baseline.events).toFixed(1)),
        enriched_bytes_per_event: Number((enriched.bytes / enriched.events).toFixed(1)),
        per_field_bytes: perField,
        gate: pct < 20 ? "PASS (<20%)" : "FAIL (>=20%)",
    };

    if (process.argv.includes("--json")) {
        console.log(JSON.stringify(out, null, 2));
    } else {
        console.log("WAVES -- OGD 1.0 enrichment, measured from captured POST bodies\n");
        console.log("  session:           " + out.session.events + " events in " + out.session.posts + " POSTs");
        console.log("                     " + out.session.description);
        console.log("  baseline:          " + out.baseline_bytes + " B  (" + out.baseline_bytes_per_event + " B/event)");
        console.log("  enriched:          " + out.enriched_bytes + " B  (" + out.enriched_bytes_per_event + " B/event)");
        console.log("  delta:             +" + out.delta_bytes + " B  (+" + out.delta_pct + "%)");
        console.log("\n  per-field contribution (added to baseline alone):");
        for (const [k, v] of Object.entries(perField)) {
            console.log("    " + k.padEnd(20) + "+" + v + " B  (+" +
                ((v / baseline.bytes) * 100).toFixed(2) + "%)" +
                (SHIPPED.includes(k) ? "   SHIPPED" : "   dropped"));
        }
        console.log("\n  20% gate: " + out.gate);
    }
    return pct < 20 ? 0 : 2;
}

main().then((c) => process.exit(c)).catch((e) => { console.error(e); process.exit(1); });
