// pages/api/sms/otp-send.js
import sendOtp from '../otp/send';

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ error: 'Method not allowed' });
  }

  // Require explicit consent; never infer it from a resend request.
  const { phone, consent } = req.body || {};
  if (consent !== true) {
    return res.status(400).json({ error: 'SMS consent is required. Return to phone verification to request a code.' });
  }

  // All code issuance uses the same server-side rate limits and account checks.
  req.body = { role: 'cleaner', phone, consent };
  return sendOtp(req, res);
}
