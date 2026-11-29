import json
import pathlib
import re
import quickjs

ROOT = pathlib.Path(__file__).resolve().parent.parent
src = (ROOT / 'notion-worker' / 'worker.js').read_text(encoding='utf-8')
src = src.replace('export default {', 'var __worker = {')

ctx = quickjs.Context()
ctx.eval("var env = {}; var Response = function(){};")
ctx.eval(src)
print(ctx.eval("typeof __worker.fetch"))
print(ctx.eval("JSON.stringify(toProperties({날짜:'2026-11-29', 총평:'오늘 총평 <b>', 기분메모:''}))"))
print(ctx.eval("JSON.stringify(SCHEMA.총평)"))
print(ctx.eval("isMissingPropertyError(new Error('Notion 400: 총평 is not a property that exists.'))"))
print(ctx.eval("isMissingPropertyError(new Error('Notion 400: body failed validation.'))"))
print(ctx.eval("JSON.stringify(textArr('가'.repeat(4500)))".replace("'가'.repeat(4500)", "'x'.repeat(4500)")))
print(ctx.eval("textArr('x'.repeat(4500)).length"))
print(ctx.eval("optionName('a,b')"))
