const DEFAULT_FROM = 'Dastak <onboarding@resend.dev>';

/** Public site address, used for links and the logo image in emails. */
const clientOrigin = () => String(process.env.CLIENT_ORIGIN || process.env.CORS_ORIGINS || 'http://localhost:5173').split(',')[0].trim().replace(/\/$/, '');

/** Wraps email content in the Dastak header (3D mark + name) and brand colours. */
function brandEmail(inner) {
  return `<div style="background:#F3F8FC;padding:24px 12px"><div style="font-family:Inter,Arial,sans-serif;max-width:560px;margin:auto;background:#ffffff;border:1px solid #DBE7F2;border-radius:16px;overflow:hidden;color:#11213A"><div style="background:#1F365D;padding:16px 24px"><img src="${clientOrigin()}/logo-192.png" width="36" height="36" alt="" style="vertical-align:middle;background:#F3F8FC;border-radius:10px"><span style="vertical-align:middle;margin-left:10px;font-size:20px;font-weight:700;color:#ffffff">Dastak</span></div><div style="padding:28px 24px">${inner}</div></div></div>`;
}

/** Escape user-supplied text (business names, notes) before it goes into an email's HTML. */
const escapeHtml = (value) => String(value ?? '').replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));

// Gmail (or any SMTP) when SMTP_USER and SMTP_PASS are set; otherwise Resend when
// RESEND_API_KEY is set; otherwise the email is only logged.
let smtpTransport = null;
function smtp() {
  const user = String(process.env.SMTP_USER || '').trim();
  const pass = String(process.env.SMTP_PASS || '').replace(/\s+/g, ''); // Gmail shows app passwords in groups of 4
  if (!user || !pass) return null;
  if (!smtpTransport) {
    let nodemailer;
    try { nodemailer = require('nodemailer'); } catch { throw new Error('SMTP is set in .env but the nodemailer package is missing. Run "npm install" in the server folder'); }
    smtpTransport = nodemailer.createTransport({
      host: String(process.env.SMTP_HOST || 'smtp.gmail.com').trim(),
      port: Number(process.env.SMTP_PORT) || 465,
      secure: (Number(process.env.SMTP_PORT) || 465) === 465,
      auth: { user, pass },
    });
  }
  return { transport: smtpTransport, user };
}

async function sendEmail({ to, subject, html }) {
  const mail = smtp();
  if (mail) {
    const from = String(process.env.EMAIL_FROM || '').trim() || `Dastak <${mail.user}>`;
    await mail.transport.sendMail({ from, to, subject, html });
    return { delivered: true, provider: 'smtp' };
  }
  const apiKey = String(process.env.RESEND_API_KEY || '').trim();
  if (!apiKey) {
    console.log(`[email preview] to=${to} subject=${subject}`);
    return { delivered: false, reason: 'Email is not configured (set SMTP_USER and SMTP_PASS, or RESEND_API_KEY)' };
  }
  const response = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ from: process.env.EMAIL_FROM || DEFAULT_FROM, to: [to], subject, html }),
  });
  if (!response.ok) throw new Error(`Email provider rejected the request (${response.status})`);
  return { delivered: true, provider: 'resend' };
}

async function sendCompanyDecisionEmail(company, status) {
  const approved = status === 'approved';
  const rejected = status === 'rejected';
  const subject = approved
    ? 'Your Dastak company registration is approved'
    : rejected ? 'Update on your Dastak company registration' : 'Your Dastak company access was suspended';
  const headline = approved ? 'You are ready to operate on Dastak' : rejected ? 'Your registration needs attention' : 'Company access suspended';
  const detail = approved
    ? 'Sign in with the email and password used during registration. Your approved profile is now visible to clients in your service location.'
    : rejected ? 'The Super Admin could not approve the submitted company record. Contact Dastak support before submitting updated documents.' : 'Your company is no longer visible in client discovery and operational access has been locked.';
  return sendEmail({
    to: company.email,
    subject,
    html: brandEmail(`<h1 style="font-size:22px;margin:0 0 12px;color:#1F365D">${headline}</h1><p>Hello ${escapeHtml(company.name)},</p><p style="line-height:1.7;color:#374C6B">${detail}</p><p style="margin-top:28px;color:#506480">Dastak Operations</p>`),
  });
}

module.exports = { sendEmail, sendCompanyDecisionEmail, escapeHtml, brandEmail, clientOrigin };
