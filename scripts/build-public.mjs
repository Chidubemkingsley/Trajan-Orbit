import { copyFileSync, mkdirSync, rmSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const dist = join(root, 'dist')
const publicDir = join(root, 'public')

const copy = (from, to) => {
  mkdirSync(dirname(to), { recursive: true })
  copyFileSync(from, to)
}

rmSync(publicDir, { recursive: true, force: true })
mkdirSync(join(publicDir, 'orbit'), { recursive: true })
mkdirSync(dist, { recursive: true })

// Local built server reads HTML from dist/; Vercel serves the same pages from public/.
const pages = [
  ['landing.html', 'landing.html', 'index.html'],
  ['setup.html', 'setup.html', 'setup.html'],
  ['demo.html', 'demo.html', 'demo.html'],
]
for (const [source, distName, publicName] of pages) {
  copy(join(root, 'src', source), join(dist, distName))
  copy(join(root, 'src', source), join(publicDir, publicName))
}

// Console is available at /orbit (cleanUrls -> orbit.html) and /orbit/ (directory index).
copy(join(root, 'src', 'console.html'), join(dist, 'console.html'))
copy(join(root, 'src', 'console.html'), join(publicDir, 'orbit.html'))
copy(join(root, 'src', 'console.html'), join(publicDir, 'orbit', 'index.html'))

copy(join(dist, 'setup-client.js'), join(publicDir, 'setup-client.js'))
copy(join(dist, 'demo-client.js'), join(publicDir, 'demo-client.js'))
copy(join(dist, 'console-client.js'), join(publicDir, 'orbit', 'client.js'))
