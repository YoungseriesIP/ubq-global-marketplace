import { beforeAll, describe, expect, test } from 'bun:test'

beforeAll(() => { process.env.APP_ENCRYPTION_KEY = 'a'.repeat(64) })

describe('sign-in email ticket', () => {
  test('a ticket made after a correct code gives back the same email', async () => {
    const { makeEmailTicket, readEmailTicket } = await import('./signinEmail')
    expect(readEmailTicket(makeEmailTicket('Ada@Example.com'))).toBe('Ada@Example.com')
  })
  test('the email is not readable inside the ticket', async () => {
    const { makeEmailTicket } = await import('./signinEmail')
    const t = makeEmailTicket('secret.person@example.com')
    expect(t.includes('secret')).toBe(false)
    expect(Buffer.from(t.split('.')[0], 'base64url').toString().includes('secret')).toBe(false)
  })
  test('an altered ticket is refused', async () => {
    const { makeEmailTicket, readEmailTicket } = await import('./signinEmail')
    const [body, mac] = makeEmailTicket('a@b.co').split('.')
    expect(readEmailTicket(`${body}x.${mac}`)).toBeNull()
    expect(readEmailTicket(`${body}.${mac}x`)).toBeNull()
    expect(readEmailTicket('nonsense')).toBeNull()
    expect(readEmailTicket(undefined)).toBeNull()
  })
  test('an old ticket expires after 10 minutes', async () => {
    const { makeEmailTicket, readEmailTicket } = await import('./signinEmail')
    const t = makeEmailTicket('a@b.co', 1_000)
    expect(readEmailTicket(t, 1_000 + 9 * 60_000)).toBe('a@b.co')
    expect(readEmailTicket(t, 1_000 + 11 * 60_000)).toBeNull()
  })
  test('a ticket from another server key is refused', async () => {
    const { makeEmailTicket } = await import('./signinEmail')
    const t = makeEmailTicket('a@b.co')
    process.env.APP_ENCRYPTION_KEY = 'b'.repeat(64)
    const { readEmailTicket } = await import('./signinEmail')
    expect(readEmailTicket(t)).toBeNull()
    process.env.APP_ENCRYPTION_KEY = 'a'.repeat(64)
  })
  test('stored email decrypts for its owner and tolerates junk', async () => {
    const { storedSignInEmail } = await import('./signinEmail')
    const { encryptSecret } = await import('./crypto')
    expect(storedSignInEmail(encryptSecret('me@example.com'))).toBe('me@example.com')
    expect(storedSignInEmail(null)).toBeNull()
    expect(storedSignInEmail('not-encrypted')).toBeNull()
  })
})
