import 'reflect-metadata'
import {
  Controller,
  Get,
  Module,
  Param,
  Query,
  Body,
  Post,
  Delete,
  BadRequestException,
  Req,
} from '@nestjs/common'
import { NestFactory } from '@nestjs/core'
import type { NestExpressApplication } from '@nestjs/platform-express'
import express, { Request, Response, NextFunction } from 'express'
import { request } from 'node:http'
import { resolve } from 'node:path'
import helmet from 'helmet'
import { rateLimit } from 'express-rate-limit'
import { env, local, query, history, getFrames, stats } from '../store'
import { protect, authService } from '../auth-service'
import { cv, videoService } from '../video-service'
import { monitor } from '../monitoring'

@Controller('api')
class Gateway {
  @Get('sources') sources() {
    return query("SELECT * FROM sources ORDER BY CASE WHEN kind='sample' THEN 0 ELSE 1 END,created DESC")
  }
  @Get('frames/:id') frames(@Param('id') id: string) {
    return getFrames(id)
  }
  @Get('analytics/:id') analytics(@Param('id') id: string) {
    return stats(id)
  }
  @Get('history') records(
    @Query('source') source = '',
    @Query('label') label = '',
    @Query('page') page = '1',
  ) {
    return history(String(source), String(label), Math.min(100000, Math.max(1, parseInt(page) || 1)))
  }
  @Get('alerts') async alerts() {
    return {
      rules: await query('SELECT * FROM rules ORDER BY label'),
      alerts: await query('SELECT * FROM alerts ORDER BY stamp DESC LIMIT 100'),
    }
  }
  @Post('alerts/read') read() {
    return query('UPDATE alerts SET seen=1')
  }
  @Delete('rules/:label') remove(@Param('label') label: string) {
    return query('DELETE FROM rules WHERE label=?', [label])
  }
  @Post('rules') async create(@Body() data: { label: string; threshold: number }) {
    if (
      !data ||
      !/^[\w -]{1,60}$/.test(data.label) ||
      !Number.isFinite(data.threshold) ||
      data.threshold < 0.1 ||
      data.threshold > 1
    )
      throw new BadRequestException('Choose a class and confidence from 10 to 100%')
    await query(
      'INSERT INTO rules VALUES(?,?) ON CONFLICT(label) DO UPDATE SET threshold=excluded.threshold',
      [data.label, data.threshold],
    )
    return data
  }
  @Get('system') async system() {
    try {
      const response = await fetch(cv + '/health', { signal: AbortSignal.timeout(3000) })
      if (response.ok) return { ...((await response.json()) as object), local }
    } catch {}
    return { ready: false, local, labels: [] }
  }
}

@Module({ controllers: [Gateway] })
class AppModule {}

function forward(host: string) {
  return (req: Request, res: Response) => {
    const headers = { ...req.headers }
    delete headers.host
    delete headers.connection
    const upstream = request(host + req.originalUrl, { headers, method: req.method }, (r) => {
      res.writeHead(r.statusCode || 502, r.headers)
      r.pipe(res)
    })
    upstream.on('error', () => {
      if (!res.headersSent) res.status(502).json({ message: 'Service unavailable' })
      else res.end()
    })
    req.pipe(upstream)
  }
}

export async function gateway() {
  const app = await NestFactory.create<NestExpressApplication>(AppModule, { bodyParser: false })
  app.use(monitor)
  app.use(
    helmet({
      contentSecurityPolicy: {
        directives: { 'upgrade-insecure-requests': null, 'media-src': ["'self'", 'blob:'] },
      },
    }),
  )
  app.use('/api', (req: Request, res: Response, next: NextFunction) => {
    if (
      req.headers.origin &&
      (!URL.canParse(req.headers.origin) || new URL(req.headers.origin).host !== req.headers.host)
    )
      return res.sendStatus(403)
    res.setHeader('cache-control', 'no-store')
    next()
  })
  app.use('/api/auth/login', rateLimit({ windowMs: 60000, limit: 12 }))
  if (local) app.use(express.json({ limit: '32kb' }))
  app.use('/api/auth', local ? await authService() : forward('http://auth:3000'))
  app.use('/api', protect)
  if (local) app.use('/api', await videoService())
  else {
    if (!env.JWT_SECRET || env.JWT_SECRET.length < 32) throw Error('Missing JWT secret')
    app.use(['/api/media', '/api/upload', '/api/camera'], forward('http://video:3000'))
    app.use(express.json({ limit: '32kb' }))
  }
  app.use('/health', async (_: Request, res: Response) => {
    await query('SELECT 1')
    res.json({ ready: true })
  })
  app.useStaticAssets(resolve('frontend/dist'))
  await app.listen(Number(env.PORT || 3000), local ? '127.0.0.1' : '0.0.0.0')
  return () => app.close()
}
