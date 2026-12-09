import { registerGracefulShutdown, startWorkerRuntime } from './runtime'
import { logger } from './utils/logger'

async function main() {
  const runtime = await startWorkerRuntime()
  registerGracefulShutdown('monitoring worker', () => runtime.close())
}

main().catch((error) => {
  logger.error('Failed to start monitoring worker', { error })
  process.exit(1)
})
