import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'

import {
  createTestContext,
  readManifest,
  runCreateThread,
  runReply,
  runResolveUrl,
  runThread,
  runThreadList,
} from '@romtenma/siki-site-plugin-sdk/testing'
import plugin, { extractXsrfToken } from '../src/index'

// The fixtures are small hand-written pages in the shape talk.jp serves: the data sits in
// the Next.js <script id="__NEXT_DATA__"> JSON.
const fixture = (name: string) => readFileSync(join(__dirname, 'fixtures', name), 'utf8')
const { manifest } = readManifest(join(__dirname, '..'))
const domains = manifest?.domains ?? []

const ORIGIN = 'https://talk.jp'
const BOARD = `${ORIGIN}/boards/newsplus`
const THREAD = `${ORIGIN}/boards/newsplus/1796954349`
const TOKEN_API = `${ORIGIN}/api/token`
const REPLY_API = `${ORIGIN}/api/boards/newsplus/threads/1796954349`
const CREATE_API = `${ORIGIN}/api/boards/newsplus/threads`
const board = { type: 'board', host: 'talk.jp', board: 'newsplus' } as const
const thread = { type: 'thread', host: 'talk.jp', board: 'newsplus', threadkey: '1796954349' } as const

const ctx = () => createTestContext({ routes: { [BOARD]: fixture('board.html'), [THREAD]: fixture('thread.html') } })

test('package.json is a valid manifest', () => {
  assert.deepEqual(readManifest(join(__dirname, '..')).errors, [])
  assert.deepEqual(domains, ['talk.jp', 'classic.talk-platform.com'])
})

test('board and thread URLs resolve without a request; the classic host maps to talk.jp', async () => {
  const c = ctx()
  const resolve = async (url: string) => {
    const { ref, error } = await runResolveUrl(plugin, url, c, domains)
    assert.equal(error, undefined, url)
    return ref
  }
  assert.deepEqual(await resolve('https://talk.jp/boards/newsplus'), board)
  assert.deepEqual(await resolve('https://talk.jp/boards/newsplus/'), board)
  assert.deepEqual(await resolve('https://talk.jp/boards/newsplus/1796954349'), thread)
  assert.deepEqual(await resolve('https://talk.jp/boards/newsplus/1796954349/'), thread)
  assert.deepEqual(await resolve('https://talk.jp/boards/newsplus/1796954349/10'), { ...thread, res: 10 })
  assert.deepEqual(await resolve('https://talk.jp/boards/newsplus/1796954349/10-'), { ...thread, res: 10 })
  assert.deepEqual(await resolve('https://talk.jp/boards/newsplus/1796954349/5-20'), { ...thread, res: 5 })
  assert.deepEqual(await resolve('https://talk.jp/boards/newsplus/1796954349/0'), { ...thread, res: 1 })
  assert.deepEqual(await resolve('https://classic.talk-platform.com/newsplus/1796954349/3'), { ...thread, res: 3 })
  assert.deepEqual(await resolve('https://classic.talk-platform.com/newsplus'), board)
  assert.equal(await resolve('https://talk.jp/'), null)
  assert.equal(await resolve('https://talk.jp/boards/test'), null)
  assert.equal(await resolve('https://talk.jp/categories/news'), null)
  assert.equal(await resolve('https://talk.jp/boards/newsplus/1796954349/l50'), null)
  assert.equal(await resolve('https://example.com/boards/newsplus'), null)
  assert.deepEqual(c.requests, [])
})

test('buildUrl is the reverse of resolveUrl', () => {
  assert.equal(plugin.buildUrl(board), BOARD)
  assert.equal(plugin.buildUrl(thread), THREAD)
  assert.equal(plugin.buildUrl({ ...thread, res: 10 }), `${THREAD}/10`)
})

test('board info reads the board name and the default name', async () => {
  assert.deepEqual(await plugin.getBoardInfo!(board, ctx()), { title: 'ニュース速報+', noname: '名無しさん' })
})

test('the thread list keys threads by their creation time, with thumbnails', async () => {
  const c = ctx()
  const { rows, text, warnings } = await runThreadList(plugin, board, c)
  assert.deepEqual(warnings, [])
  assert.deepEqual(rows[0], {
    threadkey: '1796954349', title: '【速報】テスト & <確認>', resCount: 957,
    createdAt: 1796954349000, updatedAt: 1797050134000, thumbnail: undefined,
  })
  assert.equal(rows[1].thumbnail, 'https://fast-img.net/thread-images/aa/bb/thumb_x.png')
  assert.deepEqual(text.split('\n'), [
    '1796954349<>【速報】テスト & &lt;確認&gt; (957)<>1796954349000<><>1797050134',
    '1796900000<>画像つきのスレッド (12)<>1796900000000<><>1796990000<><><><>https://fast-img.net/thread-images/aa/bb/thumb_x.png',
  ])
  assert.deepEqual(c.requests.map(r => r.url), [BOARD])
})

test('a thread keeps the numbers, escapes the text and marks deleted posts', async () => {
  const c = ctx()
  const { page, text, warnings } = await runThread(plugin, thread, c)
  assert.deepEqual(warnings, [])
  assert.equal(page.title, '【速報】テスト & <確認>')
  assert.equal(page.archived, false)
  assert.deepEqual(page.posts[0], {
    num: 1, name: '孫 ★', postedAt: 1796954349000, id: '???', body: 'https://news.example/articles/1<br>本文です',
  })
  assert.equal(page.posts[1].body, '&gt;&gt;1<br>　　&lt;丶｀∀´&gt;<br>A&amp;B')
  assert.deepEqual(page.posts[2], { num: 3, name: 'deleted', body: 'deleted', deleted: true })
  assert.equal(page.posts[3].name, 'コテ&lt;b&gt; </b>◆TYUDOUPoWE<b>')
  const lines = text.split('\n')
  assert.equal(lines.length, 4)
  assert.match(lines[0], /^1<>孫 ★<><>\d{4}\/\d\d\/\d\d\(.\) \d\d:\d\d:\d\d ID:\?\?\?<>/)
  assert.deepEqual(c.requests.map(r => r.url), [THREAD])
})

test('an archived or closed thread is reported as archived', async () => {
  const c = createTestContext({ routes: { [THREAD]: fixture('archived.html') } })
  assert.equal((await runThread(plugin, thread, c)).page.archived, true)

  const closedHtml = fixture('thread.html').replace('"closed":false', '"closed":true')
  const c2 = createTestContext({ routes: { [THREAD]: closedHtml } })
  assert.equal((await runThread(plugin, thread, c2)).page.archived, true)
})

test('a missing thread is reported as not found, and a page without data fails', async () => {
  await assert.rejects(runThread(plugin, thread, createTestContext({ routes: {} })), (e: any) => e.code === 'not_found')
  const broken = createTestContext({ routes: { [THREAD]: '<html>maintenance</html>' } })
  await assert.rejects(runThread(plugin, thread, broken), /no threadData in the page/)
})

test('extractXsrfToken decodes XSRF-TOKEN from Set-Cookie headers', () => {
  assert.equal(
    extractXsrfToken({ 'Set-Cookie': 'foo=1; Path=/, XSRF-TOKEN=abc%3Ddef%2B1; Path=/; Secure' }),
    'abc=def+1',
  )
  assert.equal(extractXsrfToken({ 'set-cookie': 'other=1; Path=/' }), undefined)
})

test('reply asks for terms confirmation once, then posts with XSRF-TOKEN', async () => {
  const c = createTestContext({
    domains,
    routes: {
      [`GET ${TOKEN_API}`]: { status: 204, headers: { 'set-cookie': 'XSRF-TOKEN=tok%3D1; Path=/; Secure' } },
      [`POST ${REPLY_API}`]: { status: 200, text: JSON.stringify({ data: { number: 5 } }) },
    },
  })

  const first = await runReply(plugin, thread, c, { name: '', mail: 'sage', message: 'テスト投稿', confirmed: false }, domains)
  assert.deepEqual(first.warnings, [])
  assert.equal(first.result.status, 'confirm')
  assert.equal(c.sends.length, 0)

  const second = await runReply(plugin, thread, c, { name: 'コテ', mail: 'sage', message: 'テスト投稿', confirmed: true }, domains)
  assert.deepEqual(second.warnings, [])
  assert.deepEqual(second.result, { status: 'posted', num: 5 })
  assert.equal(c.sends.length, 2)
  assert.equal(c.sends[0].url, TOKEN_API)
  assert.equal(c.sends[1].url, REPLY_API)
  assert.equal(c.sends[1].init.headers?.['X-XSRF-TOKEN'], 'tok=1')
  assert.deepEqual(JSON.parse(c.sends[1].init.body as string), {
    name: 'コテ',
    body: 'テスト投稿',
    sage: true,
    anonymous: true,
    accepted_terms: true,
  })

  // After acceptance is stored, subsequent replies do not prompt again.
  const third = await runReply(plugin, thread, c, { name: '', mail: '', message: '2回目', confirmed: false }, domains)
  assert.deepEqual(third.warnings, [])
  assert.equal(third.result.status, 'posted')
})

test('reply falls back to browser on 401 and retries once on 403', async () => {
  const c401 = createTestContext({
    domains,
    store: { accepted_terms: true },
    routes: {
      [`GET ${TOKEN_API}`]: { status: 204, headers: { 'set-cookie': 'XSRF-TOKEN=tok1; Path=/' } },
      [`POST ${REPLY_API}`]: { status: 401, text: JSON.stringify({ error: { message: 'Unauthorized' } }) },
    },
  })
  const r401 = await runReply(plugin, thread, c401, { message: '本文', confirmed: true }, domains)
  assert.deepEqual(r401.warnings, [])
  assert.deepEqual(r401.result, { status: 'browser', url: THREAD })

  let tokenCalls = 0
  let postCalls = 0
  const c403 = createTestContext({
    domains,
    store: { accepted_terms: true },
    routes: {
      [`GET ${TOKEN_API}`]: () => ({
        status: 204,
        headers: { 'set-cookie': `XSRF-TOKEN=tok${++tokenCalls}; Path=/` },
      }),
      [`POST ${REPLY_API}`]: () => {
        postCalls += 1
        return postCalls === 1
          ? { status: 403, text: JSON.stringify({ error: { message: 'CSRF mismatch' } }) }
          : { status: 200, text: '{}' }
      },
    },
  })
  const r403 = await runReply(plugin, thread, c403, { message: '再試行', confirmed: true }, domains)
  assert.deepEqual(r403.warnings, [])
  assert.deepEqual(r403.result, { status: 'posted' })
  assert.equal(tokenCalls, 2)
  assert.equal(postCalls, 2)
})

test('reply reports API errors and validates empty messages', async () => {
  const c = createTestContext({
    domains,
    store: { accepted_terms: true },
    routes: {
      [`GET ${TOKEN_API}`]: { status: 204, headers: { 'set-cookie': 'XSRF-TOKEN=tok1; Path=/' } },
      [`POST ${REPLY_API}`]: { status: 422, text: JSON.stringify({ error: { message: '規制されています' } }) },
    },
  })
  const empty = await runReply(plugin, thread, c, { message: '   ', confirmed: true }, domains)
  assert.deepEqual(empty.result, { status: 'error', message: 'コメントがありません' })

  const err = await runReply(plugin, thread, c, { message: '本文', confirmed: true }, domains)
  assert.deepEqual(err.result, { status: 'error', message: '規制されています' })
})

test('createThread posts JSON and returns the created thread reference', async () => {
  const c = createTestContext({
    domains,
    routes: {
      [`GET ${TOKEN_API}`]: { status: 204, headers: { 'set-cookie': 'XSRF-TOKEN=tok%2B2; Path=/' } },
      [`POST ${CREATE_API}`]: {
        status: 201,
        text: JSON.stringify({ data: { board: { code: 'newsplus' }, timestamp: 1799000000 } }),
      },
    },
  })
  const res = await runCreateThread(plugin, board, c, { subject: '新スレ', name: '!slip', message: '1レス目' }, domains)
  assert.deepEqual(res.warnings, [])
  assert.deepEqual(res.result, {
    status: 'posted',
    thread: { type: 'thread', host: 'talk.jp', board: 'newsplus', threadkey: '1799000000' },
  })
  assert.deepEqual(JSON.parse(c.sends[1].init.body as string), {
    title: '新スレ',
    name: '!slip',
    body: '1レス目',
    anonymous: true,
  })
})

test('createThread falls back to browser on 401 and reports API errors', async () => {
  const c401 = createTestContext({
    domains,
    routes: {
      [`GET ${TOKEN_API}`]: { status: 204, headers: { 'set-cookie': 'XSRF-TOKEN=tok; Path=/' } },
      [`POST ${CREATE_API}`]: { status: 401, text: '{}' },
    },
  })
  const r401 = await runCreateThread(plugin, board, c401, { subject: 'タイトル', message: '本文' }, domains)
  assert.deepEqual(r401.warnings, [])
  assert.deepEqual(r401.result, { status: 'browser', url: BOARD, done: `${BOARD}/` })

  const cErr = createTestContext({
    domains,
    routes: {
      [`GET ${TOKEN_API}`]: { status: 204, headers: { 'set-cookie': 'XSRF-TOKEN=tok; Path=/' } },
      [`POST ${CREATE_API}`]: { status: 403, text: JSON.stringify({ error: { message: 'レポーター権限が必要です' } }) },
    },
  })
  const rErr = await runCreateThread(plugin, board, cErr, { subject: 'タイトル', message: '本文' }, domains)
  assert.deepEqual(rErr.result, { status: 'error', message: 'レポーター権限が必要です' })
})

test('reply reads XSRF-TOKEN and accepted_terms via ctx.getCookie', async () => {
  const c = createTestContext({
    domains,
    cookies: { 'XSRF-TOKEN': 'jar%3Dtoken', accepted_terms: 'encrypted-accepted' },
    routes: {
      [`POST ${REPLY_API}`]: { status: 200, text: JSON.stringify({ data: { number: 8 } }) },
    },
  })
  const res = await runReply(plugin, thread, c, { message: 'Cookie経由テスト', confirmed: false }, domains)
  assert.deepEqual(res.warnings, [])
  assert.deepEqual(res.result, { status: 'posted', num: 8 })
  assert.equal(c.sends.length, 1)
  assert.equal(c.sends[0].url, REPLY_API)
  assert.equal(c.sends[0].init.headers?.['X-XSRF-TOKEN'], 'jar=token')
})
