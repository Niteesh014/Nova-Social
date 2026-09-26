// Sends the signup OTP by email.
//
// Uses Resend (https://resend.com) over plain HTTPS instead of raw SMTP,
// because many free hosting platforms (including Render's free tier)
// silently block outbound SMTP connections, which made the old
// Gmail-SMTP approach hang/timeout. Resend just needs an API key and a
// normal web request, which always works since the app itself already
// talks HTTPS.
//
// If RESEND_API_KEY isn't set, falls back to printing the code to the
// server console so signup still works while you're setting email up.
async function sendOtpEmail(to, otp) {
  const apiKey = process.env.RESEND_API_KEY;
  if (!apiKey) {
    console.log(`\n[Nova] RESEND_API_KEY not set — signup code for ${to}: ${otp}\n`);
    return { delivered: false };
  }

  const from = process.env.RESEND_FROM || 'Nova <noreply@mynova.social>';

  try {
    const resp = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        from,
        to,
        subject: 'Your Nova verification code',
        text: `Your Nova signup code is ${otp}. It expires in 10 minutes.`,
        html: `<div style="font-family:sans-serif"><p>Your Nova signup code is:</p><p style="font-size:28px;font-weight:700;letter-spacing:6px">${otp}</p><p>This code expires in 10 minutes. If you didn't request this, you can ignore this email.</p></div>`,
      }),
      signal: AbortSignal.timeout(8000),
    });

    if (!resp.ok) {
      const body = await resp.text().catch(() => '');
      throw new Error(`Resend API error ${resp.status}: ${body}`);
    }

    return { delivered: true };
  } catch (err) {
    console.error('[Nova] Failed to send OTP email via Resend, falling back to console:', err.message);
    console.log(`\n[Nova] Signup code for ${to}: ${otp}\n`);
    return { delivered: false };
  }
}

module.exports = { sendOtpEmail };
