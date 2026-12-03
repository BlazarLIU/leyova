/**
 * test/compliance-media-capture.test.ts
 *
 * 合规媒体原件直存：
 *   1. 只保存图片/视频原始字节，不做 OCR/ASR；
 *   2. 拒绝 HTML/SVG/超限文件与非白名单域名；
 *   3. 以内容哈希命名，重复抓取幂等。
 */

import { test, describe, before, after } from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { stat, unlink } from 'node:fs/promises'
import { resolve } from 'node:path'
import { mediaDir } from '../src/media/ffmpeg.js'
import {
  captureComplianceMedia,
  isAllowedMediaUrl,
  selectMediaUrls,
} from '../src/modules/compliance/media-capture.js'

const PNG_1PX = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
)
const MP4_BYTES = Buffer.from('00000018667479706d703432000000006d70343100000000', 'hex')

describe('合规媒体原件直存', () => {
  let server: http.Server
  let base = ''
  const savedFiles: string[] = []

  before(async () => {
    server = http.createServer((req, res) => {
      if (req.url === '/img.png') {
        res.writeHead(200, { 'Content-Type': 'image/png' })
        res.end(PNG_1PX)
      } else if (req.url === '/video.mp4') {
        res.writeHead(200, { 'Content-Type': 'video/mp4' })
        res.end(MP4_BYTES)
      } else if (req.url === '/fake.png') {
        res.writeHead(200, { 'Content-Type': 'text/html' })
        res.end('<html>not an image</html>')
      } else if (req.url === '/huge.png') {
        res.writeHead(200, { 'Content-Type': 'image/png', 'Content-Length': String(30 * 1024 * 1024) })
        res.end(PNG_1PX)
      } else {
        res.writeHead(404)
        res.end()
      }
    })
    await new Promise<void>((resolveReady) => server.listen(0, '127.0.0.1', resolveReady))
    const address = server.address()
    base = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}`
  })

  after(async () => {
    for (const file of savedFiles) await unlink(file).catch(() => undefined)
    await new Promise<void>((resolveClose) => server.close(() => resolveClose()))
  })

  test('URL 白名单排除 svg、非 http 与未知域名', () => {
    assert.equal(isAllowedMediaUrl(`${base}/img.png`), true)
    assert.equal(isAllowedMediaUrl('https://p3-sign.douyinpic.com/obj/x.jpeg'), true)
    assert.equal(isAllowedMediaUrl('https://evil.example.com/x.png'), false)
    assert.equal(isAllowedMediaUrl('data:image/png;base64,aaa'), false)
    const selected = selectMediaUrls([
      `${base}/img.png`,
      `${base}/img.png`,
      `${base}/icon.svg`,
      'https://cdn.example.com/a.png',
      `${base}/video.mp4`,
    ])
    assert.deepEqual(selected, [`${base}/img.png`, `${base}/video.mp4`])
  })

  test('下载原件并只保留图片/视频，拒绝 HTML 与超限文件', async () => {
    const assets = await captureComplianceMedia(1, {
      externalId: 'media-test-rule',
      mediaUrls: [
        `${base}/img.png`,
        `${base}/video.mp4`,
        `${base}/fake.png`,
        `${base}/huge.png`,
        `${base}/icon.svg`,
      ],
    })

    assert.equal(assets.length, 2)
    const image = assets.find((a) => a.kind === 'image')!
    const video = assets.find((a) => a.kind === 'video')!
    assert.equal(image.mimeType, 'image/png')
    assert.equal(image.sizeBytes, PNG_1PX.length)
    assert.equal(video.mimeType, 'video/mp4')
    assert.equal(video.sizeBytes, MP4_BYTES.length)
    assert.match(image.url, /^\/api\/v1\/media\/files\/source\/1\//)
    assert.equal(image.originalUrl, `${base}/img.png`)
    assert.ok(!('transcript' in image) && !('text' in image), '只存原件，不产生转写文本')

    for (const asset of assets) {
      const filePath = resolve(mediaDir('source', 1), asset.fileName)
      savedFiles.push(filePath)
      const info = await stat(filePath)
      assert.equal(info.size, asset.sizeBytes)
    }
  })

  test('重复抓取按内容哈希幂等，不产生重复文件', async () => {
    const first = await captureComplianceMedia(1, {
      externalId: 'media-test-rule',
      mediaUrls: [`${base}/img.png`],
    })
    const second = await captureComplianceMedia(1, {
      externalId: 'media-test-rule',
      mediaUrls: [`${base}/img.png`],
    })
    assert.equal(first.length, 1)
    assert.equal(second.length, 1)
    assert.equal(first[0].fileName, second[0].fileName)
  })
})
