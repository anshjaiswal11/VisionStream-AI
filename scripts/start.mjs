import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
const python =
  process.env.PYTHON || (process.platform === 'win32' ? '.venv/Scripts/python.exe' : '.venv/bin/python')
if (!existsSync('frontend/dist/index.html') || !existsSync('dist/main.js'))
  throw Error('Run npm run build first')
if (!process.env.MODEL_PATH && !existsSync('services/cv-inference/models/yolo11n.onnx'))
  throw Error('Run export.py first')
const processes = []
function start(bin, args) {
  const child = spawn(bin, args, { stdio: 'inherit' })
  processes.push(child)
  child.once('exit', (code) => {
    if (code) process.exitCode = code
    stop()
  })
}
function stop() {
  for (const child of processes) if (child.exitCode === null && !child.killed) child.kill('SIGTERM')
}
process.on('SIGINT', stop)
process.on('SIGTERM', stop)
if (!process.env.CV_URL)
  start(python, [
    '-m',
    'uvicorn',
    'app:app',
    '--app-dir',
    'services/cv-inference',
    '--host',
    '127.0.0.1',
    '--port',
    '8000',
  ])
start(process.execPath, ['dist/main.js'])
