# CLAUDE.md — 声で受付

## これは何か
声で予約の連絡を受け付け、AIが聞き取って受付票にまとめる試作。趣味の作品（yannsi/koe-de-uketsuke、GitHub Pages で公開）。
声のAIは Gemini Live API（無料枠）。将来は入口を電話に差し替える想定なので、聞き取り・受付票の部分は使い回せるように作る。

## 構成
- `index.html` … 画面。1ファイルで完結（HTML・CSS・JS）。GitHub Pages で配信
  - `@google/genai@3.9.0` を jsDelivr から読み込み、`ai.live.connect` で Gemini とつなぐ
  - 受付係の指示文（`makeInstructions`）と受付票の道具（`TOOL`）もここ
  - マイクは AudioWorklet で 16bit PCM にして 0.1 秒ずつ送る。返ってくる声は 24kHz の 16bit PCM を再生
- `worker/src/index.js` … Cloudflare Worker。`POST /session` で Gemini の一時キー（v1alpha の auth_tokens、1回だけ・10分まで）を作って返す。モデル名と声もここから渡す
- `worker/wrangler.toml` … 送信元の制限、モデル、声

## 決まりごと
- 本物の APIキー・合言葉は Worker の secret にだけ置く。`index.html` やリポジトリに書かない
- 試作中は架空のデータだけで試す（無料枠は送った内容が Google の改善に使われる）
- 文字は大きく、操作はボタン一つ。高齢の方でも使えることを優先する
- 日本語フォントは BIZ UDPGothic
- 名前の漢字の聞き間違い（例：神里→上里）は、`index.html` の `NAMAE_JISHO`（読み → 漢字）に足して直す。架空の名前・自分の名前だけを入れ、本物の利用者名は入れない
- 受付票の項目を変えるときは `TOOL` と `addCard()`・`cardText()` を両方直す
- SDK の一時キー対応は v1alpha（`httpOptions: { apiVersion: "v1alpha" }`）。Worker の auth_tokens も v1alpha にそろえる

## 点検
- `node --check worker/src/index.js`（ESM なので .mjs にコピーして）
- 画面はスマホ幅（390px 前後）で崩れないか見る
- 動作確認用に `window.__koe.onMessage(...)` で Gemini からのメッセージをまねて流せる
