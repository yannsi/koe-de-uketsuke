// 声で受付 — 鍵を作る係（Cloudflare Worker）／Gemini 版
//
// ブラウザから POST /session が来たら、Gemini に「1回だけ・短い時間だけ使える一時キー」を
// 作ってもらい、それを返すだけの係です。本物の APIキー（GEMINI_API_KEY）はここから外に出ません。
// 受付係の話し方（指示文）と受付票の項目は index.html 側にあります。

function json(data, status, headers) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", ...headers },
  });
}

export default {
  async fetch(request, env) {
    const origin = request.headers.get("Origin") || "";
    const allowed = (env.ALLOWED_ORIGINS || "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    const okOrigin = allowed.includes(origin);
    const cors = okOrigin
      ? {
          "Access-Control-Allow-Origin": origin,
          "Access-Control-Allow-Methods": "POST, OPTIONS",
          "Access-Control-Allow-Headers": "Content-Type, X-Aikotoba",
          Vary: "Origin",
        }
      : {};

    if (request.method === "OPTIONS") {
      return new Response(null, { status: okOrigin ? 204 : 403, headers: cors });
    }

    const url = new URL(request.url);
    if (url.pathname !== "/session" || request.method !== "POST") {
      return json({ error: "ここには何もありません" }, 404, cors);
    }
    if (!okOrigin) {
      return json({ error: "このページからは使えません（ALLOWED_ORIGINS を確認）" }, 403, cors);
    }
    if (env.AIKOTOBA && request.headers.get("X-Aikotoba") !== env.AIKOTOBA) {
      return json({ error: "合言葉がちがいます" }, 401, cors);
    }
    if (!env.GEMINI_API_KEY) {
      return json({ error: "GEMINI_API_KEY が設定されていません" }, 500, cors);
    }

    const now = Date.now();
    const body = {
      uses: 1, // 1回の会話にだけ使える
      expireTime: new Date(now + 10 * 60 * 1000).toISOString(), // 会話は最長10分
      newSessionExpireTime: new Date(now + 60 * 1000).toISOString(), // 1分以内に話しはじめないと無効
    };

    const r = await fetch("https://generativelanguage.googleapis.com/v1alpha/auth_tokens", {
      method: "POST",
      headers: { "x-goog-api-key": env.GEMINI_API_KEY, "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const data = await r.json().catch(() => ({}));
    if (!r.ok || !data.name) {
      return json(
        { error: "Geminiで一時キーを作れませんでした", detail: data?.error?.message || `HTTP ${r.status}` },
        502,
        cors
      );
    }
    return json(
      { token: data.name, model: env.MODEL || "gemini-3.8-live", voice: env.VOICE || "Kore" },
      200,
      cors
    );
  },
};
