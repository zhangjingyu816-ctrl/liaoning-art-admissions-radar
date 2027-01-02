import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  extractSchedules, extractTableSchedules, sessionReminders, identifySupplement, isCurrentNotice, mergeScheduleEvents, processSupplement, publicEvent
} from './update-exam-calendar.mjs'

const school = { id: 'lumei', name: '鲁迅美术学院', sourceUrl: 'https://www.lumei.edu.cn/zsjy/bkszs.htm' }
const notice = {
  title: '鲁迅美术学院2027年艺术类本科校考招生简章',
  url: 'https://www.lumei.edu.cn/info/example-only.htm',
  publishedAt: '2026-12-28'
}

test('extracts complete dates and distinguishes school-wide registration, online and on-site rounds', () => {
  const events = extractSchedules([
    '一、报名及考试',
    '1. 初试网上报名、缴费时间：2027年1月6日9:00至1月10日17:00。',
    '2. 网络初试时间：2027年1月23日 14：00—16：00',
    '3. 现场复试考试时间：2027年2月26日–27日',
    '4. 现场复试考试时间：2027年2月26日–27日'
  ].join('\n'), school, notice)
  assert.deepEqual(events.map(item => [item.type, item.start, item.end, item.time]), [
    ['registration', '2027-01-06', '2027-01-10', '首日 09:00 至末日 17:00'],
    ['online', '2027-01-23', '2027-01-23', '14:00–16:00'],
    ['offline', '2027-02-26', '2027-02-27', undefined]
  ])
  assert.ok(events.every(event => event.sourceUrl === notice.url && event.publishedAt === notice.publishedAt))
})

test('rejects earlier cycles, undated policy notices, ambiguous and reserved admission sections', () => {
  assert.equal(isCurrentNotice('2027年本科留学生招生简章'), false)
  assert.equal(isCurrentNotice('鲁迅美术学院2026年本科校考招生简章'), false)
  assert.equal(isCurrentNotice('中央民族大学2027年艺术类本科招生统考专业与各省统考子科类对照表'), false)
  assert.equal(isCurrentNotice('中央民族大学2027年艺术类本科招生校考专业与各省统考子科类对照表'), true)
  assert.deepEqual(extractSchedules('考试时间：2027年1月1日', school, {
    ...notice, title: '鲁迅美术学院2027年本科招生校考专业考试说明'
  }), [])
  assert.deepEqual(extractSchedules([
    '一、往年报名安排',
    '网上报名时间：2027年1月1日',
    '二、港澳华侨考生',
    '报名时间：2027年1月2日',
    '三、普通校考',
    '补报名注意事项',
    '网上报名时间：2027年1月3日',
    '（一）模拟考试',
    '网上初试时间：2027年1月4日',
    '（二）正常招考',
    '初试时间：2026年12月1日',
    '现场复试时间：2027年2月31日',
    '考试时间：2027年3月',
    '现场三试时间：2027年1月23日、2027年2月3日'
  ].join('\n'), school, notice), [])
  assert.deepEqual(extractSchedules('初试时间：2027年1月1日\n初试时间：2027年1月2日', school, notice), [])
})

test('accepts an explicitly dated registration crossing the two calendar years', () => {
  const events = extractSchedules('网上报名时间：2026年12月28日9:00至2027年1月5日16:00', school, notice)
  assert.deepEqual(events.map(item => [item.start, item.end]), [['2026-12-28', '2027-01-05']])
  assert.deepEqual(extractSchedules('报名时间：2026年12月28日至1月5日', school, notice), [])
  assert.deepEqual(extractSchedules('考试时间：2026年12月28日', school, notice), [])
})

test('handles PDF date spacing and known candidate-specific detail references', () => {
  const events = extractSchedules(
    '1. 现场终试考试时间：2027 年 2 月 24 日–2 月 28 日，具体考试场次及时间以准考证为准。',
    school,
    notice
  )
  assert.deepEqual(events.map(item => [item.start, item.end, item.notes]), [
    ['2027-02-24', '2027-02-28', '具体考试场次及时间以准考证为准']
  ])
})

test('accepts exact newer correction, suspends unresolved amendments and does not erase data on fetch errors', () => {
  const original = extractSchedules('现场复试时间：2027年2月18日', school, notice)[0]
  const correction = {
    ...notice,
    url: 'https://www.lumei.edu.cn/info/example-amendment.htm',
    title: '鲁迅美术学院2027年本科校考复试时间调整公告',
    publishedAt: '2027-01-21'
  }
  const replacement = extractSchedules('调整后现场复试时间：2027年2月20日', school, correction)[0]
  assert.equal(replacement.id, original.id)
  assert.deepEqual(mergeScheduleEvents([original], [replacement], []), [replacement])
  const incomplete = { id: original.id, schoolId: school.id, url: correction.url, publishedAt: correction.publishedAt }
  assert.deepEqual(mergeScheduleEvents([original], [], [], [incomplete]), [])
  assert.deepEqual(mergeScheduleEvents([original], [], []), [original])
  const review = []
  assert.deepEqual(mergeScheduleEvents([original], [
    { ...replacement, sourceTitle: notice.title }
  ], review), [])
  assert.equal(review.length, 1)
})

test('accepts one public official link for the fixed schools', () => {
  assert.deepEqual(identifySupplement('  ' + notice.url + '#section  ', [school]), {
    schoolId: school.id, url: notice.url
  })
  assert.deepEqual(identifySupplement('https://admission.lumei.edu.cn/detail?id=2027', [school], {
    lumei: ['https://admission.lumei.edu.cn/news/']
  }), { schoolId: school.id, url: 'https://admission.lumei.edu.cn/detail?id=2027' })
  for (const url of [
    'http://www.lumei.edu.cn/',
    'https://www.lumei.edu.cn.example.org/',
    'https://www.bda.edu.cn/zsjy/bkzsxx/index.htm',
    'https://www.lumei.edu.cn/?token=private',
    'https://public.example.org/\n' + notice.url
  ]) {
    assert.throws(() => identifySupplement(url, [school]))
  }
})

test('verifies the submitted article itself and extracts announced date ranges', async t => {
  t.mock.method(globalThis, 'fetch', async () => new Response(
    '<html><head><title>本科招生</title></head><body><h1>招生就业</h1>' +
      '<h4>' + notice.title + '</h4><p>发布时间：2026年12月28日</p>' +
      '<p>网上报名时间：2027年1月6日9:00至1月10日17:00。</p>' +
      '<p>现场复试考试时间：2027年2月26日–27日</p></body></html>',
    { headers: { 'Content-Type': 'text/html; charset=utf-8' } }
  ))
  const review = []
  const result = await processSupplement(school, identifySupplement(notice.url, [school]), new Set(['www.lumei.edu.cn']), review)
  assert.equal(result.status, 'dates-extracted')
  assert.equal(result.notice.title, notice.title)
  assert.deepEqual(result.notice.entries.map(event => [event.type, event.start, event.end]), [
    ['registration', '2027-01-06', '2027-01-10'],
    ['offline', '2027-02-26', '2027-02-27']
  ])
  assert.deepEqual(review, [])
})

test('keeps unavailable and undated sources separate from confirmed dates', async t => {
  const approvedHosts = new Set(['www.lumei.edu.cn'])
  const submission = identifySupplement(notice.url, [school])
  let body = '<h1>鲁迅美术学院2027年本科招生校考考试说明</h1><p>时间另行公布。</p>'
  t.mock.method(globalThis, 'fetch', async () => new Response(body, { headers: { 'Content-Type': 'text/html' } }))
  const pending = await processSupplement(school, submission, approvedHosts, [])
  assert.equal(pending.status, 'dates-pending')
  assert.equal(pending.notice.entries.length, 0)

  body = '<h1>鲁迅美术学院2026年艺术类本科校考招生简章</h1><p>考试时间：2027年2月26日</p><h4>' + notice.title + '</h4>'
  const outside = await processSupplement(school, submission, approvedHosts, [])
  assert.deepEqual(outside, { notice: null, status: 'out-of-scope' })

  body = '<h1>正在验证，请稍候</h1>'
  assert.deepEqual(await processSupplement(school, submission, approvedHosts, []), { notice: null, status: 'source-pending' })
})

test('does not follow a redirect away from the approved official host', async t => {
  let requests = 0
  t.mock.method(globalThis, 'fetch', async () => {
    requests++
    return new Response(null, { status: 302, headers: { Location: 'https://public.example.org/notice' } })
  })
  const review = []
  const result = await processSupplement(school, identifySupplement(notice.url, [school]), new Set(['www.lumei.edu.cn']), review)
  assert.deepEqual(result, { notice: null, status: 'out-of-scope' })
  assert.equal(requests, 1)
  assert.equal(review.length, 1)
})
test('split headings, independent online and onsite slots and a reviewed image time', () => {
  const source = {...notice,title:'中央美术学院2027年本科招生简章'}
  const academy = {id:'cafa'}
  const found = extractSchedules([
    '（一）报名时间','2027年1月1日10:00至2027年1月5日17:00（逾期不予补报）',
    '四、考试事项','（一）线上考试','考试日期：2027年1月13日。',
    '（二）现场考试','考试日期：2027年2月28日，考试地点及考场安排于考试前另行通知。'
  ].join('\n'),academy,source)
  assert.deepEqual(found.map(e => [e.type,e.start]),[
    ['registration','2027-01-01'],['online','2027-01-13'],['offline','2027-02-28']])
  const reviewed = {...found[1],time:'08:30–10:30',notes:'适用专业及科目见简章'}
  const audit = []
  assert.deepEqual(mergeScheduleEvents([reviewed],[found[1]],audit),[reviewed])
  assert.equal(audit.length,0)
  mergeScheduleEvents([reviewed],[{...found[1],time:'10:00'}],audit)
  assert.equal(audit.length,1)
})

test('embedded brochure layout distinguishes preliminary selection from practice and verifies weekdays', () => {
  const academy = {id:'tianjin-art'}
  const source = {...notice,title:'天津美术学院2027年本科招生简章'}
  const found = extractSchedules([
    '（一）初选','初选形式：网络远程考试','模拟考试时间：2027年1月10日（周日）13:00（第一场）',
    '2027 年 1 月 11 日（周一）13:00（第二场）','2027年1月11日（周一）18:00（第三场）',
    '正式考试时间：2027年1月12日（周二）13:00（具体时间安排详见官网公告）',
    '（二）复试','复试时间：2027年2 月27日（周六）','复试地点：天津美术学院及天津市内指定考点'
  ].join('\n'),academy,source)
  assert.deepEqual(found.map(e=>[e.type,e.start]),[['online','2027-01-12'],['offline','2027-02-27']])
  assert.equal(found[0].time,'13:00 开始')
  const [registration]=extractSchedules('一、报名时间\n2026年12 月31 日10:00-2027年 1 月8 日17:00（逾期不予补报，\n考生也不得再修改报名信息）',academy,
    {...source,title:'天津美术学院2027年本科招生线上初选报名公告'})
  assert.equal(registration.end,'2027-01-08')
  for(const s of ['复试时间：2027年2月27日（周二）','复试时间：2027年2月27日（暂定）','初试时间：2027年1月17日（或18日）','模拟考试时间：2027年1月17日']) {
    assert.deepEqual(extractSchedules(s,academy,source),[])
  }
})

test('distinguishes two sessions on the same day from multiple possible days', () => {
  const entries=extractSchedules('网络初试时间：2027年1月17日（区分上下午两个场次）。',school,notice)
  assert.equal(entries.length,1)
  assert.equal(entries[0].start,'2027-01-17')
  assert.equal(entries[0].type,'online')
  assert.equal(entries[0].notes,'区分上下午两个场次')
})

test('single days display once and remain the same event after a second scan', () => {
  const [exam] = extractSchedules('网络初试时间：2027年1月17日。',school,notice)
  const [signup] = extractSchedules('报名时间：2026年12月31日至2027年1月8日',school,notice)
  const saved = publicEvent(exam)
  assert.equal(saved.end,undefined)
  assert.equal(publicEvent(signup).end,'2027-01-08')
  const audit=[]
  assert.deepEqual(mergeScheduleEvents([saved],[exam],audit).map(publicEvent),[saved])
  assert.deepEqual(audit,[])
})

test('the embedded viewer only reads literal same-origin PDF references',async t=>{
  const seen=[]
  t.mock.method(globalThis,'fetch',async url=>{
    seen.push(url)
    return new Response('<title>天津美术学院2027年本科招生简章</title><span class="timestyle001">2026-12-30 17:10</span>' +
      '<script>showVsbpdfIframe("https://outside.example/1.pdf","100%");showVsbpdfIframe("/source.pdf","100%");</script>',
      {headers:{'content-type':'text/html'}})
  })
  const url='https://zsbgs.tjarts.edu.cn/info/1003/3334.htm'
  const result=await processSupplement({id:'tianjin-art',name:'天津美术学院'},{url},new Set(['zsbgs.tjarts.edu.cn']),[])
  assert.deepEqual(seen,[url,'https://zsbgs.tjarts.edu.cn/source.pdf'])
  assert.equal(result.notice.publishedAt,'2026-12-30')
  assert.deepEqual(result.notice.entries,[])
})

const formalTable = '<table><tr><th>类别</th><th>阶段</th><th>考试时间</th></tr>' +
  '<tr><td>美术与设计类</td><td>网络初试</td><td>1月16、17日</td></tr>' +
  '<tr><td>书法类</td><td>网络初试</td><td>1月16日</td></tr>' +
  '<tr><td>书法类</td><td>现场复试</td><td>2月28日</td></tr></table>'
const slotsTable = '<table><tr><th>类别</th><th>报名时间</th><th>打印准考证时间</th><th>模拟考试时间</th><th>正式考试场次及时间</th></tr>' +
  '<tr><td>美术与设计类</td><td rowspan="2">1月4日14:00至1月9日14:00</td><td>1月11日至1月15日</td><td>1月15日</td>' +
  '<td>第一场1月16日14:30-16:30<br>第二场1月17日09:30-11:30<br>第三场1月17日14:30-16:30</td></tr>' +
  '<tr><td>书法类</td><td>1月11日至1月15日</td><td>1月15日</td><td>1月16日 10:00-11:00</td></tr></table>'

test('registration clocks and formal sessions stay with the correct subject, date and phase', () => {
  for (const html of [formalTable+slotsTable, slotsTable+formalTable]) {
    const events = extractTableSchedules(html, school, notice)
    assert.deepEqual(events.filter(e => e.type === 'online').map(e => [e.title, e.start, e.time]), [
      ['美术与设计类 · 网络初试','2027-01-16','14:30–16:30'],
      ['美术与设计类 · 网络初试','2027-01-17','09:30–11:30、14:30–16:30'],
      ['书法类 · 网络初试','2027-01-16','10:00–11:00']
    ])
    assert.equal(events.length,6)
    for (const e of events.filter(e => e.type === 'registration')) {
      assert.deepEqual([e.start,e.end,e.time], ['2027-01-04','2027-01-09','首日 14:00 至末日 14:00'])
    }
    assert.equal(events.find(e => e.type === 'offline').time, undefined)
  }
})

test('do not copy an invalid or mismatched session to any other day or subject', () => {
  for (const change of ['1月18日09:30-11:30', '1月17日24:00-25:00','1月17日11:30-09:30',
    '1月17日09:30-15:30','模拟考试1月17日09:30-11:30','1月17日09:30-11:30（待定）']) {
    const html = formalTable + slotsTable.replace('1月17日09:30-11:30', change)
    const events = extractTableSchedules(html, school, notice)
    const exams = events.filter(e=>e.type==='online')
    assert.deepEqual(exams.map(e=>e.time), [undefined,undefined,'10:00–11:00'])
  }
  assert.equal(extractTableSchedules(slotsTable,school,notice).filter(e=>e.type==='online').length,0)
  assert.deepEqual(extractTableSchedules(slotsTable, school,
    {...notice,title:'2027年本科校考复试报名公告'}),[])
})

test('session reminders are linked to confirmed exams, never registration or moved and cancelled rounds', () => {
  const base = {id:'s1', schoolId:'art', type:'online', title:'网络初试', start:'2027-01-02',
    end:'2027-01-03', time:'上午及下午、次日上午', publishedAt:'2026-12-26'}
  const table = {schoolId:'art', publishedAt:'2026-12-29', sourceUrl:'https://www.example.edu.cn/schedule',
    rounds:[{eventId:base.id, start:base.start, end:base.end, time:base.time, days:{
      '2027-01-02':'上午及下午', '2027-01-03':'仅上午'
    }}]}
  assert.deepEqual(sessionReminders([base],[table]).map(x=>[x.type,x.start,x.dateText]),[
    ['reminder','2027-01-02','上午及下午'],['reminder','2027-01-03','仅上午']])
  for (const changed of [{type:'registration'},{start:base.end},{end:base.start},{time:'下午'},
    {publishedAt:'2026-12-30'},{schoolId:'another'},{id:'moved'}]) {
    assert.deepEqual(sessionReminders([{...base,...changed}],[table]),[])
  }
  assert.deepEqual(sessionReminders([],[table]),[])
})
