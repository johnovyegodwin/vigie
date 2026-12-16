// Shared Gemini client for every VIGIE agent that writes text.
// Speed matters in an emergency: one quick try on the main model, then straight to a lighter
// model (with one retry) if the main one is overloaded or slow. Callers validate the JSON and
// always have a non-LLM fallback, so Gemini can never take the system down.
export type GeminiOpts = {
  apiKey?: string;
  model?: string;
  fetcher?: typeof fetch;
  retryDelayMs?: number;
  timeoutMs?: number;
};

export class GeminiUnavailable extends Error {}

export async function geminiJson<T>(prompt: string, validate: (parsed: unknown, model: string) => T, opts: GeminiOpts = {}): Promise<{ value: T; model: string }> {
  const apiKey = opts.apiKey ?? process.env.GEMINI_API_KEY;
  if (!apiKey) throw new GeminiUnavailable("GEMINI_API_KEY not set");
  const models = [opts.model ?? process.env.GEMINI_MODEL ?? "gemini-3.8-flash", process.env.GEMINI_FALLBACK_MODEL ?? "gemini-3.5-flash-lite"];
  const doFetch = opts.fetcher ?? fetch;

  const call = async (model: string) => {
    const res = await doFetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
      body: JSON.stringify({ contents: [{ role: "user", parts: [{ text: prompt }] }], generationConfig: { responseMimeType: "application/json" } }),
      signal: AbortSignal.timeout(opts.timeoutMs ?? 12000),
    });
    if (!res.ok) {
      let msg = "";
      try { msg = (await res.json())?.error?.message ?? ""; } catch { /* not JSON */ }
      throw Object.assign(new Error(`${model} HTTP ${res.status}${msg ? `: ${msg.split(".")[0]}` : ""}`), { status: res.status });
    }
    const json = await res.json();
    const text: string = json?.candidates?.[0]?.content?.parts?.map((p: { text?: string }) => p.text ?? "").join("") ?? "";
    return { value: validate(JSON.parse(text.replace(/^```(json)?|```$/g, "").trim()), model), model };
  };

  const plan: [string, number][] = [[models[0], 1], [models[1], 2]];
  const errors: string[] = [];
  for (const [model, attempts] of plan) {
    for (let attempt = 0; attempt < attempts; attempt++) {
      try {
        return await call(model);
      } catch (e) {
        errors.push((e as Error).message);
        const status = (e as { status?: number }).status;
        if (status !== 503 && status !== 429) break;
        if (attempt < attempts - 1) await new Promise((r) => setTimeout(r, opts.retryDelayMs ?? 1000));
      }
    }
  }
  throw new GeminiUnavailable(errors[errors.length - 1] ?? "unknown error");
}
