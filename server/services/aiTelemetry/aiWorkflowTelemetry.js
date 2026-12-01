import { AI_INVOCATION_FIELDS, AI_OPERATION_FIELDS, approvedModelLabel } from "../../utils/aiTelemetryMetadata.js";

// The application supplies no recorder. Only explicit composition can admit operations.
export function startWorkflowTelemetry(recorder, operationType, trigger) {
  const operation = call(recorder, "start", { operationType, trigger }, "id");
  if (!operation) return undefined;
  let finalized = false;
  return {
    resolveProvider(provider, model) {
      if (finalized || !AI_INVOCATION_FIELDS.provider.valid(provider)) return;
      call(operation, "resolveProvider", {
        provider, configuredModel: approvedModelLabel(provider, model) === null ? null : model,
      });
    },
    startInvocation(metadata) {
      if (finalized) return undefined;
      const invocation = call(operation, "startInvocation", metadata, "ordinal");
      if (!invocation) return undefined;
      let finished = false;
      return (result) => {
        if (finished || finalized) return;
        finished = true;
        call(invocation, "finish", result);
      };
    },
    finalize(result) {
      if (finalized) return;
      finalized = true;
      call(operation, "finalize", result);
    },
  };
}

function call(target, method, metadata, disabledHandleField) {
  try {
    const result = target?.[method](metadata);
    if (typeof result?.then === "function") {
      Promise.resolve(result).catch(() => {});
      return undefined;
    }
    return disabledHandleField && result?.[disabledHandleField] === null ? undefined : result;
  } catch {
    return undefined;
  }
}

export function workflowErrorCategory(code, fallback = "internal_error") {
  return AI_OPERATION_FIELDS.errorCategory.valid(code) ? code : fallback;
}

export function observeWorkflowResponse(res, telemetry, outcome, { defer = false } = {}) {
  if (!telemetry) return;
  let finalized = false;
  let ready = !defer;
  let observed;
  let timer;
  function finalize(httpStatus, finished) {
    if (finalized || observed) return;
    observed = [httpStatus, finished];
    if (ready) write();
  }
  function write() {
    if (finalized) return;
    finalized = true;
    clearTimeout(timer);
    res.removeListener("finish", finish);
    res.removeListener("close", close);
    const [httpStatus, finished] = observed ?? [null, false];
    telemetry.finalize({ ...outcome(finished), httpStatus });
  }
  const finish = () => finalize(res.statusCode, true);
  const close = () => finalize(null, false);
  res.once("finish", finish);
  res.once("close", close);
  if (res.destroyed) close();
  return () => {
    ready = true;
    if (observed) write();
    else timer = setTimeout(write, 1000).unref();
  };
}
