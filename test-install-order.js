// node test-install-order.js: install (index.js) runs its first render only after every name the install declares at
// its top level. A render before one of them throws when the side bar already exists (an in-place reload), and the
// plugin stays half-installed: rows stop updating and window.__tabbyGroups is never set.
const assert = require('assert')
const fs = require('fs')
const lines = fs.readFileSync(require('path').join(__dirname, 'index.js'), 'utf8').split(/\r?\n/)
const start = lines.findIndex(l => /^function install \(injector\) \{$/.test(l))
const end = lines.findIndex((l, i) => i > start && l === '}')
const body = lines.slice(start + 1, end).map((l, k) => [start + 2 + k, l])
// Top-level statements of install sit at four spaces.
const decls = body.filter(([, l]) => /^ {4}(let|const|var) /.test(l)).map(([n]) => n)
const renders = body.filter(([, l]) => /^ {4}(render|queueRender)\(\)\s*$/.test(l)).map(([n]) => n)
assert.ok(start >= 0 && end > start, 'install found')
assert.ok(renders.length, 'install renders once it is set up')
const lastDecl = Math.max(...decls)
for (const n of renders) {
    assert.ok(n > lastDecl, `index.js:${n} renders before the declaration at index.js:${lastDecl}`)
}
console.log('test-install-order: all passed')
