import mongoose from "mongoose";
import { INITIAL_ACCOUNT_STATE, isAccountVersion } from "../utils/accountState.js";

const userSchema = new mongoose.Schema(
  {
    name: {
      type: String,
      required: [true, "Name is required"],
      trim: true,
    },

    email: {
      type: String,
      required: [true, "Email is required"],
      unique: true,
      lowercase: true,
      trim: true,
    },

    password: {
      type: String,
      required: [true, "Password is required"],
      minlength: [6, "Password must be at least 6 characters long"],
      select: false,
    },

    role: {
      type: String,
      enum: ["user", "admin"],
      default: "user",
    },
    accountStatus: {
      type: String,
      enum: ["active", "suspended"],
      required: true,
      default: INITIAL_ACCOUNT_STATE.accountStatus,
    },
    authVersion: {
      type: Number,
      required: true,
      validate: isAccountVersion,
      default: INITIAL_ACCOUNT_STATE.authVersion,
      select: false,
    },
    accountStatusVersion: {
      type: Number,
      required: true,
      validate: isAccountVersion,
      default: INITIAL_ACCOUNT_STATE.accountStatusVersion,
      select: false,
    },
    accountStatusChangedAt: {
      type: Date,
      default: INITIAL_ACCOUNT_STATE.accountStatusChangedAt,
    },
    accountStatusOutbox: { type: [mongoose.Schema.Types.Mixed], default: undefined, select: false },
    accountStatusReceipts: { type: [mongoose.Schema.Types.Mixed], default: undefined, select: false },
    accountStatusReceiptFence: { type: String, select: false },
    accountStatusOutboxFence: { type: String, select: false },
    skills: {
      type: [String],
      default: [],
    },

    experience: {
      type: Number,
      default: 0,
    },

    targetRole: {
      type: String,
      default: "",
    },
  },
  {
    timestamps: true,
  }
);

const User = mongoose.model("User", userSchema);

export default User;
