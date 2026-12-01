import { randomUUID } from "node:crypto";
import mongoose from "mongoose";
import { AI_INVOCATION_FIELDS, AI_OPERATION_FIELDS, isAIOperationSnapshot } from "../utils/aiTelemetryMetadata.js";

function schemaFields(fields) {
  return Object.fromEntries(Object.entries(fields).map(([key, rule]) => [key, {
    type: rule.type,
    required: !rule.nullable,
    ...(Object.hasOwn(rule, "default") ? { default: rule.default } : {}),
    // Reject implicit Mongoose coercion of strings, booleans, and objects into telemetry primitives.
    cast(value) {
      if (!rule.valid(value)) throw new TypeError("Invalid telemetry primitive.");
      return value;
    },
    validate: (value) => (rule.nullable && value === null) || rule.valid(value),
  }]));
}

const invocationSchema = new mongoose.Schema(schemaFields(AI_INVOCATION_FIELDS), {
  _id: false,
  id: false,
  strict: "throw",
});

const operationFields = schemaFields(AI_OPERATION_FIELDS);
operationFields._id.default = randomUUID;
const operationSchema = new mongoose.Schema({
  ...operationFields,
  invocations: {
    type: [invocationSchema],
    default: () => [],
    required: true,
    set(value) {
      if (!Array.isArray(value)) throw new TypeError("Invalid telemetry invocation list.");
      return value;
    },
    validate: {
      validator() {
        return isAIOperationSnapshot(this.toObject({ transform: false, minimize: false }));
      },
      message: "Invalid telemetry operation snapshot.",
    },
  },
}, {
  collection: "ai_operations",
  autoCreate: false,
  autoIndex: false,
  versionKey: false,
  strict: "throw",
  id: false,
});

export default mongoose.model("AIOperation", operationSchema);
