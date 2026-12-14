# 声で受付（koe-de-uketsuke）

ボタンを押して話すと、AIが予約の内容（誰の・いつ・どこの病院・付き添いの有無など）や、サービスを新しく使いたい方の相談を聞き取り、受付票にまとめるページです。
声のAIには Google の **Gemini Live API（無料枠あり）** を使います。
将来、入口を「本物の電話」に差し替えることを見すえた試作です。

```
スマホのブラウザ（GitHub Pages の index.html）
   │ ① 一時キーをください（合言葉つき）
   ▼
Cloudflare Worker（worker/）── 本物の APIキーはここだけに置く
   │ ② Gemini に「1回だけ使える一時キー」を作ってもらう
   ▼
ブラウザ ⇄ Gemini Live API（声で直接やりとり）
   │ ③ 内容を確認できたら、AIが「受付票に書く」道具を呼ぶ
   ▼
画面に受付票が出る →「LINE用にコピー」
```

受付票ができる前に会話が終わったとき（時間切れ・接続切れなど）は、会話の文字起こしを Worker の `/seiri` に送り、文字のモデルに受付票を作ってもらいます。この受付票には「会話から作成・未確認」と出ます。

画面上の「聞くだけ」に切り替えると、AIは何も話しません。職員がふだんどおり電話に出て、別のスマホやパソコンでこのページを開いて「聞きはじめる」を押します。録り方は「自分の声だけ」（電話は耳に当てたまま。相手の答えを声に出して言い返すと、その内容から受付票を作る）と「スピーカーにする」（相手の声も録る）から選べます。電話が終わって「聞きおわる」を押すと、録音を Worker の `/mojiokoshi` で文字にして（話し手は「職員」「相手」）、受付票を作ります。この受付票には「電話の聞き取りから作成・要確認」と出ます。電話の間は「聞くことメモ」に、用件ごとの聞く項目と聞き方が出ます（押すとチェックが付きます）。「📋 事業所の番号・料金」を開くと、電話・FAX・事業所番号（コピーできる）、算定する加算、タクシー代（ツール集の料金表から）、保険外の付き添いの料金、支払い方法の決まりを見られます。

## 準備するもの

- Gemini の APIキー（Google AI Studio https://aistudio.google.com で「Get API key」→ 作成。無料枠のまま使える）
- Cloudflare のアカウント（Workers）
- Node.js（`npx wrangler` を使うため）

## 公開の手順

### 1. Worker を公開する

```bash
cd worker
npx wrangler login            # 初回だけ
npx wrangler deploy
npx wrangler secret put GEMINI_API_KEY   # AI Studio のキーを貼り付け
npx wrangler secret put AIKOTOBA         # すきな合言葉
```

公開されたアドレス（例：`https://koe-de-uketsuke.＜あなたのサブドメイン＞.workers.dev`）をメモします。

### 2. ページの設定を書き換える

`index.html` の上のほうにある `WORKER_URL` を、1 のアドレス＋`/session` に書き換えます。
（今は `okc-kamisato` のサブドメインを仮に入れてあります。違っていたら直す）

### 3. GitHub Pages で公開する

1. GitHub にリポジトリ `yannsi/koe-de-uketsuke` を作って push
2. Settings → Pages → Branch を `main` / `/(root)` にして保存
3. `https://yannsi.github.io/koe-de-uketsuke/` を開く

### 4. 試す

1. スマホでページを開き、「設定」に合言葉を入れて保存
2. 「話しはじめる」を押してマイクを許可
3. 受付が先にあいさつするので、予約の内容を話す
4. 内容の読み上げに「はい」と答えると、受付票が出る

受付の声を自分のマイクが拾ってしまうときは、イヤホンを使うと安定します。

## 手元で試すとき

```bash
cd worker
cp .dev.vars.example .dev.vars   # 中身を書き換える
npx wrangler dev                 # http://localhost:8787
# 別のターミナルで（リポジトリの一番上で）
python -m http.server 8000       # http://localhost:8000 を開く
```

このときは `WORKER_URL` を `http://localhost:8787/session` にします。

## うまくいかないとき

| 画面の表示 | 見るところ |
|---|---|
| 合言葉を「設定」に入れてください | 「設定」に Worker と同じ合言葉を入れる |
| このページからは使えません | `wrangler.toml` の `ALLOWED_ORIGINS` に開いているページのアドレスがあるか |
| Geminiで一時キーを作れませんでした | `GEMINI_API_KEY` が正しいか |
| つながりませんでした（…） | モデル名。`wrangler.toml` の `MODEL` を `gemini-3.8-live` に変えて `npx wrangler deploy` |

## 変えたいとき

| 変えたいこと | 場所 |
|---|---|
| 受付の話し方・聞く項目 | `index.html` の `makeInstructions()` |
| 受付票の項目 | `index.html` の `TOOL` と `addCard()`・`cardText()` |
| 声・モデル | `worker/wrangler.toml` の `VOICE`・`MODEL` |
| 会話から受付票を作るモデル | `worker/wrangler.toml` の `SEIRI_MODEL` |
| 1回の会話の上限時間 | `index.html` の `MAX_MINUTES` |

## 気をつけること

- 試作中は**架空の名前・情報だけ**で試す。無料枠では、送った声や内容が Google のサービス改善に使われる
- 本物の APIキーは `index.html` に絶対に書かない（Worker の secret にだけ置く）
- 無料枠には回数などの上限がある。Live API のモデルはプレビュー扱いのものもあり、仕様が変わることがある
- Gemini の SDK は `@google/genai@3.9.0` を CDN（jsDelivr）から読み込んでいる
