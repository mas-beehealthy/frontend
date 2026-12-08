/**
 * .maestro/support/reset.js
 *
 * Resets the synthetic fixture server (frontend/e2e/support/server.mjs) before
 * a top-level flow launches the app. Maestro runs this script on the host, so
 * the fixture's loopback origin is reached directly; the iOS Simulator shares
 * host loopback and Android uses `adb reverse tcp:4173 tcp:4173` (runner-owned).
 *
 * Required env: SCENARIO (fixture scenario name, e.g. `workspace`).
 *
 * Result, consumed by the calling flow:
 *   output.reset.ok        boolean        `http.post(...).ok`
 *   output.reset.status    number         HTTP status of the reset request
 *   output.reset.requested string         scenario that was requested
 *   output.reset.scenario  string | null  scenario echoed back by the fixture
 *   output.reset.error     string | null  transport / parse failure detail
 *
 * Never fails the flow by throwing: the calling flow asserts on these fields so
 * a missing fixture surfaces as a labelled setup failure, not a UI mismatch.
 */

var FIXTURE_ORIGIN = 'http://127.0.0.1:4173';

var requested = (typeof SCENARIO === 'string' ? SCENARIO : '').trim();

output.reset = {
  ok: false,
  status: 0,
  requested: requested,
  scenario: null,
  error: null,
};

if (!requested) {
  output.reset.error = 'SCENARIO env is required by support/reset.js';
} else {
  var response = null;
  try {
    response = http.post(FIXTURE_ORIGIN + '/__e2e/reset', {
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({ scenario: requested }),
    });
    output.reset.status = response.status;
    output.reset.ok = response.ok === true;

    var parsed = null;
    try {
      parsed = json(response.body);
    } catch (parseError) {
      output.reset.error =
        'Reset reply was not JSON (status ' + response.status + ')';
    }

    if (parsed && typeof parsed === 'object') {
      output.reset.scenario =
        typeof parsed.scenario === 'string' ? parsed.scenario : null;
      if (!output.reset.ok && output.reset.error === null) {
        var detail =
          parsed.error && parsed.error.message ? parsed.error.message : null;
        output.reset.error = detail
          ? String(detail)
          : 'Fixture rejected the reset (status ' + response.status + ')';
      }
    }
  } catch (transportError) {
    output.reset.error =
      'Could not reach the fixture at ' +
      FIXTURE_ORIGIN +
      ' (' +
      String(transportError) +
      ')';
  }
}

console.log(
  'Fixture reset "' +
    requested +
    '": ok=' +
    output.reset.ok +
    ' status=' +
    output.reset.status +
    ' scenario=' +
    output.reset.scenario +
    (output.reset.error ? ' error=' + output.reset.error : ''),
);
