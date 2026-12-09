import { registerGracefulShutdown, startApiRuntime } from './runtime'
import { logger } from './utils/logger'

async function main() {
  const runtime = await startApiRuntime()
  registerGracefulShutdown('API server', () => runtime.close())
}

main().catch((error) => {
  logger.error('Failed to start API server', { error })
  process.exit(1)
})
