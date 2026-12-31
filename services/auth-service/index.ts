import { randomBytes, scryptSync, scrypt, timingSafeEqual } from 'node:crypto'
import jwt from 'jsonwebtoken'
import { Request, Response, NextFunction, Router } from 'express'
import { env, local, query } from '../store'

const secret = env.JWT_SECRET || (local ? randomBytes(48).toString('hex') : '')
const cookie = local ? 'vision_demo' : 'vision'
export type Identity = { email: string; role: 'admin' | 'viewer' }
export function identity(req: Request): Identity | undefined {
  try {
    const token =
      req.headers.cookie
        ?.split(';')
        .map((s) => s.trim())
        .find((s) => s.startsWith(cookie + '='))
        ?.slice(cookie.length + 1) || req.headers.authorization?.replace(/^Bearer /, '')
    if (!token) return
    const { email, role } = jwt.verify(token, secret, {
      algorithms: ['HS256'],
      issuer: 'visionstream',
    }) as Identity
    return { email, role }
  } catch {
    return
  }
}

export function protect(req: Request, res: Response, next: NextFunction) {
  const user = identity(req)
  if (!user) return res.status(401).json({ message: 'Sign in required' })
  if (req.method !== 'GET' && req.method !== 'HEAD' && user.role !== 'admin')
    return res.status(403).json({ message: 'Administrator access required' })
  res.locals.user = user
  next()
}

export async function authService() {
  if (secret.length < 32) throw Error('Set a JWT_SECRET with at least 32 characters')
  for (const role of ['admin', 'viewer']) {
    const pass = env[role.toUpperCase() + '_PASSWORD']
    if (!pass && local) continue
    if (!pass || pass.length < 12) throw Error('Configure passwords of at least 12 characters')
    const salt = randomBytes(16).toString('hex')
    const password = salt + ':' + scryptSync(pass, salt, 64).toString('hex')
    await query(
      'INSERT INTO users VALUES(?,?,?) ON CONFLICT(email) DO UPDATE SET password=excluded.password,role=excluded.role',
      [role + '@visionstream.local', password, role],
    )
  }
  const router = Router()
  function login(res: Response, user: Identity) {
    const token = jwt.sign(user, secret, { issuer: 'visionstream', expiresIn: '8h' })
    res.cookie(cookie, token, {
      httpOnly: true,
      sameSite: 'strict',
      secure: env.COOKIE_SECURE === 'true',
      maxAge: 28800000,
      path: '/',
    })
    res.json(user)
  }
  router.get('/session', (req, res) => res.json({ user: identity(req) || null, demo: local }))
  router.post('/logout', (_, res) => {
    res.clearCookie(cookie, { path: '/' })
    res.json({ ok: true })
  })
  if (local)
    router.post('/demo', (req, res) => {
      const role = req.body?.role === 'viewer' ? 'viewer' : 'admin'
      login(res, { email: role + '@visionstream.local', role })
    })
  router.post('/login', async (req, res) => {
    const { email, password } = req.body || {}
    if (typeof email !== 'string' || typeof password !== 'string' || password.length > 256)
      return res.sendStatus(400)
    const [user] = await query('SELECT * FROM users WHERE email=?', [email.toLowerCase()])
    const [salt, hash] = (user?.password || 'unknown:').split(':')
    const key = await new Promise<Buffer>((resolve, reject) =>
      scrypt(password, salt, 64, (e, k) => (e ? reject(e) : resolve(k))),
    )
    if (!user || !timingSafeEqual(key, Buffer.from(hash, 'hex')))
      return res.status(401).json({ message: 'Invalid email or password' })
    login(res, { email: user.email, role: user.role })
  })
  return router
}
