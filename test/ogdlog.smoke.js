// Runtime smoke test for the OGD 1.0 logger port.
//
//   node test/ogdlog.smoke.js        (run `make bundle` first)
//
// Loads the real built bundle (src/utils/ogdlog.bundle.js) with a minimal
// browser stub, logs Waves's real events exactly as the game does, and asserts
// the request the logger would send. No network call is made: XMLHttpRequest.send
// is intercepted, so this does not depend on the logging server being reachable.
//
// The endpoint and schema version are NOT overridden by this port, so this test
// asserts the package's own shipped defaults, read from the package rather than
// hardcoded here. If upstream repoints the default, this test follows it.
const fs = require("fs");
const vm = require("vm");
const path = require("path");

const sent = [];

class FakeXHR {
    constructor() { this.readyState = 0; this.status = 0; this.responseText = ""; }
    open(method, url) { this.method = method; this.url = url; }
    setRequestHeader(k, v) { this.headers = Object.assign(this.headers || {}, { [k]: v }); }
    send(body) { sent.push({ method: this.method, url: this.url, headers: this.headers, body }); }
}
FakeXHR.DONE = 4;

const sandboxBase = {
    console, setTimeout, clearTimeout,
    XMLHttpRequest: FakeXHR,
    TextEncoder,
    btoa: (s) => Buffer.from(s, "binary").toString("base64"),
    performance: { now: () => 1234.5 },
    navigator: { userAgent: "node-smoke-test" },
    Date, Math, JSON, encodeURIComponent, URLSearchParams,
};

const bundle = path.join(__dirname, "..", "src", "utils", "ogdlog.bundle.js");
if (!fs.existsSync(bundle)) {
    console.error("missing " + bundle + " -- run `make bundle` first");
    process.exit(1);
}

const sandbox = Object.assign({}, sandboxBase, {
    // A valid study player_id, so the batch asserted below is the one a real
    // study participant produces: player_id and player_history both populated.
    location: { search: "?player_id=a123", replace: () => {} },
    document: { cookie: "" },
});
sandbox.window = sandbox;
sandbox.globalThis = sandbox;
vm.createContext(sandbox);
vm.runInContext(fs.readFileSync(bundle, "utf8"), sandbox);

const { OGDLogger, OGDEvents, WavesEvents, slog } = sandbox;

// The shipped defaults this port inherits, read out of the package's own
// LogConsts.js. Parsed as text rather than require()d: the package is ESM with
// extensionless internal imports, so Node cannot load that file directly.
const constsSrc = fs.readFileSync(
    path.join(__dirname, "..", "node_modules", "opengamedata-log-js", "src", "LogConsts.js"), "utf8");
const endpointMatch = constsSrc.match(/export const OGDLogEndpoint\s*=\s*"([^"]+)"/);
if (!endpointMatch) throw new Error("could not read the default endpoint from the package's LogConsts.js");
const DEFAULT_ENDPOINT = endpointMatch[1];
const DEFAULT_SCHEMA = (constsSrc.match(/V1_0\s*:\s*"([^"]+)"/) || [])[1];
if (!DEFAULT_SCHEMA) throw new Error("could not read the default schema version from the package");

let failures = 0;
function check(cond, label) {
    if (cond) { console.log("  ok   " + label); }
    else { console.log("  FAIL " + label); failures++; }
}

check(!!OGDLogger, "bundle exposes window.OGDLogger");
check(!!OGDEvents, "bundle exposes window.OGDEvents");
check(!!WavesEvents, "bundle exposes window.WavesEvents");
check(typeof slog === "function", "bundle exposes the drop-in window.slog constructor");

check(Object.values(WavesEvents).every(e => typeof e.id === "number"),
      "every mapped event carries a numeric event_id (no undefined OGDEvents path)");

// --- player_id study behaviour (game behaviour, not logging) ---
// A valid id must match /^([a-zA-Z][0-9]{3})$/; anything else redirects the
// browser to the study page. Re-run the constructor in a fresh sandbox for each
// case so module-level state in the package cannot leak between them.
function runWithSearch(search) {
    const redirects = [];
    const box = Object.assign({}, sandboxBase, {
        location: { search, replace: (u) => redirects.push(u) },
        document: { cookie: "" },
    });
    box.window = box; box.globalThis = box;
    vm.createContext(box);
    vm.runInContext(fs.readFileSync(bundle, "utf8"), box);
    const lg = new box.slog("WAVES", 4);
    return { redirects, userId: lg.player_id };
}

const good = runWithSearch("?player_id=a123");
check(good.redirects.length === 0, "valid player_id (a123) does not redirect");
check(good.userId === "a123", "valid player_id is kept and passed to the logger");

const bad = runWithSearch("?player_id=nope");
check(bad.redirects.length === 1 &&
      bad.redirects[0] === "https://fielddaylab.wisc.edu/studies/waves",
      "invalid player_id redirects to the study page (preserved game behaviour)");
check(bad.userId === null, "invalid player_id is cleared");

const none = runWithSearch("");
check(none.redirects.length === 0, "absent player_id does not redirect");

// exactly how src/game.js constructs it: new slog("WAVES", 4)
const mySlog = new slog("WAVES", 4);
check(mySlog.logger.getSchemaVersion() === DEFAULT_SCHEMA,
      "schema version is the package default (" + DEFAULT_SCHEMA + "), not overridden");

// The real call sites, with their real payload shapes.
mySlog.log({ level: 2, event: "BEGIN", event_data_complex: JSON.stringify({ 0: true }) });
mySlog.log({ level: 2, event: "CUSTOM", event_custom: 1,
    event_data_complex: JSON.stringify({ event_custom: "SLIDER_MOVE_RELEASE", amplitude_left: 3, wavelength_left: 7,
        begin_closeness: 418, end_closeness: 382 }) });
mySlog.log({ level: 2, event: "CUSTOM", event_custom: 2,
    event_data_complex: JSON.stringify({ event_custom: "ARROW_MOVE_RELEASE", offset_left: 1.5 }) });
mySlog.log({ level: 2, event: "CUSTOM", event_custom: 3,
    event_data_complex: JSON.stringify({ event_custom: "QUESTION_ANSWER", question: 1, answer: "c" }) });
mySlog.log({ level: 2, event: "CUSTOM", event_custom: 5,
    event_data_complex: JSON.stringify({ event_custom: "MENU_BUTTON" }) });
mySlog.log({ level: 2, event: "CUSTOM", event_custom: 6,
    event_data_complex: JSON.stringify({ event_custom: "SKIP_BUTTON" }) });
mySlog.log({ level: 2, event: "CUSTOM", event_custom: 7,
    event_data_complex: JSON.stringify({ event_custom: "DISMISS_MENU_BUTTON" }) });
mySlog.log({ level: 2, event: "CUSTOM",
    event_data_complex: JSON.stringify({ event_custom: "RESET_BTN_PRESS", amplitude_left: 1 }) });
mySlog.log({ level: 2, event: "SUCCEED", event_data_complex: JSON.stringify({ event_custom: "SUCCEED" }) });
mySlog.log({ level: 2, event: "FAIL", event_data_complex: JSON.stringify({ event_custom: "FAIL" }) });
mySlog.log({ level: 2, event: "COMPLETE", event_data_complex: JSON.stringify({ event_custom: "COMPLETE", amplitude_left: 2 }) });
mySlog.flush();

check(sent.length === 1, "logger produced exactly one batched request");
const req = sent[0];
const params = new URLSearchParams(req.body);
const events = JSON.parse(Buffer.from(params.get("data"), "base64").toString("utf8"));
const url = new URL(req.url);

check(req.method === "POST", "POSTs");
check(url.searchParams.get("game_id") === "WAVES", "game_id=WAVES");
check(params.get("log_version") === "1", "log_version sent as a session form field");
check(params.get("session_id") && params.get("session_id").length === 17, "17-digit session_id");
check(JSON.stringify(events.map(e => e.event_name)) ===
      JSON.stringify(["BEGIN","SLIDER_MOVE_RELEASE","ARROW_MOVE_RELEASE","QUESTION_ANSWER","MENU_BUTTON","SKIP_BUTTON","DISMISS_MENU_BUTTON","RESET_BTN_PRESS","SUCCEED","FAIL","COMPLETE"]),
      "event names preserved from the simplelog era (CUSTOM resolved to its real name)");
check(events.every(e => "event_data" in e), "every event carries event_data (log.php rejects v1.0 events without it)");
check(events.every(e => "game_segment" in e), "game_segment is present on every event");
check(events.every(e => "session_sequence_index" in e), "session_sequence_index present");

// --- each event's ACTUAL code, paired by position AND name -----------------
// `typeof event_id === "number"` only catches an undefined OGDEvents path. Both
// this test and src/utils/ogdlog.entry.js read the SAME WavesEvents map, so a
// wrong-but-valid mapping would satisfy a type check in both places and ship
// silently. Naming the expected enum path per event breaks that agreement: the
// test now states what each event MUST be rather than echoing whatever the map
// says. This matters most for Waves, where the legacy numeric event_custom code
// (1, 2, 3, 5, 6, 7) is the only identifier the game sends -- resolveEvent()
// has to land on the right row, and only an explicit expectation proves it did.
// The name is asserted alongside the code so a reordering fails loudly instead
// of quietly checking the wrong row.
const EXPECTED_EVENTS = [
    ["BEGIN",               OGDEvents.Segmentation.ExclusiveTopologicalSegments.StartSegmentLevel],
    ["SLIDER_MOVE_RELEASE", OGDEvents.PlayerAction.Simulation.AdjustParameter],
    ["ARROW_MOVE_RELEASE",  OGDEvents.PlayerAction.Simulation.AdjustParameter],
    ["QUESTION_ANSWER",     OGDEvents.NarrativeCommunication.Dialog.SubmitResponse],
    ["MENU_BUTTON",         OGDEvents.Meta.MenuApplicationNavigation.OpenMainMenu],
    ["SKIP_BUTTON",         OGDEvents.NarrativeCommunication.Tutorialization.SkipTutorial],
    ["DISMISS_MENU_BUTTON", OGDEvents.Meta.MenuApplicationNavigation.CloseMainMenu],
    ["RESET_BTN_PRESS",     OGDEvents.PlayerAction.UniversalPlayerActions.CancelSubmission],
    ["SUCCEED",             OGDEvents.PlayerAction.UniversalPlayerActions.SubmitResponse],
    ["FAIL",                OGDEvents.PlayerAction.UniversalPlayerActions.SubmitResponse],
    ["COMPLETE",            OGDEvents.Segmentation.ExclusiveTopologicalSegments.EndSegmentLevel],
];
check(events.length === EXPECTED_EVENTS.length,
      "the batch holds exactly the " + EXPECTED_EVENTS.length + " events asserted below");
EXPECTED_EVENTS.forEach(([name, id], i) => {
    const e = events[i] || {};
    check(e.event_name === name && e.event_id === id,
          "events[" + i + "] is " + name + " carrying event_id " + id +
          " (got " + e.event_name + "/" + e.event_id + ")");
});

// Two deliberate code sharings in this game, asserted so nobody "fixes" them
// into distinct codes: the slider and arrow are both parameter adjustments, and
// SUCCEED/FAIL are both a submitted response. event_name separates each pair.
check(events[1].event_id === events[2].event_id && events[1].event_name !== events[2].event_name,
      "SLIDER_MOVE_RELEASE and ARROW_MOVE_RELEASE share AdjustParameter but keep distinct names");

// --- literal pins: catch a silent upstream RENUMBERING ---------------------
// Every assertion above is expressed in enum paths, so it follows the package
// wherever it goes -- if opengamedata-log-js renumbered AdjustParameter, the
// game and this test would move together and nothing would fail, while every
// already-collected row in the database kept the old code. These literals are
// the only check that can see that happen. There is no documented code table in
// this repo's README.md to assert against, so the literal lives here with the
// enum it must equal named beside it.
// Verified against opengamedata-log-js 3.0.0-rc1 (package.json dependency).
check(OGDEvents.Segmentation.ExclusiveTopologicalSegments.StartSegmentLevel === 3100,
      "package code pin: Segmentation.ExclusiveTopologicalSegments.StartSegmentLevel === 3100");
check(OGDEvents.Segmentation.ExclusiveTopologicalSegments.EndSegmentLevel === 3101,
      "package code pin: Segmentation.ExclusiveTopologicalSegments.EndSegmentLevel === 3101");
check(OGDEvents.PlayerAction.Simulation.AdjustParameter === 4603,
      "package code pin: PlayerAction.Simulation.AdjustParameter === 4603");
check(OGDEvents.PlayerAction.UniversalPlayerActions.SubmitResponse === 4000,
      "package code pin: PlayerAction.UniversalPlayerActions.SubmitResponse === 4000");
check(OGDEvents.PlayerAction.UniversalPlayerActions.CancelSubmission === 4001,
      "package code pin: PlayerAction.UniversalPlayerActions.CancelSubmission === 4001");
check(OGDEvents.NarrativeCommunication.Dialog.SubmitResponse === 2118,
      "package code pin: NarrativeCommunication.Dialog.SubmitResponse === 2118");
check(OGDEvents.NarrativeCommunication.Tutorialization.SkipTutorial === 2214,
      "package code pin: NarrativeCommunication.Tutorialization.SkipTutorial === 2214");
check(OGDEvents.Meta.MenuApplicationNavigation.OpenMainMenu === 1200,
      "package code pin: Meta.MenuApplicationNavigation.OpenMainMenu === 1200");
check(OGDEvents.Meta.MenuApplicationNavigation.CloseMainMenu === 1201,
      "package code pin: Meta.MenuApplicationNavigation.CloseMainMenu === 1201");

// The package serialises event_data to a JSON string on the wire, so parse it
// back before inspecting the payload.
const dataOf = (e) => typeof e.event_data === "string" ? JSON.parse(e.event_data) : (e.event_data || {});
const segOf = (e) => typeof e.game_segment === "string" ? JSON.parse(e.game_segment) : (e.game_segment || {});
check(events.every(e => !("level" in dataOf(e))), "level moved out of event_data into game_segment");
check(JSON.parse(dataOf(events[1]).event_data_complex).amplitude_left === 3,
      "original event_data_complex payload preserved verbatim");
check(events.length === 11, "all eleven events in the batch");
// OGD 1.0 remap: SUCCEED and FAIL no longer collapse onto SubmitResponse.
// They are fired by the tick loop when the validator toggles -- system feedback
// on whether the waveform matches, not a player submission -- so they now carry
// the distinct positive/negative feedback codes the 1.0 standard provides.
check(events[8].event_id !== events[9].event_id,
      "SUCCEED and FAIL now carry DISTINCT event_ids (1.0 feedback verbs)");
check(events[8].event_id === OGDEvents.NarrativeCommunication.PositiveFeedback.StartPositiveFeedback,
      "SUCCEED maps to StartPositiveFeedback");
check(events[9].event_id === OGDEvents.NarrativeCommunication.NegativeFeedback.StartNegativeFeedback,
      "FAIL maps to StartNegativeFeedback");
check(events[8].event_name === "SUCCEED" && events[9].event_name === "FAIL",
      "SUCCEED/FAIL event NAMES are unchanged, so downstream queries still match");
// COMPLETE is the player's actual submission (the ready button), and stays on
// the segment-end code rather than moving to a feedback verb.
check(events[10].event_id === OGDEvents.Segmentation.ExclusiveTopologicalSegments.EndSegmentLevel,
      "COMPLETE (the ready button) stays on EndSegmentLevel");

// --- OGD 1.0 enrichment -----------------------------------------------------
const stateOf = (e) => typeof e.game_state === "string" ? JSON.parse(e.game_state) : (e.game_state || {});

check(events.every(e => "game_state" in e), "every event carries game_state");
check(events.every(e => {
    const s = stateOf(e);
    return ("cls" in s) && typeof s.done === "number";
}), "game_state is exactly the two scalars {cls, done}");
check(events.every(e => Object.keys(stateOf(e)).length === 2),
      "game_state carries no extra fields (bloat guard)");

// game_state describes the instant BEFORE the event: the first event of a level
// has no closeness reading yet.
check(stateOf(events[0]).cls === null && stateOf(events[0]).done === 0,
      "game_state on BEGIN is the pre-event state (no reading yet)");
// SLIDER_MOVE_RELEASE carries end_closeness, so the NEXT event's pre-event
// state must show it.
const sliderCloseness = JSON.parse(dataOf(events[1]).event_data_complex).end_closeness;
check(typeof sliderCloseness === "number" && stateOf(events[2]).cls === sliderCloseness,
      "game_state.cls on the next event is the closeness the slider drag ended at");
// SUCCEED sets done=1, so the event after it sees a matched waveform.
check(stateOf(events[9]).done === 1,
      "game_state.done is 1 after SUCCEED (pre-event state of the following event)");

// player_history rides as a once-per-POST session form field, not per event.
check(params.get("player_history") !== null,
      "player_history is sent as a session form field");
const hist = JSON.parse(params.get("player_history"));
check(typeof hist.lv === "number" && typeof hist.sc === "number" &&
      Object.keys(hist).length === 2,
      "player_history is exactly the two counters {lv, sc}");

// player_id: the game's existing URL param feeds the v1.0 schema element
// directly rather than being duplicated.
check(params.get("player_id") === "a123",
      "the game's player_id URL param feeds the v1.0 player_id element");
check(events.every(e => !("player_id" in stateOf(e))),
      "player_id is NOT duplicated into game_state");
check(events.every(e => !("player_id" in dataOf(e))),
      "player_id is NOT duplicated into event_data");

// game_configuration was measured and deliberately dropped: Waves' levels are
// content, not a developer-set parameter set.
check(params.get("game_configuration") === null,
      "game_configuration is not sent (measured at +2.67% for an empty object)");

// The README documents an event_id per event. Assert the documented codes match
// the bundle, so the table cannot silently drift from the standard.
const README_IDS = {
    BEGIN: 3100, COMPLETE: 3101, SUCCEED: 2310, FAIL: 2410,
    SLIDER_MOVE_RELEASE: 4603, ARROW_MOVE_RELEASE: 4603, QUESTION_ANSWER: 2118,
    MENU_BUTTON: 1200, SKIP_BUTTON: 2214, DISMISS_MENU_BUTTON: 1201,
    RESET_BTN_PRESS: 4001,
};
check(Object.entries(README_IDS).every(([n, id]) => WavesEvents[n] && WavesEvents[n].id === id),
      "every event_id matches the code documented in README.md");
check(events.every(e => README_IDS[e.event_name] === e.event_id),
      "the event_ids on the wire match the README table");
// ----------------------------------------------------------------------------

// --- payload VALUES, not just presence -------------------------------------
// Every log() call above passed level: 2, and the adapter must move it into the
// game segment rather than drop it. Asserting the VALUE (not just the key)
// proves the level the game set is the level that reaches the wire.
check(events.every(e => segOf(e).level === 2),
      "game_segment carries level 2 -- the level every log() call above set");

// The game's own payload must round-trip untouched through resolveEvent() and
// the event_data passthrough. These assert the exact values this test supplied.
check(JSON.parse(dataOf(events[0]).event_data_complex)["0"] === true,
      "BEGIN event_data round-trips its {0: true} payload");
const slider = JSON.parse(dataOf(events[1]).event_data_complex);
check(slider.amplitude_left === 3 && slider.wavelength_left === 7,
      "SLIDER_MOVE_RELEASE event_data round-trips amplitude_left=3, wavelength_left=7");
check(JSON.parse(dataOf(events[2]).event_data_complex).offset_left === 1.5,
      "ARROW_MOVE_RELEASE event_data round-trips offset_left=1.5");
const wq = JSON.parse(dataOf(events[3]).event_data_complex);
check(wq.question === 1 && wq.answer === "c",
      "QUESTION_ANSWER event_data round-trips question=1, answer=\"c\"");
check(JSON.parse(dataOf(events[7]).event_data_complex).amplitude_left === 1,
      "RESET_BTN_PRESS event_data round-trips amplitude_left=1");
check(JSON.parse(dataOf(events[10]).event_data_complex).amplitude_left === 2,
      "COMPLETE event_data round-trips amplitude_left=2");

// Endpoint must be whatever the module ships with -- this port sets no override.
check(url.origin + url.pathname === DEFAULT_ENDPOINT,
      "endpoint is the package default (" + DEFAULT_ENDPOINT + "), not overridden by the game");

console.log(failures === 0 ? "\nPASS" : "\n" + failures + " FAILURE(S)");
process.exit(failures === 0 ? 0 : 1);
