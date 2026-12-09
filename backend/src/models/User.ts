import mongoose, { Document, Schema, Types } from 'mongoose'

export interface UserDocument extends Document {
  firstName: string
  lastName: string
  name: string
  email: string
  phone: string
  defaultWorkspaceId: Types.ObjectId | null
  passwordHash: string
  createdAt: Date
  updatedAt: Date
}

const userSchema = new Schema<UserDocument>(
  {
    firstName: {
      type: String,
      required: true,
      trim: true,
      maxlength: 60,
    },
    lastName: {
      type: String,
      required: true,
      trim: true,
      maxlength: 60,
    },
    name: {
      type: String,
      required: true,
      trim: true,
      maxlength: 125,
    },
    email: {
      type: String,
      required: true,
      trim: true,
      lowercase: true,
      maxlength: 320,
    },
    phone: {
      type: String,
      required: true,
      trim: true,
      maxlength: 20,
    },
    defaultWorkspaceId: {
      type: Schema.Types.ObjectId,
      ref: 'Workspace',
      default: null,
    },
    passwordHash: {
      type: String,
      required: true,
      select: false,
    },
  },
  {
    timestamps: true,
  },
)

userSchema.index({ email: 1 }, { unique: true })

export const UserModel = mongoose.model<UserDocument>('User', userSchema)
