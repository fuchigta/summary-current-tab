# AGENTS.md

Plasmo の Chrome 拡張です。閾値・上限・除外の現状値と根拠は各設定ファイルとワークフローのコメントが正で、ここには要点だけを書きます。

## テスト

- 変更後は `pnpm exec vitest run --since-last-run` で影響するテストだけを回す（Vitest 5.1 の実験的機能。Git の ref と比べるなら `vitest run --changed <ref>`）。
- フラグの前に `--` を挟まない。pnpm は `--` をそのまま vitest に渡し、vitest はその後ろのフラグを黙って無視して全件を回す（`pnpm exec vitest run -- --since-last-run` でも同じ）。
- 終える前に `pnpm test` で全件を 1 回回す。
- テストは src/ の `*.test.ts`（fast-check の性質テストは `*.property.test.ts`）。既定の環境は node で、DOM を使うファイルは先頭の `// @vitest-environment jsdom` で jsdom にする。happy-dom にしない。happy-dom 21 の `:empty` はテキストを含む要素にも一致し、本番の掃除セレクタ（src/lib/summarize.ts）のテストがブラウザと食い違う。

## pnpm の版と依存ビルドの承認

- 版は package.json の `packageManager` が正で、ワークフローは version を書かずにこれを読む（両方に違う版を書くと pnpm/action-setup が落ちる）。`pnpm audit engines` は pnpm 12.24.0 で入ったので 12.24.0 以降に保つ。
- 手元の install は `pnpm install --frozen-lockfile`。pnpm 12 なら、版が違っても `packageManager` の版に自動で切り替わる。
- ビルドスクリプトの承認は pnpm-workspace.yaml の `allowBuilds`（範囲と根拠は同ファイルのコメント）。依存の更新で未承認のビルドが増えると install が ERR_PNPM_IGNORED_BUILDS で落ちる。承認するかはユーザーが決めるので、勝手に足したり `--config.strict-dep-builds=false` で緩めたりしない。
- `pnpm add` や pnpm の更新後は `git status` を見る。公開直後の版を入れると pnpm が minimumReleaseAge の除外を pnpm-workspace.yaml に黙って書き足すことがある。

## CI の分担

- Check（check.yml）は complexity（cccc と閾値の下げ忘れ検出）と test。test ジョブが `pnpm exec prettier --check .`・`pnpm exec tsc --noEmit`・`pnpm test`・`pnpm build` まで回す。prettier の対象外は .prettierignore（pnpm-lock.yaml）と .gitignore。tsc が作る `tsconfig.tsbuildinfo` は .gitignore 済み。

## 品質ゲート

いずれも実測値に合わせたラチェットで、改善して実測が下がったら閾値・上限も下げる。複雑度とミューテーションは下げ忘れを CI が落とす。重複（jscpd）の threshold は実測 0% に余裕を足した固定の歯止め（理由は jscpd.yml）で、下げ忘れ検出の対象にしていない。

- 複雑度: cccc（cccc.toml）。関数単位の実測最大値 +2 を閾値にしている。テストファイルは対象外。閾値が実測最大値 +2 を超えると `scripts/check-complexity-ratchet.mjs` が落ちる（手元では `cccc . > cccc.json && node scripts/check-complexity-ratchet.mjs cccc.json`）。
- 重複: jscpd（jscpd.yml・.jscpd.json）。行の重複率が threshold を超えたときだけ落ちる。手元では `npx --yes jscpd@5.4.3 .` のように .jscpd.json をそのまま使い、CLI の `--ignore` は渡さない（設定の ignore を置き換えて数値がずれる）。
- ミューテーション: `pnpm test:mutation`（stryker.config.mjs、対象は src/lib/summarize.ts と src/background.ts）の後に `node scripts/check-mutation.mjs` が見逃しを上限 `MAX_UNDETECTED` と比べ、上回っても下回っても落ちる（上限 = 実測を保つ）。等価ミュータントは上限を上げず `// Stryker disable` で除外する。
- 依存の engines: `pnpm audit engines`（audit.yml）。`pnpm audit deprecations` は意図的にゲートにしていない（理由は audit.yml）。

## 運用

- master への push で release.yml が日時タグの GitHub Release を作る。master に直接 push するとそのままリリースが出る。
- Dependabot（.github/dependabot.yml）は github-actions だけ。npm の依存更新はリポジトリ設定の security updates から来る。
- コミットは Conventional Commits 形式で要約を日本語にする慣習（Dependabot の `chore(deps):` / `build(deps):` は英語）。フックや CI での強制は無い。
