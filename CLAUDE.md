# CLAUDE.md — 声で受付

## これは何か
声で電話の用件（新規予約・変更・キャンセル・伝言の4種類）を受け付け、AIが聞き取って受付票にまとめる試作。趣味の作品（yannsi/koe-de-uketsuke、GitHub Pages で公開）。
声のAIは Gemini Live API（無料枠）。将来は入口を電話に差し替える想定なので、聞き取り・受付票の部分は使い回せるように作る。

## 構成
- `index.html` … 画面。1ファイルで完結（HTML・CSS・JS）。GitHub Pages で配信
  - `@google/genai@3.9.0` を jsDelivr から読み込み、`ai.live.connect` で Gemini とつなぐ
  - 受付係の指示文（`makeInstructions`）と受付票の道具（`TOOLS`：uketsuke_kiroku／yoyaku_henkou／yoyaku_cancel／dengon）もここ
  - 受付票の見た目・LINE用の文章は `KINDS`（種類ごとに label・色・rows・text）で決める
  - 受付票は localStorage（キー `koe-uketsukehyo`）に `{id, no, at, kind, a}` の配列で残す。そのスマホのそのブラウザだけ。消すボタンは2回押しで実行
  - マイクは AudioWorklet で 16bit PCM にして 0.1 秒ずつ送る。返ってくる声は 24kHz の 16bit PCM を再生
  - 受付の声が流れている間と、その後0.15秒はマイクの音を送らない（スピーカーの声をマイクが拾い、受付が自分で話を止めて「途中で聞こえなくなる」のを防ぐ）。送らない間も直前0.3秒ぶんは取っておき、送り始めるときに先頭に付ける（話し始めが欠けて聞き取りの精度が落ちたため）。受付が話している途中で割り込むことはできない
  - 話し始めの感度はふつう（「低」にしたら精度が落ちたので戻した）。話し終わりの判定は感度「低」、黙ってから `MATSU_BYOU`（1.5秒）待ってから受付が話す（ゆっくり話すと待ちきれなかったため）。指示文でも、話がとちゅうなら「はい」とだけ言って待たせる
- `worker/src/index.js` … Cloudflare Worker。`POST /session` で Gemini の一時キー（v1alpha の auth_tokens、1回だけ・10分まで）を作って返す。モデル名と声もここから渡す
- `worker/wrangler.toml` … 送信元の制限、モデル、声

## 決まりごと
- 本物の APIキー・合言葉は Worker の secret にだけ置く。`index.html` やリポジトリに書かない
- 試作中は架空のデータだけで試す（無料枠は送った内容が Google の改善に使われる）
- 文字は大きく、操作はボタン一つ。高齢の方でも使えることを優先する
- 日本語フォントは BIZ UDPGothic
- 人の名前は漢字にせず全角カタカナで受付票に書く（漢字の聞き間違い対策。以前の「読み→漢字」の一覧はやめた）。受付票では利用者名を大きく表示する
- 受付票の項目を変えるときは `TOOLS` の該当する道具と、`KINDS` の rows・text を両方直す。種類を増やすときも同じ2か所に足す
- 指示文では、AIは予約の有無を確かめられないこと（「たんとうの ものが かくにんします」）、命にかかわりそうな話は119番を案内すること、電話番号は必ず数字を区切って復唱することを守る
- AIに声で言わせる決まり文句は、指示文の中でひらがなで書く（漢字だと読み間違える。例：承りました→しょうたりました）
- AIが読み間違えた言葉は、指示文の「声に出すときの言いかえ」に1行足す（例：続柄→つきがら と読んだので「ごかんけい」と言わせる）
- SDK の一時キー対応は v1alpha（`httpOptions: { apiVersion: "v1alpha" }`）。Worker の auth_tokens も v1alpha にそろえる

## 点検
- `node --check worker/src/index.js`（ESM なので .mjs にコピーして）
- 画面はスマホ幅（390px 前後）で崩れないか見る
- 動作確認用に `window.__koe.onMessage(...)` で Gemini からのメッセージをまねて流せる
