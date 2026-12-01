import { AI_INVOCATION_FIELDS } from "../../utils/aiTelemetryMetadata.js";

const fields = {
  gemini: ["promptTokenCount", "candidatesTokenCount", "totalTokenCount"],
  openai: ["input_tokens", "output_tokens", "total_tokens"],
  groq: ["prompt_tokens", "completion_tokens", "total_tokens"],
};

function numericField(field, value) {
  return AI_INVOCATION_FIELDS[field].valid(value) ? value : null;
}

export function observeSDKStatus(promise) {
  let status = null;
  try {
    if (typeof promise?.asResponse === "function") {
      // OpenAI's API promise exposes the same HTTP response before body parsing.
      void Promise.resolve(promise.asResponse()).then((response) => {
        status = numericField("upstreamHttpStatus", response?.status);
      }).catch(() => {});
    }
  } catch { /* The normal SDK promise remains the source of the business result. */ }
  return () => status;
}

export function finishSDKCancellation(finish, error, status = null) {
  if (!finish) return;
  try {
    status ??= error?.status ?? error?.statusCode ?? error?.response?.status;
  } catch { /* The SDK may have aborted without usable HTTP metadata. */ }
  finishSDKFailure(finish, null, status, true);
}

export function finishSDKFailure(finish, category, status, cancelled) {
  finish?.({
    outcome: cancelled ? "cancelled" : "failed",
    errorCategory: cancelled ? null : category,
    upstreamHttpStatus: numericField("upstreamHttpStatus", status),
  });
}

export function inspectObservedResponse(finish, provider, response, status, inspect) {
  if (!finish) return inspect();
  let usage = {};
  try {
    const [input, output, total] = fields[provider];
    const reported = provider === "gemini" ? response?.usageMetadata : response?.usage;
    usage = {
      upstreamHttpStatus: numericField("upstreamHttpStatus", status),
      inputTokens: numericField("inputTokens", reported?.[input]),
      outputTokens: numericField("outputTokens", reported?.[output]),
      totalTokens: numericField("totalTokens", reported?.[total]),
    };
  } catch { /* Optional SDK metadata must not affect response handling. */ }
  try {
    const result = inspect();
    const category = result.incomplete ? "incomplete_output" : result.refused ? "refused" : null;
    finish({ ...usage, outcome: category ? "failed" : "succeeded", errorCategory: category });
    return result;
  } catch (error) {
    finish({ ...usage, outcome: "failed", errorCategory: "invalid_output" });
    throw error;
  }
}
