# WAVES

## Logging Events

Waves logs through the [opengamedata-log-js](https://github.com/opengamedata/ogd-log-js)
package (`3.0.0-rc1`), emitting the **OpenGameData 1.0 event schema**. The
endpoint and schema version are inherited from the package and are not set by
the game.

Each event is one row with the 1.0 schema elements below. The game's original
`event_custom` / `event_data_complex` payloads are preserved verbatim inside
`event_data`, so every query written against the simplelog era still resolves.

### OGD 1.0 data schema

Elements the game populates, beyond the required
`game_id` / `session_id` / `timestamp` / `source_version` / `schema_version` / `log_version`:

| Element | Scope | Value |
| --- | --- | --- |
| `event_id` | per event | Standard catalog code; see [Event Categories](#event-categories) |
| `event_name` | per event | The game's own event name, unchanged from the simplelog era |
| `event_data` | per event | The original `event_data_complex` payload, verbatim |
| `game_segment` | per event | `{ "level": <int> }` — the level the event occurred in |
| `game_state` | per event | `{ "cls": <float\|null>, "done": 0\|1 }` — see below |
| `game_time` | per event | Seconds since session start (set by the package) |
| `session_sequence_index` | per event | Event ordinal within the session (set by the package) |
| `player_id` | per session | The `player_id` URL parameter, when present (see [Study recruitment](#study-recruitment)) |
| `player_history` | per session | `{ "lv": <int>, "sc": <int> }` — see below |
| `platform` | per session | `{ "user_agent": "..." }` (set by the package) |

Not sent: `game_configuration` (Waves' levels are authored content, not a
developer-set parameter set, so it would ship an empty object on every request),
`condition`, `instance_id`, `authoritative_timestamp`, `private_metadata`.

#### `game_state` — how close the player was, just before the event

`game_state` describes the instant **before** the event, per the standard. Two
scalars, deliberately: every field here is paid on every event.

| Key | Type | Meaning |
| --- | --- | --- |
| `cls` | float \| null | The validator delta — how far the player's superposed waveform is from the goal. **Lower is closer.** `null` before the first reading of a level. |
| `done` | 0 \| 1 | 1 while the waveform currently matches the goal within the level's tolerance. |

Both are derived inside the logging shim from payloads the game already sends
(`closeness`, `end_closeness`, and the SUCCEED/FAIL toggles), so no gameplay code
changed. This is the point of the field: closeness is Waves' core guiding
variable, but only the slider, arrow and reset payloads carry it. A question
answer, a menu press or a skip previously said nothing about how close the
player was when they did it.

#### `player_history` — cumulative progress

| Key | Type | Meaning |
| --- | --- | --- |
| `lv` | int | Levels completed this session. |
| `sc` | int | SUCCEED events seen — how many times the player reached a goal match, including matches they then lost again. |

#### Measured cost

Enrichment was gated on a measurement, not an estimate: `make bytes` replays a
representative session through both the branch-head and the enriched bundle and
sums the real captured POST bodies.

| | bytes | per event |
| --- | --- | --- |
| baseline (`event_id` + `game_segment` only) | 149,526 | 970.9 |
| enriched | 165,152 | 1,072.4 |
| **delta** | **+15,626** | **+10.45%** |

Per field: `game_state` +5.47%, `player_history` +5.03%. `game_configuration`
was measured at +2.67% for an empty object and dropped. Representative session:
5 levels × (1 BEGIN + 18 SLIDER_MOVE_RELEASE + 5 ARROW_MOVE_RELEASE + 1
RESET_BTN_PRESS + 2 FAIL + 1 SUCCEED + 1 COMPLETE) + 4 QUESTION_ANSWER + 2
MENU_BUTTON + 2 DISMISS_MENU_BUTTON + 1 SKIP_BUTTON = 154 events. Slider
releases dominate the mix, as they do in real play.

#### Study recruitment

A `player_id` URL parameter is validated against `/^([a-zA-Z][0-9]{3})$/`; an
invalid value **redirects the browser** to
`https://fielddaylab.wisc.edu/studies/waves`. This is game behaviour and is
preserved. A valid value feeds the 1.0 `player_id` element directly — it is not
duplicated into `game_state` or `event_data`.

#### Change Log
Versions:
1. Original Version
2. Logging Menu Button clicks, skip clicks, and menu dismiss (close menu). (7/25/2019)
3. Bug fixes. Three main changes: (1) Default global_lvl_complete to false so that new games don't cause a level fail.
(2) Does not log level 0 success/fail, because that is just the default cur_level value (and its a playground)
(3) Does not log playground success/fail (lvls 0,10,18) (9/17/2019)
4. Simple log now sends player_id (if present) from the URL to log.php (9/24/2019)
5. Ported to opengamedata-log-js 3.0.0-rc1, OGD 1.0 schema; `level` moved from the payload into `game_segment`, `event_id` added
6. OGD 1.0 enrichment: `game_state` and `player_history` added; SUCCEED/FAIL remapped to the 1.0 feedback verbs

## Game Information:
- There are 3 types of levels: Playground, Challenge, Random. 
- The games starts with wave playground (level 0).
- Playground does not have a correct answer (its for exploration only)
- Challenges and playgrounds need to be played to unlock subsequent levels.
- After completing each challenge, a random level will be unlocked, that can be played an unlimited amount of times, constantly giving a random scenario within the scope of the previous challenge.
- There are 4 questions: 2 after challenge 1 and 2 after challenge 2.
- There are 34 Levels

| Menu Options | Included Level Range | Succeeding Questions |
| --- | --- | --- | 
| Playground - Wave | Lv 0| |
| Challenges - 1| Lv 1 - 8 |Q0, Q1 |
| Random - 1 |Lv 9 | |
| Playground - Pulse| Lv 10 | |
| Challenges - 2|Lv 11-16 |Q2, Q3 |
| Random - 2| Lv 17| |
| Playground - Composition | Lv 18 | |
| Challenges - 3 | Lv 19-28 | |
| Random -3 | Lv 29| |
| Challenges - 4 | Lv 30-31 | |
| Random - 4 | Lv 32 | |
| Challenges - 5 | Lv 33 | |
| Random - 5 | Lv 34 | |


### Event Categories

| Event name | `event_id` | Standard catalog type |
| --- | --- | --- |
| [BEGIN](#BEGIN) | 3100 | Segmentation → ExclusiveTopologicalSegments → StartSegmentLevel |
| [COMPLETE](#COMPLETE) | 3101 | Segmentation → ExclusiveTopologicalSegments → EndSegmentLevel |
| [SUCCEED](#SUCCEED) | 2310 | NarrativeCommunication → PositiveFeedback → StartPositiveFeedback |
| [FAIL](#FAIL) | 2410 | NarrativeCommunication → NegativeFeedback → StartNegativeFeedback |
| [RESET_BTN_PRESS](#RESET_BTN_PRESS) | 4001 | PlayerAction → UniversalPlayerActions → CancelSubmission |
| [SLIDER_MOVE_RELEASE](#SLIDER_MOVE_RELEASE) | 4603 | PlayerAction → Simulation → AdjustParameter |
| [ARROW_MOVE_RELEASE](#ARROW_MOVE_RELEASE) | 4603 | PlayerAction → Simulation → AdjustParameter |
| [QUESTION_ANSWER](#QUESTION_ANSWER) | 2118 | NarrativeCommunication → Dialog → SubmitResponse |
| [MENU_BUTTON](#MENU_BUTTON) | 1200 | Meta → MenuApplicationNavigation → OpenMainMenu |
| [SKIP_BUTTON](#SKIP_BUTTON) | 2214 | NarrativeCommunication → Tutorialization → SkipTutorial |
| [DISMISS_MENU_BUTTON](#DISMISS_MENU_BUTTON) | 1201 | Meta → MenuApplicationNavigation → CloseMainMenu |

**SUCCEED / FAIL were remapped in the 1.0 round.** Both previously shared
`SubmitResponse` (4000), because the old standard had no distinct
success/failure verb. They are not submissions: `log_level_succeed()` and
`log_level_fail()` fire from the tick loop when `global_lvl_complete` toggles —
the system reporting that the waveform now does, or no longer does, match the
goal. The player's actual submission is the ready button, which logs COMPLETE.
Event *names* are unchanged, so existing queries keep matching.

**SLIDER_MOVE_RELEASE and ARROW_MOVE_RELEASE deliberately share 4603.** Both are
the player adjusting a wave parameter and releasing; the slider versus arrow
distinction is an input affordance, not a different action, and it is already
recoverable from `event_name` and the payload's `slider` field.

Per-event payloads (the contents of `event_data`) are unchanged and documented
below.


<a name="COMPLETE"/>

#### COMPLETE
This event means the user has successfully completed a level (i.e. clicking the "next" button that pops up when the wave has turned green)

| event Name | Description | Note |
| --- | --- | --- |
|event_custom |string | |
|amplitude_left |float | |
|wavelength_left |float | |
|offset_left |float | |
|amplitude_right |float | |
|wavelength_right |float | |
|offset_right |float | |
|closeness |float | |




<a name="SUCCEED"/>

#### SUCCEED
| event Name | Description | Note |
| --- | --- | --- |
|event_custom |string | |
|amplitude_left |float | |
|wavelength_left |float | |
|offset_left |float | |
|amplitude_right |float | |
|wavelength_right |float | |
|offset_right |float | |
|closeness |float | |




<a name="FAIL"/>

#### FAIL
| event Name | Description | Note |
| --- | --- | --- |
|event_custom |string | |
|amplitude_left |float | |
|wavelength_left |float | |
|offset_left |float | |
|amplitude_right |float | |
|wavelength_right |float | |
|offset_right |float | |
|closeness |float | |




<a name="RESET_BTN_PRESS"/>

#### RESET_BTN_PRESS
| event Name | Description | Note |
| --- | --- | --- |
|event_custom |string | |
|amplitude_left |float | |
|wavelength_left |float | |
|offset_left |float | |
|amplitude_right |float | |
|wavelength_right |float | |
|offset_right |float | |
|closeness |float | |




<a name="SLIDER_MOVE_RELEASE"/>

#### SLIDER_MOVE_RELEASE
| event Name | Description | Note |
| --- | --- | --- |
|event_custom |string | |
|slider |{'enum': ['AMPLITUDE', 'OFFSET', 'WAVELENGTH']} | |
|wave |string | |
|begin_val |float | |
|end_val |float | |
|min_val |float | |
|max_val |float | |
|ave_val |float | |
|begin_closeness |float | |
|end_closeness |float | |
|drag_length_ticks |int | |
|direction_shifts |int | |
|stdev_val |float | |
|correct_val |float | |




<a name="ARROW_MOVE_RELEASE"/>

#### ARROW_MOVE_RELEASE
| event Name | Description | Note |
| --- | --- | --- |
|event_custom |string | |
|slider |string | |
|wave |string | |
|begin_val |float | |
|end_val |float | |
|closeness |float | |
|correct_val |float | |




<a name="QUESTION_ANSWER"/>

#### QUESTION_ANSWER
| event Name | Description | Note |
| --- | --- | --- |
|event_custom |string | |
|answer |int | |
|answered |int | |
|question |int | |




<a name="MENU_BUTTON"/>

#### MENU_BUTTON
| event Name | Description | Note |
| --- | --- | --- |
|event_custom |string | |




<a name="SKIP_BUTTON"/>

#### SKIP_BUTTON
| event Name | Description | Note |
| --- | --- | --- |
|event_custom |SKIP_BUTTON | |




<a name="DISMISS_MENU_BUTTON"/>

#### DISMISS_MENU_BUTTON
| event Name | Description | Note |
| --- | --- | --- |
|event_custom |DISMISS_MENU_BUTTON | |



