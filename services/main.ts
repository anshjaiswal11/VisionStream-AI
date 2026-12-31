import express, { Request, Response, NextFunction } from 'express'
import { openStore, closeStore, role, local, query } from './store'
import { startBus, stopBus, busReady } from './kafka'
import { gateway } from './api-gateway'
import { authService } from './auth-service'
import { videoService, drain } from './video-service'
import { monitor } from './monitoring'

async function start() {
  await openStore()
  await startBus()
  let close: () => Promise<void>
  if (local || role === 'gateway') close = await gateway()
  else {
    const app = express()
    app.use(monitor)
    app.use(express.json({ limit: '32kb' }))
    if (role === 'auth') app.use('/api/auth', await authService())
    if (role === 'video') app.use('/api', await videoService())
    app.get('/health', async (_, res) => {
      await query('SELECT 1')
      const ready = role === 'auth' || busReady()
      res.status(ready ? 200 : 503).json({ ready })
    })
    app.use((err: any, _: Request, res: Response, _next: NextFunction) => {
      console.error(err)
      res.status(err.code === 'LIMIT_FILE_SIZE' ? 413 : 500).json({ message: 'Request failed' })
    })
    const server = app.listen(3000)
    close = () => new Promise<void>((done) => server.close(() => done()))
  }
  console.log(role, 'ready')
  let closing = false
  async function shutdown() {
    if (closing) return
    closing = true
    await close()
    await drain()
    await stopBus()
    await closeStore()
  }
  process.once('SIGTERM', shutdown)
  process.once('SIGINT', shutdown)
}
start().catch((e) => {
  console.error(e)
  process.exit(1)
})
