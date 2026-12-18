import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'

import { createTestContext, readManifest, runResolveUrl, runThread, runThreadList } from '@romtenma/siki-site-plugin-sdk/testing'
import plugin from '../src/index'

// The fixtures are small hand-written pages in the shape talk.jp serves: the data sits in
// the Next.js <script id="__NEXT_DATA__"> JSON.
const fixture = (name: string) => readFileSync(join(__dirname, 'fixtures', name), 'utf8')
const { manifest } = readManifest(join(__dirname, '..'))
const domains = manifest?.domains ?? []

const BOARD = 'https://talk.jp/boards/newsplus'
const THREAD = 'https://talk.jp/boards/newsplus/1796954349'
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

test('an archived thread is reported as archived', async () => {
  const c = createTestContext({ routes: { [THREAD]: fixture('archived.html') } })
  assert.equal((await runThread(plugin, thread, c)).page.archived, true)
})

test('a missing thread is reported as not found, and a page without data fails', async () => {
  await assert.rejects(runThread(plugin, thread, createTestContext({ routes: {} })), (e: any) => e.code === 'not_found')
  const broken = createTestContext({ routes: { [THREAD]: '<html>maintenance</html>' } })
  await assert.rejects(runThread(plugin, thread, broken), /no threadData in the page/)
})
