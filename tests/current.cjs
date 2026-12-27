const ts = require(process.env.WHITE_TEST_TYPESCRIPT || 'typescript')
const fs = require('node:fs')
const path = require('node:path')
const modules = {}
function register(name, file) {
  const source = fs.readFileSync(path.join(__dirname, '../src/services', file + '.ts'), 'utf8')
  const {outputText} = ts.transpileModule(source, {compilerOptions: {
    target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS
  }})
  const exports = {}
  new Function('require', 'exports', outputText)(id => {
    if (!Object.hasOwn(modules,id)) throw Error('Unexpected test dependency: '+id)
    return modules[id]
  }, exports)
  modules[name] = exports
}
register('./memoryV14.js','memoryV14')
modules['../memoryV14.js'] = modules['./memoryV14.js']
register('./requestBudget.js','api/requestBudget')
modules['../api/requestBudget.js'] = modules['./requestBudget.js']
register('./windowBudget.js','api/windowBudget')
register('./eventCompaction.js','chat/eventCompaction')
module.exports = modules
