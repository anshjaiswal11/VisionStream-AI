import { Request, Response, NextFunction } from 'express'
import { role } from './store'

let completed = 0,
  failed = 0
export function monitor(req: Request, res: Response, next: NextFunction) {
  if (req.path === '/metrics' && req.method === 'GET') {
    const tag = '{service="' + role + '"} '
    return res
      .type('text/plain')
      .send(
        [
          'vision_http_requests_total' + tag + completed,
          'vision_http_errors_total' + tag + failed,
          'vision_uptime_seconds' + tag + Math.floor(process.uptime()),
          'vision_memory_bytes' + tag + process.memoryUsage().rss,
          '',
        ].join('\n'),
      )
  }
  res.on('finish', () => {
    completed++
    if (res.statusCode >= 400) failed++
    if (
      req.path !== '/health' &&
      (!req.path.startsWith('/api/') || req.method !== 'GET' || res.statusCode >= 400)
    )
      console.log(
        JSON.stringify({ service: role, method: req.method, path: req.path, status: res.statusCode }),
      )
  })
  next()
}
