import { spawn } from 'node:child_process'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import mongoose from 'mongoose'

function findFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer()
    server.unref()
    server.on('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      if (!address || typeof address === 'string') {
        server.close(() => reject(new Error('Failed to allocate free port')))
        return
      }
      const { port } = address
      server.close((err) => {
        if (err) reject(err)
        else resolve(port)
      })
    })
  })
}

function findMongodExecutable(): string {
  const candidates = [
    process.env.MONGOD_PATH,
    'C:\\Program Files\\MongoDB\\Server\\8.0\\bin\\mongod.exe',
    'C:\\Program Files\\MongoDB\\Server\\7.0\\bin\\mongod.exe',
    'C:\\Program Files\\MongoDB\\Server\\6.0\\bin\\mongod.exe',
    'mongod',
  ].filter((v): v is string => Boolean(v))

  for (const candidate of candidates) {
    if (candidate === 'mongod' || fs.existsSync(candidate)) {
      return candidate
    }
  }
  return 'mongod'
}

export interface TestMongoInstance {
  uri: string
  stop: () => Promise<void>
}

export async function startTestMongo(dbName = 'api_sentinel_test'): Promise<TestMongoInstance> {
  const externalUri = process.env.TEST_MONGODB_URI
  if (externalUri) {
    await mongoose.connect(externalUri)
    await Promise.all(Object.values(mongoose.models).map((m) => m.syncIndexes()))
    return {
      uri: externalUri,
      stop: async () => {
        await mongoose.disconnect()
      },
    }
  }

  const port = await findFreePort()
  const dbPath = fs.mkdtempSync(path.join(os.tmpdir(), 'api-sentinel-mongo-'))
  const mongodPath = findMongodExecutable()

  const proc = spawn(
    mongodPath,
    ['--port', String(port), '--dbpath', dbPath, '--bind_ip', '127.0.0.1', '--quiet'],
    { stdio: 'ignore' },
  )

  let earlyExitError: Error | null = null
  proc.once('exit', (code) => {
    if (code !== 0 && code !== null) {
      earlyExitError = new Error(`mongod exited early with code ${code}`)
    }
  })

  const uri = `mongodb://127.0.0.1:${port}/${dbName}`

  const waitForPort = () =>
    new Promise<boolean>((resolve) => {
      const socket = net.connect(port, '127.0.0.1')
      socket.once('connect', () => {
        socket.destroy()
        resolve(true)
      })
      socket.once('error', () => {
        socket.destroy()
        resolve(false)
      })
    })

  const deadline = Date.now() + 25000
  let portReady = false
  while (Date.now() < deadline) {
    if (earlyExitError) throw earlyExitError
    if (await waitForPort()) {
      portReady = true
      break
    }
    await new Promise((r) => setTimeout(r, 100))
  }

  if (!portReady) {
    proc.kill()
    fs.rmSync(dbPath, { recursive: true, force: true })
    throw new Error('Timed out waiting for test mongod port to open')
  }

  await mongoose.connect(uri, { serverSelectionTimeoutMS: 5000 })
  await Promise.all(Object.values(mongoose.models).map((m) => m.syncIndexes()))

  return {
    uri,
    stop: async () => {
      await mongoose.disconnect()
      await new Promise<void>((resolve) => {
        if (proc.killed || proc.exitCode !== null) {
          resolve()
          return
        }
        proc.once('exit', () => resolve())
        proc.kill('SIGTERM')
        setTimeout(() => {
          if (proc.exitCode === null) {
            proc.kill('SIGKILL')
          }
          resolve()
        }, 3000)
      })
      fs.rmSync(dbPath, { recursive: true, force: true })
    },
  }
}

export async function clearTestDatabase(): Promise<void> {
  if (mongoose.connection.readyState !== 1) return
  const collections = await mongoose.connection.db?.collections()
  if (!collections) return
  await Promise.all(collections.map((c) => c.deleteMany({})))
}
