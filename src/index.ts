// Siki site plugin for Talk (talk.jp).
//
// Board and thread pages are Next.js pages; their data is read from the embedded
// <script id="__NEXT_DATA__"> JSON. Posting uses Talk's JSON API with XSRF-TOKEN
// and falls back to Siki's browser when Cloudflare Turnstile (401) is required.
//
//   https://talk.jp/boards/<board>                      → board
//   https://talk.jp/boards/<board>/<key>[/<n>|/<a>-<b>] → thread (post n, or the first of a range)
//   https://classic.talk-platform.com/<board>[/<key>…]  → the same board or thread on talk.jp

// Only types come from the SDK, so the bundle holds this file's code alone.
import type {
  BoardInfo,
  BoardRef,
  FetchResult,
  Post,
  PostContext,
  PostDraft,
  PostResult,
  SiteContext,
  SitePlugin,
  SiteRef,
  ThreadDraft,
  ThreadPage,
  ThreadRef,
  ThreadRow,
} from '@romtenma/siki-site-plugin-sdk'

const HOST = 'talk.jp'
const CLASSIC_HOST = 'classic.talk-platform.com'
const ORIGIN = `https://${HOST}`
const TOKEN_URL = `${ORIGIN}/api/token`
const XSRF_STORE_KEY = 'xsrf_token'
const TERMS_STORE_KEY = 'accepted_terms'

const TERMS_CONFIRM_MESSAGE = [
  '誹謗中傷、プライバシー侵害、荒らし行為、犯罪予告や犯罪示唆、性的な出会いを目的とした書き込みでないか今一度ご確認ください。',
  '・投稿者は投稿に関して発生する責任が全て投稿者に帰すことを承諾します。',
  '・投稿者は投稿された内容及びこれに含まれる知的財産権、（著作権法第21条ないし第27条及び第28条に規定される権利も含む）その他の権利につき（第三者に対して再許諾する権利を含みます。）、掲示板運営者(Talk Technologies Inc.)に対し、無償で譲渡することを承諾します。 ただし、投稿が別に定める削除ガイドラインに該当する場合、投稿に関する知的財産権その他の権利、義務は一定期間投稿者に留保されます。',
  '・頒布及び翻訳する権利を投稿者に許諾します。',
  '・投稿者は、掲示板運営者(Talk Technologies Inc.)あるいはその指定する者に対して、著作者人格権を一切行使しないことを承諾します。',
].join('\n')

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
type ThreadData = { title: string, archived?: boolean, closed?: boolean, comments: Comment[] }
type ApiErrorResponse = { error?: { message?: string } }
type CreatedThreadResponse = { data?: { board?: { code?: string }, timestamp?: number } }
type CreatedCommentResponse = { data?: { number?: number, comment?: { number?: number } } }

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

function decodeToken(value: string): string {
  try {
    return decodeURIComponent(value)
  } catch {
    return value
  }
}

/** Extracts the URL-decoded XSRF-TOKEN cookie value from response headers. */
export function extractXsrfToken(headers: Record<string, string | string[] | undefined>): string | undefined {
  const key = Object.keys(headers).find(k => k.toLowerCase() === 'set-cookie')
  const value = key ? headers[key] : undefined
  const raw = Array.isArray(value) ? value.join('\n') : value
  if (!raw) return undefined
  const match = raw.match(/(?:^|[,\n]\s*)XSRF-TOKEN=([^;\r\n]+)/)
  if (!match) return undefined
  return decodeToken(match[1])
}

/** ctx.getCookie is part of apiLevel 3, which siki.apiLevel declares. */
const readCookie = (ctx: PostContext, name: string) => ctx.getCookie(`${ORIGIN}/`, name)

function parseJson<T>(text: string): T | undefined {
  if (!text) return undefined
  try {
    return JSON.parse(text) as T
  } catch {
    return undefined
  }
}

function errorMessage(res: FetchResult, fallback: string): string {
  const parsed = parseJson<ApiErrorResponse>(res.text)
  return parsed?.error?.message || `${fallback} (HTTP ${res.status})`
}

async function fetchXsrfToken(ctx: PostContext, allowCached: boolean): Promise<string | undefined> {
  if (allowCached) {
    const existing = await readCookie(ctx, 'XSRF-TOKEN')
    if (existing) {
      const decoded = decodeToken(existing)
      await ctx.store.set(XSRF_STORE_KEY, decoded)
      return decoded
    }
  }
  const res = await ctx.send(TOKEN_URL, { method: 'GET' })
  const fromJar = await readCookie(ctx, 'XSRF-TOKEN')
  const token = fromJar ? decodeToken(fromJar) : extractXsrfToken(res.headers)
  if (token) {
    await ctx.store.set(XSRF_STORE_KEY, token)
    return token
  }
  if (!allowCached) return undefined
  return ctx.store.get<string>(XSRF_STORE_KEY)
}

async function postJson(
  ctx: PostContext,
  url: string,
  body: Record<string, unknown>,
  referer: string,
): Promise<FetchResult | PostResult> {
  let token = await fetchXsrfToken(ctx, true)
  if (!token) {
    return { status: 'error', message: 'CSRFトークン（XSRF-TOKEN）を取得できませんでした' }
  }
  const sendWith = (xsrf: string) => ctx.send(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-XSRF-TOKEN': xsrf,
      Origin: ORIGIN,
      Referer: referer,
    },
    body: JSON.stringify(body),
  })
  let res = await sendWith(token)
  if (res.status === 403) {
    const refreshed = await fetchXsrfToken(ctx, false)
    if (refreshed && refreshed !== token) {
      token = refreshed
      res = await sendWith(token)
    }
  }
  return res
}

function isFetchResult(value: FetchResult | PostResult): value is FetchResult {
  return 'headers' in value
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
    return {
      title: data.title,
      posts: data.comments.map(toPost),
      archived: data.archived === true || data.closed === true,
    }
  },

  post: {
    async reply(ref: ThreadRef, draft: PostDraft, ctx: PostContext): Promise<PostResult> {
      if (!draft.message.trim()) {
        return { status: 'error', message: 'コメントがありません' }
      }
      const accepted = draft.confirmed
        || (await ctx.store.get<boolean>(TERMS_STORE_KEY)) === true
        || Boolean(await readCookie(ctx, 'accepted_terms'))
      if (!accepted) {
        return { status: 'confirm', message: TERMS_CONFIRM_MESSAGE }
      }
      const url = `${ORIGIN}/api/boards/${ref.board}/threads/${ref.threadkey}`
      const res = await postJson(ctx, url, {
        name: draft.name,
        body: draft.message,
        sage: draft.mail.toLowerCase().includes('sage'),
        anonymous: true,
        accepted_terms: true,
      }, threadUrl(ref.board, ref.threadkey))
      if (!isFetchResult(res)) return res
      if (res.status === 401) {
        return { status: 'browser', url: threadUrl(ref.board, ref.threadkey) }
      }
      if (res.status >= 200 && res.status < 300) {
        await ctx.store.set(TERMS_STORE_KEY, true)
        const parsed = parseJson<CreatedCommentResponse>(res.text)
        const num = parsed?.data?.number ?? parsed?.data?.comment?.number
        return typeof num === 'number' && Number.isInteger(num) && num >= 1
          ? { status: 'posted', num }
          : { status: 'posted' }
      }
      return { status: 'error', message: errorMessage(res, 'コメントできませんでした') }
    },

    async createThread(ref: BoardRef, draft: ThreadDraft, ctx: PostContext): Promise<PostResult> {
      if (!draft.subject.trim()) {
        return { status: 'error', message: 'タイトルがありません' }
      }
      if (!draft.message.trim()) {
        return { status: 'error', message: '本文がありません' }
      }
      const url = `${ORIGIN}/api/boards/${ref.board}/threads`
      const res = await postJson(ctx, url, {
        title: draft.subject,
        name: draft.name,
        body: draft.message,
        anonymous: true,
      }, boardUrl(ref.board))
      if (!isFetchResult(res)) return res
      if (res.status === 401) {
        return { status: 'browser', url: boardUrl(ref.board), done: `${boardUrl(ref.board)}/` }
      }
      if (res.status >= 200 && res.status < 300) {
        const parsed = parseJson<CreatedThreadResponse>(res.text)
        const timestamp = parsed?.data?.timestamp
        if (typeof timestamp === 'number' && Number.isFinite(timestamp)) {
          const createdBoard = parsed?.data?.board?.code || ref.board
          return {
            status: 'posted',
            thread: { type: 'thread', host: HOST, board: createdBoard, threadkey: String(timestamp) },
          }
        }
        return { status: 'posted' }
      }
      return { status: 'error', message: errorMessage(res, '新しいスレッドを作成できませんでした') }
    },
  },
}

export default plugin
