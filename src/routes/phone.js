const express = require('express');
const { requireAuth } = require('../auth');
const { asyncHandler } = require('../asyncHandler');
const db = require('../db');
const mc = require('../messageCentral');

const router = express.Router();

const RESEND_COOLDOWN_MS = 30 * 1000;
const PENDING_TTL_MS = 10 * 60 * 1000;

function digitsOnly(s) {
  return String(s || '').replace(/\D/g, '');
}

// POST /api/phone/send-otp { countryCode, phoneNumber, channel }
// Sends (or re-sends) a one-time code to the given number and stashes the
// in-flight verification on the user's row -- one pending attempt at a
// time per account, same idea as the existing email signup_otps table, but
// stored inline since a user only ever has one phone number in flight.
router.post('/send-otp', requireAuth, asyncHandler(async (req, res) => {
  if (!mc.isConfigured()) return res.json({ configured: false });

  const countryCode = digitsOnly(req.body && req.body.countryCode);
  const phoneNumber = digitsOnly(req.body && req.body.phoneNumber);
  const channel = (req.body && req.body.channel) === 'whatsapp' ? 'whatsapp' : 'sms';

  if (!countryCode || countryCode.length > 4 || !phoneNumber || phoneNumber.length < 6 || phoneNumber.length > 14) {
    return res.status(400).json({ error: 'Enter a valid country code and phone number' });
  }

  // A verified number can only ever belong to one account -- otherwise it
  // stops being a meaningful "prove this is really you" signal.
  const taken = await db.prepare(
    'SELECT id FROM users WHERE phone_verified = 1 AND phone = ? AND phone_country_code = ? AND id != ?'
  ).get(phoneNumber, countryCode, req.user.id);
  if (taken) return res.status(409).json({ error: 'That phone number is already verified on another account' });

  const current = await db.prepare('SELECT pending_phone_sent_at FROM users WHERE id = ?').get(req.user.id);
  if (current && current.pending_phone_sent_at && Date.now() - current.pending_phone_sent_at < RESEND_COOLDOWN_MS) {
    return res.status(429).json({ error: 'Please wait a few seconds before requesting another code' });
  }

  const result = await mc.sendOtp({ countryCode, mobileNumber: phoneNumber, channel });
  if (!result.ok) return res.status(502).json({ error: result.error || 'Failed to send code' });

  await db.prepare(
    `UPDATE users SET pending_phone = ?, pending_phone_country_code = ?, pending_phone_verification_id = ?,
     pending_phone_channel = ?, pending_phone_sent_at = ?, pending_phone_expires_at = ? WHERE id = ?`
  ).run(phoneNumber, countryCode, result.verificationId, channel, Date.now(), Date.now() + PENDING_TTL_MS, req.user.id);

  res.json({ configured: true, ok: true, channel });
}));

// POST /api/phone/verify-otp { code }
router.post('/verify-otp', requireAuth, asyncHandler(async (req, res) => {
  if (!mc.isConfigured()) return res.json({ configured: false });

  const code = String((req.body && req.body.code) || '').trim();
  if (!code) return res.status(400).json({ error: 'Enter the code you received' });

  const row = await db.prepare(
    `SELECT pending_phone, pending_phone_country_code, pending_phone_verification_id,
     pending_phone_channel, pending_phone_expires_at FROM users WHERE id = ?`
  ).get(req.user.id);

  if (!row || !row.pending_phone_verification_id) {
    return res.status(400).json({ error: 'Send a code first' });
  }
  if (row.pending_phone_expires_at && Date.now() > row.pending_phone_expires_at) {
    return res.status(400).json({ error: 'That code has expired -- request a new one' });
  }

  const result = await mc.validateOtp({
    verificationId: row.pending_phone_verification_id,
    code,
    channel: row.pending_phone_channel,
  });
  if (!result.ok) {
    // VERIFICATION_FAILED / VERIFICATION_EXPIRED are the normal "wrong or
    // stale code" outcomes -- anything else (a network error, or a non-2xx
    // from MessageCentral itself) means the *call* failed, not just the
    // code, so that gets surfaced instead of the generic message -- same
    // reasoning as send-otp's diagnostic error above.
    const normalOutcomes = ['VERIFICATION_FAILED', 'VERIFICATION_EXPIRED'];
    if (!result.status || !normalOutcomes.includes(result.status)) {
      const detail = result.upstreamStatusCode
        ? `MessageCentral ${result.upstreamStatusCode}: ${result.upstreamRaw || result.status}`
        : (result.error || 'Unknown verification error');
      return res.status(502).json({ error: detail });
    }
    return res.status(400).json({ error: 'Incorrect or expired code' });
  }

  await db.prepare(
    `UPDATE users SET phone = ?, phone_country_code = ?, phone_verified = 1,
     pending_phone = NULL, pending_phone_country_code = NULL, pending_phone_verification_id = NULL,
     pending_phone_channel = NULL, pending_phone_sent_at = NULL, pending_phone_expires_at = NULL WHERE id = ?`
  ).run(row.pending_phone, row.pending_phone_country_code, req.user.id);

  res.json({ ok: true, phone: row.pending_phone, phone_country_code: row.pending_phone_country_code });
}));

// DELETE /api/phone -- drop a verified number (or abandon a pending one).
router.delete('/', requireAuth, asyncHandler(async (req, res) => {
  await db.prepare(
    `UPDATE users SET phone = NULL, phone_country_code = NULL, phone_verified = 0,
     pending_phone = NULL, pending_phone_country_code = NULL, pending_phone_verification_id = NULL,
     pending_phone_channel = NULL, pending_phone_sent_at = NULL, pending_phone_expires_at = NULL WHERE id = ?`
  ).run(req.user.id);
  res.json({ ok: true });
}));

module.exports = router;
