// pages/api/sms/otp-verify.js
// Legacy cleaner-only compatibility endpoint.
import verifyOtp from '../otp/verify';

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') {
    res.setHeader('Allow', ['POST']);
    return res.status(405).json({ error: 'Method Not Allowed' });
  }

  const { phone, code } = req.body || {};
  // Never accept a caller-supplied role or account identity.
  req.body = { role: 'cleaner', phone, code };
  return verifyOtp(req, res);
}
