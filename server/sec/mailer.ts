// One place that sends email. Dev mode prints to the server console instead (refused on Vercel).
import nodemailer from 'nodemailer'

export const devMode = (): boolean => process.env.EMAIL_DEV_MODE === '1' && !process.env.VERCEL
export const smtpConfigured = (): boolean => Boolean(process.env.SMTP_USER && process.env.SMTP_PASS)
export const mailerReady = (): boolean => smtpConfigured() || devMode()

export interface Mail { to: string; subject: string; text: string; html: string }

export async function sendMail(m: Mail): Promise<void> {
  if (devMode()) {
    console.log(`[email-dev] ${m.to} ${m.subject}`)
    return
  }
  const port = Number(process.env.SMTP_PORT ?? 587)
  const transport = nodemailer.createTransport({
    host: process.env.SMTP_HOST ?? 'smtp.gmail.com',
    port,
    secure: port === 465,
    auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS },
    connectionTimeout: 10_000,
    socketTimeout: 15_000,
  })
  const from = process.env.SMTP_FROM ?? process.env.SMTP_USER
  await transport.sendMail({ from: `"UBQ Global Marketplace" <${from}>`, ...m })
}
