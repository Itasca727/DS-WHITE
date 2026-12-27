import assert from 'node:assert/strict'
import test from 'node:test'
import {zipSync} from 'fflate'
import {writeArchive} from '../src/services/chat/history/zipWriter.ts'
import {isZipFile, readArchive, readEntry} from '../src/services/chat/history/zipReader.ts'
import {sniffSupportedImage} from '../src/services/imageFormat.ts'

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64')
const entries = {'history.json': Buffer.from(JSON.stringify({text: '本地测试'})), 'images/附件.png': png}
for (const mode of ['export', 'deflate']) {
  test('history and image import from ' + mode, async () => {
    const data = mode === 'export'
      ? await writeArchive(Object.entries(entries).map(([name, bytes]) => ({name, blob: new Blob([bytes])})))
      : zipSync(entries, {level: 6})
    const file = new File([data], 'history.zip')
    assert.equal(await isZipFile(file), true)
    const paths = []
    for await (const entry of readArchive(file)) {
      paths.push(entry.path)
      const blob = await readEntry(entry)
      assert.deepEqual(Buffer.from(await blob.arrayBuffer()), entries[entry.path])
      if (entry.path.endsWith('.png')) assert.equal(await sniffSupportedImage(blob), 'image/png')
    }
    assert.deepEqual(paths, Object.keys(entries))
  })
}
