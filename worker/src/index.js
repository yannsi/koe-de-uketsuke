// 声で受付 — 鍵を作る係（Cloudflare Worker）／Gemini 版
//
// POST /session … Gemini に「1回だけ・短い時間だけ使える一時キー」を作ってもらい、それを返す。
// POST /seiri   … 受付票ができないまま会話が終わったとき、会話の文字起こしから受付票を作る（文字のモデル）。
// 本物の APIキー（GEMINI_API_KEY）はここから外に出ません。
// 受付係の話し方（指示文）と受付票の項目は index.html 側にあります。

function json(data, status, headers) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", ...headers },
  });
}

// ---- /session：Live API 用の一時キー ----
async function session(env, cors) {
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
}

// ---- /seiri：会話の文字起こしから受付票を作る ----
const SEIRI_MAX_KAIWA = 20000; // 文字起こしの長さの上限（9分の会話なら十分）
const SEIRI_MAX_SHIJI = 40000; // 受付係の指示文（参考）の長さの上限

// 「書くことがない」ときに呼ぶ道具（あいさつだけで切れた、など）
const NASHI = {
  name: "kiroku_nashi",
  description: "会話の中に、受付票に書けるだけの用件がないときに呼ぶ（あいさつだけ、話が始まる前に切れた、など）。",
  parameters: { type: "OBJECT", properties: { riyuu: { type: "STRING", description: "書けなかった理由を短く" } } },
};

function seiriShiji(today, shiji) {
  return `あなたは、訪問介護の事業所の受付票を書く係です。
声の受付係（AI）と電話の相手の会話が、受付票を書く前に途中で終わってしまいました。会話の文字起こしを読んで、受付票を書いてください。

## 決まり
- 今日は ${today} です。「あした」「来週の火曜」などは、今日から数えて日付にする。
- 会話に出てきたことだけを書く。会話に出てこないことは、推測で埋めずに空にする（説明に「聞けなかった」と書く決まりの項目は「聞けなかった」）。
- 文字起こしには聞き間違いがある。おかしな言葉は、会話の流れから自然な言葉に直してよいが、自信がなければそのまま書く。
- 人の名前は全角カタカナで書く。
- 相手が言いなおしたときは、あとで言った方を使う。
- 用件に合う道具を呼ぶ。予約が2件以上あれば1件ずつ呼ぶ。用件が分かれていれば、それぞれの道具を呼ぶ。
- 用件がはっきりしないときは dengon（伝言）に、分かったことをまとめる。
- 受付票に書けるだけの用件がまったくないときだけ kiroku_nashi を呼ぶ。
- 受付係はまだ最後の読み上げ（確認）をしていない。分からないところ・確かめられていないところは memo に短く書く（例：電話番号は聞きとれず、日にちの確認前に切れた）。

## 参考：受付係が守っていた決まり（受付票の項目の選び方もここにある）
${shiji}`;
}

async function seiri(request, env, cors) {
  const data = await request.json().catch(() => null);
  const kaiwa = typeof data?.kaiwa === "string" ? data.kaiwa.trim() : "";
  const tools = Array.isArray(data?.tools) ? data.tools : null;
  if (!kaiwa || !tools || tools.length === 0 || tools.length > 10) {
    return json({ error: "会話か受付票の項目が送られていません" }, 400, cors);
  }
  if (kaiwa.length > SEIRI_MAX_KAIWA) {
    return json({ error: "会話が長すぎます" }, 413, cors);
  }
  const today = typeof data.today === "string" ? data.today.slice(0, 40) : "";
  const shiji = typeof data.shiji === "string" ? data.shiji.slice(0, SEIRI_MAX_SHIJI) : "";

  const body = {
    systemInstruction: { parts: [{ text: seiriShiji(today, shiji) }] },
    contents: [{ role: "user", parts: [{ text: `## 会話の文字起こし\n${kaiwa}` }] }],
    tools: [{ functionDeclarations: [...tools, NASHI] }],
    toolConfig: { functionCallingConfig: { mode: "ANY" } }, // かならず道具を呼ばせる
    generationConfig: { temperature: 0.2 },
  };

  // 使うモデル（カンマ区切りで、うまくいかなければ次を試す）
  const models = (env.SEIRI_MODEL || "gemini-3.8-flash,gemini-3.7-flash")
    .split(",").map((s) => s.trim()).filter(Boolean);
  let last = "";
  for (const model of models) {
    const r = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`,
      {
        method: "POST",
        headers: { "x-goog-api-key": env.GEMINI_API_KEY, "Content-Type": "application/json" },
        body: JSON.stringify(body),
      }
    );
    const res = await r.json().catch(() => ({}));
    if (!r.ok) {
      last = `${model}: ${res?.error?.message || `HTTP ${r.status}`}`;
      continue;
    }
    const parts = res?.candidates?.[0]?.content?.parts || [];
    const calls = parts
      .map((p) => p.functionCall)
      .filter((fc) => fc && fc.name)
      .map((fc) => ({ name: fc.name, args: fc.args || {} }));
    const nashi = calls.find((c) => c.name === NASHI.name);
    const hyou = calls.filter((c) => c.name !== NASHI.name);
    if (hyou.length) return json({ calls: hyou, model }, 200, cors);
    return json({ calls: [], nashi: nashi?.args?.riyuu || "書けることがありませんでした", model }, 200, cors);
  }
  return json({ error: "会話から受付票を作れませんでした", detail: last }, 502, cors);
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
    const routes = { "/session": session, "/seiri": seiri };
    const route = routes[url.pathname];
    if (!route || request.method !== "POST") {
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

    if (url.pathname === "/seiri") return seiri(request, env, cors);
    return session(env, cors);
  },
};
