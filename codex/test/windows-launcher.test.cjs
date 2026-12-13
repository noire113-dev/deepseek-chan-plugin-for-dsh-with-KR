const assert = require('node:assert/strict')
const { spawnSync } = require('node:child_process')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const test = require('node:test')

const source = fs.readFileSync(path.resolve(__dirname, '../../Codex_Windows.cmd'), 'utf8')
const hashes = {
  x64: '911cf1d9f6f0af55971f53a3e316b5c22706eaba6c54095f976446932c3cfd82',
  arm64: 'b4756526bc623e05e30449d5b514f7bd80e4b0c9179bffd0ef3898d88b6f3c4f',
}

test('launcher fits cmd.exe, keeps paths out of PowerShell code and respects local policy', () => {
  assert.doesNotMatch(source, /[^\x00-\x7f]/)
  assert.match(source, /DisableDelayedExpansion/i)
  assert.match(source, /set "DSC_ROOT=%~dp0"/i)
  const invocation = source.split(/\r?\nset "DSC_EXIT=/)[0].split(' -Command ^')[1].trim()
  // cmd.exe caps an expanded logical line at 8191 characters.
  assert.ok(invocation.length < 7600)
  for (const part of invocation.split(/ \^\r?\n/)) assert.match(part.trim(), /^"[^"%]*"$/)
  assert.match(invocation, /\$root = \$env:DSC_ROOT/)
  assert.doesNotMatch(source, /ExecutionPolicy|Invoke-Expression|EncodedCommand|RunAs\b|no-sandbox|SkipCertificateCheck/i)
})

test('pinned x64 and arm64 runtime is verified before extraction and atomic installation', () => {
  assert.match(source, /\$version = '45\.7\.0'/)
  for (const [arch, sha] of Object.entries(hashes)) {
    assert.ok(source.includes(`$arch = '${arch}'; $sha = '${sha}'`))
  }
  assert.match(source, /https:\/\/github\.com\/electron\/electron\/releases\/download\/v/)
  assert.match(source, /AllowAutoRedirect = \$false/)
  assert.match(source, /\$uri\.Scheme -ne 'https'/)
  const fences = ['Get-FileHash -LiteralPath $zip -Algorithm SHA256', '::ExtractToDirectory(',
    '::Move($out,$cache)', '::ReadAllText($marker)', '[Diagnostics.Process]::Start(']
  let previous = -1
  for (const fence of fences) {
    const index = source.indexOf(fence)
    assert.ok(index > previous, fence)
    previous = index
  }
  assert.match(source, /finally \{ \[IO\.Directory\]::Delete\(\$tmp,\$true\) \}/)
})

test('Windows launcher passes both smoke flags and returns the child exit code, offline',
  { skip: process.platform !== 'win32' }, t => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), '딥시크 & [test] (!) %X% '))
    t.after(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 3 }))
    function write(name, data) {
      const file = path.join(root, name)
      fs.mkdirSync(path.dirname(file), { recursive: true })
      fs.writeFileSync(file, data)
    }
    // Use a disposable cache and a Node stub. Never access the real profile or the network.
    const fixture = source
      .replace("[Environment]::GetFolderPath('LocalApplicationData')", '$env:DSC_ROOT')
      .replace('if (![IO.Directory]::Exists($cache)) {', "if (![IO.Directory]::Exists($cache)) { throw 'unexpected download';")
    assert.notEqual(fixture, source)
    assert.doesNotMatch(fixture, /GetFolderPath/)
    assert.match(fixture, /throw 'unexpected download'/)
    write('Codex_Windows.cmd', fixture)
    for (const file of ['codex/host.cjs', 'assets/model/model.moc3', 'assets/dsc.js']) write(file, '')
    write('pet/package.json', JSON.stringify({ main: 'main.cjs' }))
    write('pet/main.cjs', "require('node:fs').writeFileSync('argv.json', JSON.stringify(process.argv.slice(2))); process.exit(37)")
    for (const [arch, sha] of Object.entries(hashes)) {
      const prefix = path.join('DeepSeekChan Codex', 'Electron', '45.7.0-' + arch)
      write(path.join(prefix, '.dsc-archive-sha256'), sha)
      fs.copyFileSync(process.execPath, path.join(root, prefix, 'electron.exe'))
    }
    const result = spawnSync(process.env.ComSpec, ['/d', '/c', 'Codex_Windows.cmd --test'],
      { cwd: root, encoding: 'utf8', timeout: 30000 })
    assert.equal(result.status, 37, [result.error, result.stdout, result.stderr].join('\n'))
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(root, 'argv.json'), 'utf8')), ['--codex-companion', '--codex-smoke'])
  })
