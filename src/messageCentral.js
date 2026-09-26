// Thin wrapper around MessageCentral's "Verify Now" OTP API (send + check
// SMS/WhatsApp codes) -- used by src/routes/phone.js for optional phone
// number verification. Mirrors the graceful "not configured yet" pattern
// already used for GIPHY in src/routes/gifs.js: every call here reports
// { configured: false } instead of throwing when no key is set, so the
// route can hand the frontend a clear "not set up yet" message instead of
// a broken feature.
//
// Docs: MessageCentral's own marketing page
// (https://www.messagecentral.com/product/verify-now/api) advertises v3
// endpoints, but every actual WORKING code example found for this API (a
// GitHub integration, two independent dev.to walkthroughs, all using the
// same authToken-header pattern below) hits v2
// (verification/v2/verification/send, verification/v2/verification/validateOtp)
// -- and v3 produced a bare 401 against this account in production, which
// matches "route/version not provisioned" better than "bad credentials".
// If send/verify ever start failing again, that's the first thing to
// check. Outbound access to cpaas.messagecentral.com is blocked from this
// dev sandbox's network, so this integration could not be exercised
// against the real API before shipping -- the raw upstream response text
// is both logged (console.error, Render's logs) and returned in the error
// field so a real problem is visible without needing log access.
const MC_BASE = 'https://cpaas.messagecentral.com';
const MC_AUTH_TOKEN = process.env.MESSAGECENTRAL_AUTH_TOKEN || '';

// MessageCentral's dashboard (Quick Start page) hands out a long-lived,
// JWT-shaped "Auth Token" that already encodes your account -- that's what
// gets pasted into MESSAGECENTRAL_AUTH_TOKEN. That's a different thing from
// the password-based auth/v1/authentication/token *exchange* flow some
// tutorials show (that one's for authenticating with a customerId +
// password instead of a static key, and isn't needed here). Decoding the
// token's own payload gives us the customerId for free -- JWTs are base64,
// not encrypted, so this is just reading data back out of it, not
// verifying a signature or calling anything.
//
// IMPORTANT: the field that actually matches the account's real Customer
// ID (confirmed against Settings in the MessageCentral console, which
// shows e.g. "Customer ID: C-14993E573AA9429") is `client_company_name`,
// NOT `client_id` -- `client_id` is a different, unrelated internal
// numeric id. Every API call was silently sending the wrong customerId
// until this was caught, which is exactly the shape of bug that produces
// a bare, bodyless 401 with no useful error text.
function decodeCustomerId(token) {
  try {
    const payload = token.split('.')[1];
    const json = Buffer.from(payload, 'base64').toString('utf8');
    const data = JSON.parse(json);
    return data.client_company_name || (data.client_id != null ? String(data.client_id) : null);
  } catch (e) {
    return null;
  }
}

const CUSTOMER_ID = MC_AUTH_TOKEN ? decodeCustomerId(MC_AUTH_TOKEN) : null;

function isConfigured() {
  return !!(MC_AUTH_TOKEN && CUSTOMER_ID);
}

// channel: 'sms' | 'whatsapp'
function flowTypeFor(channel) {
  return channel === 'whatsapp' ? 'WHATSAPP' : 'SMS';
}

async function sendOtp({ countryCode, mobileNumber, channel }) {
  if (!isConfigured()) return { configured: false };
  const url = new URL(`${MC_BASE}/verification/v2/verification/send`);
  url.searchParams.set('countryCode', countryCode);
  url.searchParams.set('mobileNumber', mobileNumber);
  url.searchParams.set('flowType', flowTypeFor(channel));
  url.searchParams.set('otpLength', '4');
  url.searchParams.set('customerId', CUSTOMER_ID);

  let r;
  try {
    r = await fetch(url.toString(), { method: 'POST', headers: { authToken: MC_AUTH_TOKEN } });
  } catch (err) {
    console.error('MessageCentral send-otp network error:', err.message);
    return { configured: true, ok: false, error: 'Could not reach the SMS/WhatsApp service' };
  }
  const rawText = await r.text();
  let body = null;
  try { body = JSON.parse(rawText); } catch (e) { /* not JSON -- rawText carries the diagnostic instead */ }
  const verificationId = body && body.data && body.data.verificationId;
  if (!r.ok || !verificationId) {
    console.error('MessageCentral send-otp failed:', r.status, rawText);
    // Surfaced straight to the Settings UI (not just server logs) -- this
    // integration couldn't be tested against the real MessageCentral API
    // before shipping (outbound access to it is blocked from the dev
    // sandbox this was built in), so the fastest way to diagnose a real
    // failure is seeing MessageCentral's own response text right here
    // instead of having to go dig it out of Render's logs.
    const upstreamMessage = (body && (body.message || (body.data && body.data.message))) || rawText.slice(0, 300) || 'no response body';
    return { configured: true, ok: false, error: `MessageCentral ${r.status}: ${upstreamMessage}` };
  }
  return { configured: true, ok: true, verificationId };
}

async function validateOtp({ verificationId, code, channel }) {
  if (!isConfigured()) return { configured: false };
  const url = new URL(`${MC_BASE}/verification/v2/verification/validateOtp`);
  url.searchParams.set('verificationId', verificationId);
  url.searchParams.set('code', code);
  url.searchParams.set('flowType', flowTypeFor(channel));
  url.searchParams.set('customerId', CUSTOMER_ID);

  let r;
  try {
    r = await fetch(url.toString(), { headers: { authToken: MC_AUTH_TOKEN } });
  } catch (err) {
    console.error('MessageCentral validate-otp network error:', err.message);
    return { configured: true, ok: false, error: `Could not reach the SMS/WhatsApp service (${err.message})` };
  }
  const rawText = await r.text();
  let body = null;
  try { body = JSON.parse(rawText); } catch (e) { /* not JSON */ }
  const status = body && body.data && body.data.verificationStatus;
  if (!r.ok) {
    console.error('MessageCentral validate-otp failed:', r.status, rawText);
  }
  return { configured: true, ok: status === 'VERIFICATION_COMPLETED', status, upstreamStatusCode: r.status, upstreamRaw: rawText.slice(0, 300) };
}

module.exports = { isConfigured, sendOtp, validateOtp };
