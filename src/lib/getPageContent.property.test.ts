// @vitest-environment jsdom
import { AIMessage } from "@langchain/core/messages"
import { ChatOpenAI } from "@langchain/openai"
import fc from "fast-check"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { summarizeCurrentTab } from "~lib/summarize"

// getPageContent のプロパティベーステスト。getPageContent.test.ts と同じく、
// chrome.scripting.executeScript のモックが受け取った func をこのテストの document で
// 実行し、その戻り値を確かめる。
//
// DOM 環境は jsdom にすること。happy-dom 21 の :empty はテキストを含む要素にも一致するため、
// 本番の掃除セレクタ（*:empty を含む）だと本文ごと消えてしまう。

vi.mock("@plasmohq/storage", () => ({
  Storage: class {
    async get(key: string) {
      return { provider: "openai", model: "gpt-4o", apiKey: "dummy" }[key]
    }
  }
}))

type PageContent = { title: string; content: string }

let pageContent: PageContent

beforeEach(() => {
  vi.stubGlobal("chrome", {
    tabs: { query: vi.fn().mockResolvedValue([{ id: 1 }]) },
    scripting: {
      executeScript: vi.fn(async ({ func }: { func: () => PageContent }) => {
        pageContent = func()
        return [{ result: pageContent }]
      })
    }
  })
  vi.spyOn(ChatOpenAI.prototype, "_generate").mockImplementation(async () => {
    const text = JSON.stringify({ markdown: "# 要約" })
    return { generations: [{ text, message: new AIMessage(text) }] }
  })
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  document.title = ""
  document.body.innerHTML = ""
})

// 他の言語の PBT（proptest / Hypothesis / rapid）と揃えたケース数
const NUM_RUNS = 64

// getPageContent がタグ名で取り除く要素（*:empty と a の条件は別に扱う）
const REMOVED_TAGS = [
  "style",
  "script",
  "link",
  "meta",
  "iframe",
  "svg",
  "noscript",
  "form",
  "button",
  "input",
  "select",
  "aside",
  "nav",
  "header",
  "footer"
]
const KEPT_TAGS = ["div", "section", "span", "strong", "em"]
const VOID_TAGS = new Set(["link", "meta", "input"])

type TreeNode =
  | { kind: "text"; text: string }
  | { kind: "element"; tag: string; children: TreeNode[] }

// 空白（nbsp を含む）が多めのテキスト。空白だけのテキストや a を作りやすくする
const textArb = fc
  .string({
    unit: fc.constantFrom("a", "Z", "あ", " ", "\t", "\n", "\u00a0", "<", "&"),
    minLength: 1,
    maxLength: 6
  })
  .map((text): TreeNode => ({ kind: "text", text }))

// article（件数で結果が変わる）と a（中身で残るかが変わる）は単独で重みを付け、
// 64 件のうちに article 1 件・2 件以上や、残る a・消える a が十分に出るようにする
const tagArb = fc.oneof(
  { arbitrary: fc.constantFrom(...KEPT_TAGS), weight: 3 },
  { arbitrary: fc.constant("article"), weight: 2 },
  { arbitrary: fc.constant("a"), weight: 2 },
  { arbitrary: fc.constantFrom(...REMOVED_TAGS), weight: 2 }
)

const { node: nodeArb } = fc.letrec<{ node: TreeNode; element: TreeNode }>(
  (tie) => ({
    node: fc.oneof(
      { depthSize: "medium" },
      { arbitrary: textArb, weight: 1 },
      { arbitrary: tie("element"), weight: 1 }
    ),
    element: fc.record({
      kind: fc.constant("element" as const),
      tag: tagArb,
      children: fc.array(tie("node"), { maxLength: 4 })
    })
  })
)

// 実際のページに無い形を直す：void 要素は子を持たず、a の中に a は入れない
// （入れ子の a は出力を解析し直すときにパーサが組み替えてしまう）
function normalize(node: TreeNode, inAnchor = false): TreeNode {
  if (node.kind === "text") return node
  const tag = inAnchor && node.tag === "a" ? "span" : node.tag
  const children = VOID_TAGS.has(tag)
    ? []
    : node.children.map((c) => normalize(c, inAnchor || tag === "a"))
  return { kind: "element", tag, children }
}

function withoutArticles(node: TreeNode): TreeNode {
  if (node.kind === "text") return node
  return {
    kind: "element",
    tag: node.tag === "article" ? "div" : node.tag,
    children: node.children.map(withoutArticles)
  }
}

// body の子は 1 件以上にする。子が 1 件も無い body は *:empty に一致して body ごと
// 取り除かれ、getPageContent が doc.body.outerHTML で TypeError になる（既存の挙動で、
// このテストの対象外）
const anyBodyArb = fc.array(nodeArb, { minLength: 1, maxLength: 5 })

// 残る article がちょうど 1 件の body。anyBodyArb だけだと 64 件中 1 割ほどしか出ない
const oneArticleBodyArb = fc
  .tuple(
    fc.array(nodeArb, { maxLength: 3 }),
    fc.array(nodeArb, { minLength: 1, maxLength: 4 }),
    fc.array(nodeArb, { maxLength: 3 })
  )
  .map(([before, inner, after]): TreeNode[] => [
    ...before.map(withoutArticles),
    // body の直下で子を持つので、除去対象の中にも :empty にもならない
    { kind: "element", tag: "article", children: inner.map(withoutArticles) },
    ...after.map(withoutArticles)
  ])

const bodyArb = fc
  .oneof(
    { arbitrary: anyBodyArb, weight: 2 },
    { arbitrary: oneArticleBodyArb, weight: 1 }
  )
  .map((nodes) => nodes.map((n) => normalize(n)))

function build(nodes: TreeNode[], parent: Node, counter: { article: number }) {
  for (const node of nodes) {
    if (node.kind === "text") {
      parent.appendChild(document.createTextNode(node.text))
      continue
    }
    const el =
      node.tag === "svg"
        ? document.createElementNS("http://www.w3.org/2000/svg", "svg")
        : document.createElement(node.tag)
    if (node.tag === "article")
      el.setAttribute("data-article", String(counter.article++))
    if (node.tag === "a") el.setAttribute("href", "/link")
    // jsdom は document に入った script を実行するため、実行されない type にする
    if (node.tag === "script") el.setAttribute("type", "text/plain")
    build(node.children, el, counter)
    parent.appendChild(el)
  }
}

// 掃除の後に残るはずのものを、生成した木から求めるモデル

// 除去対象のタグと子を持たない要素（:empty）を除いたときのテキスト
function cleanedText(node: TreeNode): string {
  if (node.kind === "text") return node.text
  if (REMOVED_TAGS.includes(node.tag) || node.children.length === 0) return ""
  return node.children.map(cleanedText).join("")
}

function isRemoved(node: TreeNode & { kind: "element" }): boolean {
  return (
    REMOVED_TAGS.includes(node.tag) ||
    node.children.length === 0 ||
    (node.tag === "a" && cleanedText(node).trim() === "")
  )
}

type Expected = {
  articles: number[] // 残る article の data-article
  anchors: { region: number | null }[] // 残る a と、それを含む article
  texts: { region: number | null; text: string }[] // 残る空白以外のテキスト
}

function expectedOf(nodes: TreeNode[]): Expected {
  const expected: Expected = { articles: [], anchors: [], texts: [] }
  const counter = { article: 0 }
  const walk = (nodes: TreeNode[], removed: boolean, region: number | null) => {
    for (const node of nodes) {
      if (node.kind === "text") {
        if (!removed && node.text.trim() !== "")
          expected.texts.push({ region, text: node.text })
        continue
      }
      const gone = removed || isRemoved(node)
      let inner = region
      if (node.tag === "article") {
        const id = counter.article++
        if (!gone) expected.articles.push(id)
        inner = region ?? id
      }
      if (node.tag === "a" && !gone) expected.anchors.push({ region })
      walk(node.children, gone, inner)
    }
  }
  walk(nodes, false, null)
  return expected
}

async function run(nodes: TreeNode[], title = "") {
  document.title = title
  document.body.replaceChildren()
  build(nodes, document.body, { article: 0 })
  await summarizeCurrentTab()
  return pageContent
}

function parse(content: string) {
  return new DOMParser().parseFromString(content, "text/html")
}

// 残る article がちょうど 1 件なら、その article の中身だけが対象になる
function inRegion(expected: Expected) {
  const only = expected.articles.length === 1 ? expected.articles[0] : null
  return ({ region }: { region: number | null }) =>
    only === null || region === only
}

describe("getPageContent（プロパティ）", () => {
  it("結果に除去対象のタグが残らない", async () => {
    await fc.assert(
      fc.asyncProperty(bodyArb, async (nodes) => {
        const { content } = await run(nodes)
        expect(
          parse(content).querySelectorAll(REMOVED_TAGS.join(", "))
        ).toHaveLength(0)
      }),
      { numRuns: NUM_RUNS }
    )
  })

  it("除去対象の外にある空白以外のテキストは順序どおりに残る（:empty はテキストを含む要素に一致しない）", async () => {
    await fc.assert(
      fc.asyncProperty(bodyArb, async (nodes) => {
        const expected = expectedOf(nodes)
        const { content } = await run(nodes)
        const text = parse(content).body.textContent
        let from = 0
        for (const { text: t } of expected.texts.filter(inRegion(expected))) {
          const at = text.indexOf(t, from)
          expect(
            at,
            `"${t}" が "${text}" の ${from} 文字目以降に無い`
          ).toBeGreaterThanOrEqual(0)
          from = at + t.length
        }
      }),
      { numRuns: NUM_RUNS }
    )
  })

  it("article が 1 件だけ残るならその article、0 件・2 件以上なら body 全体を返す", async () => {
    await fc.assert(
      fc.asyncProperty(bodyArb, async (nodes) => {
        const { articles } = expectedOf(nodes)
        const { content } = await run(nodes)
        if (articles.length === 1) {
          expect(content).toMatch(
            /^<article data-article="\d+">[\s\S]*<\/article>$/
          )
          expect(
            parse(content).body.firstElementChild.getAttribute("data-article")
          ).toBe(String(articles[0]))
        } else {
          expect(content).toMatch(/^<body>[\s\S]*<\/body>$/)
        }
      }),
      { numRuns: NUM_RUNS }
    )
  })

  it("テキストを含まない a は取り除かれ、テキストを含む a は残る", async () => {
    await fc.assert(
      fc.asyncProperty(bodyArb, async (nodes) => {
        const expected = expectedOf(nodes)
        const { content } = await run(nodes)
        const anchors = [...parse(content).querySelectorAll("a")]
        for (const a of anchors) expect(a.textContent.trim()).not.toBe("")
        expect(anchors).toHaveLength(
          expected.anchors.filter(inRegion(expected)).length
        )
      }),
      { numRuns: NUM_RUNS }
    )
  })

  it("title は入力の document.title をそのまま返す", async () => {
    await fc.assert(
      fc.asyncProperty(bodyArb, fc.string(), async (nodes, title) => {
        const { title: result } = await run(nodes, title)
        expect(result).toBe(document.title)
      }),
      { numRuns: NUM_RUNS }
    )
  })

  it("元の document は書き換えない", async () => {
    await fc.assert(
      fc.asyncProperty(bodyArb, async (nodes) => {
        document.body.replaceChildren()
        build(nodes, document.body, { article: 0 })
        const before = document.documentElement.outerHTML
        await summarizeCurrentTab()
        expect(document.documentElement.outerHTML).toBe(before)
      }),
      { numRuns: NUM_RUNS }
    )
  })
})
