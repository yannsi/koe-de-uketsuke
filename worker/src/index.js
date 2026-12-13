// 声で受付 — 鍵を作る係（Cloudflare Worker）／Gemini 版
//
// POST /session … Gemini に「1回だけ・短い時間だけ使える一時キー」を作ってもらい、それを返す。
// POST /seiri   … 会話の文字起こしから受付票を作る（文字のモデル）。AIの受付が途中で切れたときと、聞くだけ版で使う。
// POST /mojiokoshi … 聞くだけ版の録音を文字にして、話し手を「職員」「相手」に分ける。
// 本物の APIキー（GEMINI_API_KEY）はここから外に出ません。
// 受付係の話し方（指示文）と受付票の項目は index.html 側にあります。

function json(data, status, headers) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", ...headers },
  });
}

// ---- /session：Live API 用の一時キー ----
async function session(request, env, cors) {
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

// ---- Gemini（文字のモデル）を呼ぶ。モデルはカンマ区切りで並べ、うまくいかなければ次を試す ----
function modelList(text) {
  return (text || "gemini-3.8-flash,gemini-3.7-flash").split(",").map((s) => s.trim()).filter(Boolean);
}
async function generate(env, models, body) {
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
    if (r.ok) return { res, model };
    last = `${model}: ${res?.error?.message || `HTTP ${r.status}`}`;
  }
  return { error: last };
}

// ---- /seiri：会話の文字起こしから受付票を作る ----
const SEIRI_MAX_KAIWA = 20000; // 文字起こしの長さの上限（15分の会話なら十分）
const SEIRI_MAX_SHIJI = 40000; // 受付係の指示文（参考）の長さの上限

// 「書くことがない」ときに呼ぶ道具（あいさつだけで切れた、など）
const NASHI = {
  name: "kiroku_nashi",
  description: "会話の中に、受付票に書けるだけの用件がないときに呼ぶ（あいさつだけ、話が始まる前に切れた、など）。",
  parameters: { type: "OBJECT", properties: { riyuu: { type: "STRING", description: "書けなかった理由を短く" } } },
};

// mode：「kikitori」＝職員が電話に出た会話（スピーカーで相手の声も入っている）
//       「jibun」＝職員が電話に出たときの、職員の声だけ（言い返した内容から書く）
//       それ以外＝AIの受付が途中で切れたもの
function seiriShiji(today, shiji, mode) {
  const hajime = mode === "kikitori"
    ? `事業所の職員が電話を受けた会話を録音して、文字にしました。話し手は「職員」と「相手」です（声で分けたので、ときどき入れ替わっていることがある）。会話の文字起こしを読んで、受付票を書いてください。`
    : mode === "jibun"
    ? `事業所の職員が電話を受けたときの、職員の声だけを録音して文字にしました。相手の声はほとんど入っていません。職員は、相手の答えを声に出して言い返したり、最後にまとめて読み上げたりしています。職員が言い返した内容を、相手の答えとして受付票を書いてください。`
    : `声の受付係（AI）と電話の相手の会話が、受付票を書く前に途中で終わってしまいました。会話の文字起こしを読んで、受付票を書いてください。`;
  const kakunin = mode === "kikitori"
    ? `- 職員が言い返して確かめたことは、確かめたほうを使う。職員が答えたこと（料金・決まりなど）は受付票の項目ではないので、要るときだけ memo に短く書く。分からないところ・聞き取れなかったところは memo に短く書く。`
    : mode === "jibun"
    ? `- 職員が質問しただけで、答えを言い返していない項目は、推測で埋めずに空にする。そのような項目は memo に短く書く（例：帰りの迎えの時間は言い返しがなく不明）。最後のまとめの読み上げがあれば、それをいちばん信じる。職員が答えたこと（料金・決まりなど）は、要るときだけ memo に短く書く。`
    : `- 受付係はまだ最後の読み上げ（確認）をしていない。分からないところ・確かめられていないところは memo に短く書く（例：電話番号は聞きとれず、日にちの確認前に切れた）。`;
  return `あなたは、訪問介護の事業所の受付票を書く係です。
${hajime}

## 決まり
- 今日は ${today} です。「あした」「来週の火曜」などは、今日から数えて日付にする。
- 会話に出てきたことだけを書く。会話に出てこないことは、推測で埋めずに空にする（説明に「聞けなかった」と書く決まりの項目は「聞けなかった」）。
- 文字起こしには聞き間違いがある。おかしな言葉は、会話の流れから自然な言葉に直してよいが、自信がなければそのまま書く。
- 人の名前は全角カタカナで書く。
- 相手が言いなおしたときは、あとで言った方を使う。
- 用件に合う道具を呼ぶ。予約が2件以上あれば1件ずつ呼ぶ。用件が分かれていれば、それぞれの道具を呼ぶ。
- 用件がはっきりしないときは dengon（伝言）に、分かったことをまとめる。
- 受付票に書けるだけの用件がまったくないときだけ kiroku_nashi を呼ぶ。
${kakunin}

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
  const mode = ["kikitori", "jibun"].includes(data.mode) ? data.mode : "";

  const body = {
    systemInstruction: { parts: [{ text: seiriShiji(today, shiji, mode) }] },
    contents: [{ role: "user", parts: [{ text: `## 会話の文字起こし\n${kaiwa}` }] }],
    tools: [{ functionDeclarations: [...tools, NASHI] }],
    toolConfig: { functionCallingConfig: { mode: "ANY" } }, // かならず道具を呼ばせる
    generationConfig: { temperature: 0.2 },
  };

  const { res, model, error } = await generate(env, modelList(env.SEIRI_MODEL), body);
  if (error) return json({ error: "会話から受付票を作れませんでした", detail: error }, 502, cors);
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

// ---- /mojiokoshi：録音（聞くだけ版）を文字にして、話し手を「職員」「相手」に分ける ----
// 録音は Worker の中で中身を読まずに、そのまま Gemini のファイル置き場（Files API）へ流す
// （Worker の計算時間を使わないため）。文字にしたら、すぐ消す。
const ROKUON_MAX_BYTES = 20 * 1024 * 1024; // 録音の大きさの上限（15分なら数MB）
// hoshiki：「jibun」＝職員の声だけ（電話を耳に当てて話している）。それ以外＝スピーカーで両方の声
const mojiokoshiShiji = (hoshiki) => `訪問介護の事業所で、職員が電話を受けている録音です。${hoshiki === "jibun"
  ? `職員は電話を耳に当てて話しているので、入っているのはほとんど職員の声だけです。電話の相手の声は入っていないか、とても小さいです。

- 職員の言葉を、聞こえたとおりに、はじめから終わりまで文字にする。要約しない。言いよどみ（えー、あのー）は省いてよい。
- 職員の言葉は who を「職員」にする。相手の声がかすかに聞こえて、はっきり聞き取れたところだけ「相手」として入れてよい。聞き取れない相手の声は書かない。
- 職員が言い返した名前・日にち・時間・病院の名前・住所・電話番号は、とくに正確に書く。`
  : `電話はスピーカーにしてあり、電話の相手の声と、職員の声の両方が入っています。

- 聞こえたとおりに、はじめから終わりまで文字にする。要約しない。言いよどみ（えー、あのー）は省いてよい。
- 話し手を「職員」と「相手」に分ける。職員は事業所の名前を名乗ったり、用件を聞いたり、言い返して確かめたりする側。相手は電話をかけてきた人（利用者、家族、ケアマネ、病院など）。
- 話し手が変わるごとに1つに分ける。`}
- 人の名前は全角カタカナで書く。数字（日にち、時間、電話番号）は数字で書く。
- 聞き取れないところは「（聞き取れず）」と書く。推測で言葉を足さない。
- 会話がなければ、kaiwa は空にする。`;

async function filesFetch(env, url, init = {}) {
  return fetch(url, { ...init, headers: { "x-goog-api-key": env.GEMINI_API_KEY, ...(init.headers || {}) } });
}

async function mojiokoshi(request, env, cors) {
  const hoshiki = new URL(request.url).searchParams.get("hoshiki") === "jibun" ? "jibun" : "";
  const mimeType = (request.headers.get("Content-Type") || "").split(";")[0].trim();
  const len = Number(request.headers.get("Content-Length") || 0);
  if (!/^audio\/[a-z0-9.+-]+$/.test(mimeType) || !request.body) {
    return json({ error: "録音が送られていません" }, 400, cors);
  }
  if (!len || len > ROKUON_MAX_BYTES) {
    return json({ error: "録音が長すぎるか、大きさが分かりません" }, 413, cors);
  }

  const base = "https://generativelanguage.googleapis.com";
  // 1. ファイル置き場に「これから送ります」と伝える
  const start = await filesFetch(env, `${base}/upload/v1beta/files`, {
    method: "POST",
    headers: {
      "X-Goog-Upload-Protocol": "resumable",
      "X-Goog-Upload-Command": "start",
      "X-Goog-Upload-Header-Content-Length": String(len),
      "X-Goog-Upload-Header-Content-Type": mimeType,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ file: { display_name: "koe-kikitori" } }),
  });
  const uploadUrl = start.headers.get("x-goog-upload-url");
  if (!start.ok || !uploadUrl) {
    const e = await start.json().catch(() => ({}));
    return json({ error: "録音を送れませんでした", detail: e?.error?.message || `HTTP ${start.status}` }, 502, cors);
  }

  // 2. 録音を、中身を読まずにそのまま流す
  const { readable, writable } = new FixedLengthStream(len);
  request.body.pipeTo(writable).catch(() => {});
  const up = await fetch(uploadUrl, {
    method: "POST",
    headers: { "X-Goog-Upload-Offset": "0", "X-Goog-Upload-Command": "upload, finalize" },
    body: readable,
  });
  const upRes = await up.json().catch(() => ({}));
  let file = upRes?.file;
  if (!up.ok || !file?.uri) {
    return json({ error: "録音を送れませんでした", detail: upRes?.error?.message || `HTTP ${up.status}` }, 502, cors);
  }

  try {
    // 3. 使えるようになるまで少し待つ（音声はたいていすぐ使える）
    for (let i = 0; i < 10 && file.state === "PROCESSING"; i++) {
      await new Promise((r) => setTimeout(r, 1000));
      const g = await filesFetch(env, `${base}/v1beta/${file.name}`);
      file = (await g.json().catch(() => null)) || file;
    }
    if (file.state === "FAILED") return json({ error: "録音を読めませんでした" }, 502, cors);

    // 4. 文字にする（話し手つきの一覧で返させる）
    const body = {
      systemInstruction: { parts: [{ text: mojiokoshiShiji(hoshiki) }] },
      contents: [{
        role: "user",
        parts: [
          { fileData: { fileUri: file.uri, mimeType: file.mimeType || mimeType } },
          { text: "この録音を文字にしてください。" },
        ],
      }],
      generationConfig: {
        temperature: 0,
        responseMimeType: "application/json",
        responseSchema: {
          type: "OBJECT",
          properties: {
            kaiwa: {
              type: "ARRAY",
              items: {
                type: "OBJECT",
                properties: {
                  who: { type: "STRING", enum: ["職員", "相手"] },
                  text: { type: "STRING" },
                },
                required: ["who", "text"],
              },
            },
          },
          required: ["kaiwa"],
        },
      },
    };
    const { res, model, error } = await generate(env, modelList(env.MOJIOKOSHI_MODEL || env.SEIRI_MODEL), body);
    if (error) return json({ error: "録音を文字にできませんでした", detail: error }, 502, cors);
    const text = (res?.candidates?.[0]?.content?.parts || []).map((p) => p.text || "").join("");
    let kaiwa = [];
    try { kaiwa = JSON.parse(text).kaiwa || []; } catch {}
    kaiwa = kaiwa
      .filter((t) => t && typeof t.text === "string" && t.text.trim())
      .map((t) => ({ who: t.who === "職員" ? "職員" : "相手", text: t.text.trim() }));
    return json({ kaiwa, model }, 200, cors);
  } finally {
    // 5. 録音は残さない（置き場から消す）
    await filesFetch(env, `${base}/v1beta/${file.name}`, { method: "DELETE" }).catch(() => {});
  }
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
    const routes = { "/session": session, "/seiri": seiri, "/mojiokoshi": mojiokoshi };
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

    return route(request, env, cors);
  },
};
