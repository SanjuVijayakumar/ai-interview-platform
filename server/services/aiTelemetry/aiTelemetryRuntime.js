import { createAIOperationRecorder } from "./aiTelemetryRecorder.js";
import { createAIOperationRepository } from "./aiTelemetryRepository.js";

export function createTelemetryRecorder({
  connection, env = process.env, emitDiagnostic = (entry) => console.warn(entry),
} = {}) {
  if (env.AI_TELEMETRY_ENABLED !== "true") return undefined;
  return createAIOperationRecorder({
    repository: createAIOperationRepository({ enabled: true, connection }),
    emitDiagnostic,
  });
}
