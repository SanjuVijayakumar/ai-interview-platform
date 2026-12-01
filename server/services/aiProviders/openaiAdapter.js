import { finishSDKCancellation, finishSDKFailure, inspectObservedResponse, observeSDKStatus } from "../aiTelemetry/aiProviderTelemetry.js";
import { AIProviderError, callerCancelledError as baseCallerCancelledError, invalidProviderOutput, logProviderFailure, normalizeProviderError } from "./normalizeProviderError.js";

function callerCancelledError(options = {}) {
  return baseCallerCancelledError({ provider: "openai", ...options });
}

function inspectResponse(response, model) {
  const output = Array.isArray(response?.output) ? response.output : [];
  const refused = output.some((item) => item.type === "message" &&
    item.content?.some((part) => part.type === "refusal"));
  const incomplete = response?.status === "incomplete" || Boolean(response?.incomplete_details);
  if (refused || incomplete) {
    return { text: "", model, provider: "openai", refused, incomplete };
  }

  const text = typeof response?.output_text === "string" ? response.output_text.trim() : "";
  if (!text) throw invalidProviderOutput("invalid_output");
  try { JSON.parse(text); } catch { throw invalidProviderOutput("invalid_output"); }
  return { text, model, provider: "openai", refused: false, incomplete: false };
}

export async function createAIAdapter({ apiKey, model, timeoutMs, client: injectedClient } = {}) {
  if (!apiKey || !model) throw invalidProviderOutput("configuration");
  let client = injectedClient;
  if (!client) {
    try {
      const { default: OpenAI } = await import("openai");
      client = new OpenAI({ apiKey, timeout: timeoutMs });
    } catch {
      throw new AIProviderError("provider_unavailable");
    }
  }

  return {
    async generate({ systemInstruction, userPrompt, responseSchema, maxOutputTokens, timeoutMs: requestTimeoutMs, signal, correlationId, telemetry, batchOrdinal } = {}) {
      const requestTimeout = requestTimeoutMs ?? timeoutMs;
      if (signal?.aborted) {
        throw callerCancelledError({ correlationId, attempt: 1, maxAttempts: 1, timeoutMs: requestTimeout, model });
      }
      let response;
      let finish;
      let sdkStatus;
      try {
        const requestOptions = {};
        if (requestTimeout) requestOptions.timeout = requestTimeout;
        if (signal) requestOptions.signal = signal;
        finish = telemetry?.startInvocation({ batchOrdinal, applicationRetryOrdinal: 0 });
        const dispatched = client.responses.create({
          model,
          input: [
            { role: "system", content: systemInstruction },
            { role: "user", content: userPrompt },
          ],
          text: {
            format: {
              type: "json_schema",
              name: "structured_response",
              strict: true,
              schema: responseSchema,
            },
          },
          max_output_tokens: maxOutputTokens,
        }, Object.keys(requestOptions).length ? requestOptions : undefined);
        if (finish) sdkStatus = observeSDKStatus(dispatched);
        response = await dispatched;
      } catch (error) {
        if (signal?.aborted) {
          finishSDKCancellation(finish, error, sdkStatus?.());
          throw callerCancelledError({ correlationId, attempt: 1, maxAttempts: 1, timeoutMs: requestTimeout, model });
        }
        const normalized = normalizeProviderError(error, { timeoutMs: requestTimeout, provider: "openai", model });
        finishSDKFailure(finish, normalized.code, normalized.diagnostics?.httpStatus ?? sdkStatus?.(), false);
        normalized.diagnostics = {
          ...normalized.diagnostics,
          ...(correlationId ? { correlationId } : {}),
          attempt: 1,
          maxAttempts: 1,
          willRetry: false,
        };
        logProviderFailure(normalized.diagnostics);
        throw normalized;
      }
      return inspectObservedResponse(finish, "openai", response, sdkStatus?.(), () => inspectResponse(response, model));
    },
  };
}

export { inspectResponse as inspectOpenAIResponse };
