import fc from "fast-check"
import { describe, expect, it } from "vitest"

import { ResponseFormat } from "~lib/summarize"

// ResponseFormat（LLM の構造化出力を検証する zod スキーマ）のプロパティベーステスト

// 他の言語の PBT（proptest / Hypothesis / rapid）と揃えたケース数
const NUM_RUNS = 64

describe("ResponseFormat（プロパティ）", () => {
  it("任意の文字列 markdown をそのまま返す", () => {
    fc.assert(
      fc.property(fc.string({ unit: "binary" }), (markdown) => {
        expect(ResponseFormat.parse({ markdown })).toEqual({ markdown })
      }),
      { numRuns: NUM_RUNS }
    )
  })

  it("markdown が文字列でなければパースに失敗する", () => {
    fc.assert(
      fc.property(
        fc.anything().filter((v) => typeof v !== "string"),
        (markdown) => {
          const result = ResponseFormat.safeParse({ markdown })
          expect(result.success).toBe(false)
          expect(result.error?.issues[0].path).toEqual(["markdown"])
        }
      ),
      { numRuns: NUM_RUNS }
    )
  })
})
