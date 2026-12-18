// Siki site plugin for Talk (talk.jp).
//
// Board and thread pages are Next.js pages; their data is read from the embedded
// <script id="__NEXT_DATA__"> JSON. Posting is not supported.
//
//   https://talk.jp/boards/<board>                      → board
//   https://talk.jp/boards/<board>/<key>[/<n>|/<a>-<b>] → thread (post n, or the first of a range)
//   https://classic.talk-platform.com/<board>[/<key>…]  → the same board or thread on talk.jp

// Only types come from the SDK, so the bundle holds this file's code alone.
import type { BoardInfo, BoardRef, Post, SiteContext, SitePlugin, SiteRef, ThreadPage, ThreadRef, ThreadRow } from '@romtenma/siki-site-plugin-sdk'

const HOST = 'talk.jp'
const CLASSIC_HOST = 'classic.talk-platform.com'
const ORIGIN = `https://${HOST}`

type Settings = { default_name?: string | null }
type ThreadSummary = {
  title: string
  timestamp: number
  comment_count: number
  image?: string | null
  display_updated_at?: number | null
}
type Board = { name?: string, settings?: Settings | null, threads?: ThreadSummary[] }
type Writer = { id?: string | null, name?: string | null, trip?: string | null }
type Comment = { number: number, body: string | null, timestamp: number | null, writer?: Writer | null }
type ThreadData = { title: string, archived?: boolean, comments: Comment[] }

export const boardUrl = (board: string) => `${ORIGIN}/boards/${board}`
export const threadUrl = (board: string, threadkey: string) => `${ORIGIN}/boards/${board}/${threadkey}`

/** Turns plain text into dat HTML: escaped, with line breaks as <br>. */
export function textToHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\r?\n/g, '<br>')
}

/** Reads the page data that Next.js embeds in the HTML. */
export function nextData<T>(html: string, key: 'boardThreads' | 'threadData'): T {
  const json = html.match(/<script id="__NEXT_DATA__" type="application\/json">([\s\S]*?)<\/script>/)?.[1]
  const data = json ? JSON.parse(json)?.props?.pageProps?.[key]?.data : undefined
  if (!data) throw new Error(`no ${key} in the page`)
  return data as T
}

async function page(ctx: SiteContext, url: string): Promise<string> {
  const res = await ctx.fetch(url)
  if (res.status === 404) throw ctx.errors.notFound(`${url} was not found`)
  if (res.status !== 200) throw new Error(`HTTP ${res.status} for ${url}`)
  return res.text
}

export function toThreadRows(board: Board): ThreadRow[] {
  return (board.threads ?? []).map(t => ({
    threadkey: String(t.timestamp),
    title: t.title,
    resCount: t.comment_count,
    createdAt: t.timestamp * 1000,
    updatedAt: t.display_updated_at ? t.display_updated_at * 1000 : undefined,
    thumbnail: t.image || undefined,
  }))
}

export function toPost(c: Comment): Post {
  if (!c.body) return { num: c.number, name: 'deleted', body: 'deleted', deleted: true }
  const w = c.writer ?? {}
  const name = textToHtml(w.name ?? '')
  return {
    num: c.number,
    name: w.trip ? `${name} </b>◆${textToHtml(w.trip)}<b>` : name,
    postedAt: c.timestamp ? c.timestamp * 1000 : undefined,
    id: w.id || undefined,
    body: textToHtml(c.body),
  }
}

const plugin: SitePlugin = {
  resolveUrl(url: URL): SiteRef | null {
    let path: string
    if (url.hostname === HOST) {
      if (!url.pathname.startsWith('/boards/')) return null
      path = url.pathname.slice('/boards'.length)
    } else if (url.hostname === CLASSIC_HOST) {
      path = url.pathname
    } else {
      return null
    }
    const thread = path.match(/^\/(\w+)\/(\d+)(?:\/(\d+)(?:-\d*)?)?\/?$/)
    if (thread) {
      const res = thread[3] ? Math.max(1, parseInt(thread[3])) : undefined
      return { type: 'thread', host: HOST, board: thread[1], threadkey: thread[2], ...(res ? { res } : {}) }
    }
    const board = path.match(/^\/(\w+)\/?$/)
    if (board && board[1] !== 'test') return { type: 'board', host: HOST, board: board[1] }
    return null
  },

  buildUrl(ref: SiteRef): string {
    if (ref.type === 'board') return boardUrl(ref.board)
    const url = threadUrl(ref.board, ref.threadkey)
    return ref.res ? `${url}/${ref.res}` : url
  },

  async getBoardInfo(ref: BoardRef, ctx: SiteContext): Promise<BoardInfo> {
    const board = nextData<Board>(await page(ctx, boardUrl(ref.board)), 'boardThreads')
    return { title: board.name || undefined, noname: board.settings?.default_name || undefined }
  },

  async getThreadList(ref: BoardRef, ctx: SiteContext): Promise<ThreadRow[]> {
    return toThreadRows(nextData<Board>(await page(ctx, boardUrl(ref.board)), 'boardThreads'))
  },

  async getThread(ref: ThreadRef, _opts, ctx: SiteContext): Promise<ThreadPage> {
    const data = nextData<ThreadData>(await page(ctx, threadUrl(ref.board, ref.threadkey)), 'threadData')
    return { title: data.title, posts: data.comments.map(toPost), archived: data.archived === true }
  },
}

export default plugin
