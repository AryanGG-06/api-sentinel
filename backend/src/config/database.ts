import mongoose from 'mongoose'
import { logger } from '../utils/logger'

export async function connectDatabase(mongodbUri: string): Promise<void> {
  mongoose.set('strictQuery', true)

  mongoose.connection.on('error', (error) => {
    logger.error('MongoDB connection error', { error })
  })

  mongoose.connection.on('disconnected', () => {
    logger.warn('MongoDB disconnected')
  })

  await mongoose.connect(mongodbUri, {
    serverSelectionTimeoutMS: 10000,
  })
  logger.info('Connected to MongoDB')
}

export async function disconnectDatabase(): Promise<void> {
  if (mongoose.connection.readyState !== 0) {
    await mongoose.disconnect()
    logger.info('Disconnected from MongoDB')
  }
}
