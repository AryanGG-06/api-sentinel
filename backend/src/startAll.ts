import { registerGracefulShutdown, startAllRuntime } from './runtime'
import { logger } from './utils/logger'

async function main() {
  const runtime = await startAllRuntime()
  registerGracefulShutdown('API server and monitoring worker', () => runtime.close())
}

main().catch((error) => {
  logger.error('Failed to start API server and monitoring worker', { error })
  process.exit(1)
})
