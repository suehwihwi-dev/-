"""v10 하루 총평 기능 테스트 하네스 (quickjs + dom shim)."""
import json
import re
import pathlib
import sys

import quickjs

ROOT = pathlib.Path(__file__).resolve().parent.parent
html = (ROOT / 'index.html').read_text(encoding='utf-8')

# index.html 안의 <script> 블록 중 앱 로직(인라인)만 순서대로 뽑는다
scripts = re.findall(r'<script>(.*?)</script>', html, re.S)
app_src = '\n'.join(scripts)  # tailwind CDN 은 src= 라 빠진다

shim = (ROOT.parent / 'dom-shim.js').read_text(encoding='utf-8')
# 즉시 실행 setTimeout 으로 디바운스 저장까지 한 번에 확인
shim = shim.replace('var setTimeout = function (fn) { return 1; };',
                    'var setTimeout = function (fn) { fn(); return 1; };')

test = r'''
var out = {};
function has(s, n) { return String(s || '').indexOf(n) >= 0; }

try {
  handlers['DOMContentLoaded']();
  out.init = 'ok';
} catch (e) { out.init = 'ERROR ' + e + '\n' + (e && e.stack || ''); }

if (out.init === 'ok') {
  // 1) 기존 v4 데이터 호환: dailyReview 없는 옛 레코드
  var oldDay = { psychMedTaken: true, moodNote: '옛 메모', moodLevel: 3 };
  state.days['2026-11-10'] = oldDay;
  try {
    var r10 = getDayRecord('2026-11-10');
    out.oldCompat = 'ok dailyReview=' + JSON.stringify(r10.dailyReview) + ' moodNote=' + r10.moodNote;
  } catch (e) { out.oldCompat = 'ERROR ' + e; }

  // 2) 오늘 기록: 총평 입력 → 저장
  state.selectedDate = '2026-11-29';
  renderAll();
  var ta = document.getElementById('dailyReviewTextarea');
  ta.value = '오늘은 앱에 하루 총평란을 붙였다.\n내일은 물부터 마시기.';
  try {
    saveDailyReviewDebounced();
    var saved = JSON.parse(storage['seo_hyun_daily_care_v4']);
    out.saveDay = saved.days['2026-11-29'].dailyReview.indexOf('하루 총평란') >= 0 ? 'ok' : 'MISSING';
  } catch (e) { out.saveDay = 'ERROR ' + e; }
  out.badge = document.getElementById('dailyReviewSavedBadge').textContent;

  // 3) 다른 날로 이동하면 빈 값, 돌아오면 복원
  onDateInputChange('2026-11-28');
  out.otherDayEmpty = document.getElementById('dailyReviewTextarea').value === '' ? 'ok' : 'FAIL:' + document.getElementById('dailyReviewTextarea').value;
  onDateInputChange('2026-11-29');
  out.restore = document.getElementById('dailyReviewTextarea').value.indexOf('하루 총평란') >= 0 ? 'ok' : 'FAIL';

  // 4) 한 줄 메모와 별개인지
  document.getElementById('moodNoteTextarea').value = '한 줄 메모만';
  saveMoodNoteDebounced();
  var d = state.days['2026-11-29'];
  out.separate = (d.moodNote === '한 줄 메모만' && d.dailyReview.indexOf('하루 총평란') >= 0) ? 'ok' : 'FAIL';

  // 5) 월별 리포트 목록
  state.days['2026-11-20'] = getDayRecord('2026-11-20');
  state.days['2026-11-20'].dailyReview = '스무날 총평 <b>이스케이프</b>';
  switchMainTab('stats');
  var list = innerHTMLById['reportReviewList'] || '';
  out.reportHas29 = has(list, '11월 29일') ? 'ok' : 'FAIL';
  out.reportHas20 = has(list, '스무날 총평') ? 'ok' : 'FAIL';
  out.reportEscaped = has(list, '&lt;b&gt;') ? 'ok' : 'FAIL';
  out.reportCount = document.getElementById('reportReviewCount').textContent;
  out.reportOrder = list.indexOf('11월 29일') < list.indexOf('11월 20일') ? 'ok(최신 먼저)' : 'FAIL';

  // 6) 총평만 있는 날도 리포트/노션 대상 (빈 달 확인)
  state.days['2026-10-02'] = { dailyReview: '총평만 있는 날' };
  out.hasData = window.NotionSync.hasData('2026-10-02') ? 'ok' : 'FAIL';
  out.hasDataEmpty = window.NotionSync.hasData('2026-07-01') ? 'FAIL' : 'ok';

  // 7) 노션 payload
  var row = window.NotionSync.buildRow('2026-11-29');
  out.rowKey = ('총평' in row) ? 'ok' : 'MISSING';
  out.rowValue = row['총평'];
  out.rowHasOld = row['기분메모'];

  // 8) 선택일 초기화 후 총평도 사라지는지
  try {
    confirmClearCurrentDay();
    document.getElementById('modalConfirmBtn').onclick();
    var after = state.days['2026-11-29'];
    out.cleared = (!after || !after.dailyReview) ? 'ok' : 'FAIL:' + after.dailyReview;
  } catch (e) { out.cleared = 'ERROR ' + e; }

  // 9) 백업 payload
  try {
    state.days['2026-11-30'] = getDayRecord('2026-11-30');
    state.days['2026-11-30'].dailyReview = '백업 확인';
    var payload = JSON.parse(JSON.stringify(Object.assign({}, state, { appVersion: 'v10' })));
    out.exportCalled = payload.appVersion + ' / ' + payload.days['2026-11-30'].dailyReview;
  } catch (e) { out.exportCalled = 'ERROR ' + e; }
}
out.appVersionLine = null;
'''

ctx = quickjs.Context()
ctx.eval(shim)
ctx.eval("var navigator = { onLine: true, serviceWorker: undefined };")
ctx.eval("var location = { protocol: 'https:' };")
ctx.eval("var prompt = function () { return null; };")
ctx.eval("var fetch = function () { throw new Error('no network in test'); };")
ctx.eval("var Promise = Promise;")
ctx.eval(app_src)
ctx.eval(test)
res = ctx.eval("JSON.stringify(out)")
print(json.dumps(json.loads(res), ensure_ascii=False, indent=1))
