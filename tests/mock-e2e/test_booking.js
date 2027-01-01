'use strict'
/**
 * 测试：chaoxing 云函数预约预检、表单保存与提交、预约码
 * 全部使用离线 Mock 请求，不访问真实学习通服务，不含真实凭据。
 */
const zlib = require('zlib')
const nodeCrypto = require('crypto')
const kit = require('./lib/kit')
const chaoxing = require('../../cloudfunctions/chaoxing/index')
const cloud = chaoxing._internal
const sync = require('../../miniprogram/utils/sync')

const COOKIE = 'oa_uid=555; oa_name=%E5%BC%A0%E4%B8%89; x=1'
const NOW = Date.parse('2026-12-31T16:15:00+08:00')
const DATE = '2026-12-31'
const INPUT = { cookie: COOKIE, app: 'study', itemId: 7164, date: DATE, start: '16:30', end: '18:30', remark: '小组学习' }
const SLOTS = ['16:30', '17:30', '18:30'].map(function (startTime, i) {
  return { id: 21 + i, startTime: startTime, endTime: ['17:30', '18:30', '19:30'][i], available: 1, userNum: 1 }
})

function makeProject() {
  return {
    id: 4085, timeModel: 1, multiReserve: 0, reserveNum: 1, durationLimitOpen: 1, durationLimitMin: 120,
    openTimeType: 0, advanceDays: 3, confirmDialog: 1,
    signInModel: 4, preSignDuration: 30, signDuration: 30, qrcodeOpen: 0,
  }
}
function makeItem() {
  return {
    id: 7164, reserveId: 4085, isSpecial: 0, isMark: 2, isForms: 0, isAprv: 0, version: 1,
    multiReserve: 0, timeModel: 0,
    pcUrl: 'https://office.chaoxing.com/api/third/user/login?fidEnc=x&enc=login123&toUrl='
      + encodeURIComponent('https://office.chaoxing.com/front/web/apps/forms/fore/apply?id=121338&enc=enc-form-123&successLoading=1&fidEnc=x'),
  }
}

const state = {
  project: makeProject(),
  item: makeItem(),
  slots: SLOTS.map(function (s) { return Object.assign({}, s) }),
  uname: '张三',
  sno: '20240001',
  left: 1,
  verifyCalls: 0,
  timeout: false,
  formInfoCalls: 0,
  formSaveCalls: 0,
  formFail: null,
  submitCalls: [],
  qrCalls: [],
  cancelCalls: [],
  cancelFail: '',
  cancelTimeout: false,
  myRecords: { current: [], history: [] },
  qrUrl: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  qrFail: null,
  requests: [],
}

function jsonResponse(obj) {
  return { status: 200, headers: {}, data: JSON.stringify(obj) }
}
function okResponse(data) {
  return jsonResponse({ success: true, data: data })
}
function htmlResponse(html) {
  return { status: 200, headers: {}, data: html }
}
function redirectResponse(location, setCookie) {
  return { status: 303, headers: { location: location, 'set-cookie': setCookie ? [setCookie] : [] }, data: '' }
}
function pathOf(options) {
  return new URL(options.url).pathname
}
function decodeFormValueData(base64) {
  const buf = Buffer.from(String(base64 || ''), 'base64')
  for (let i = 0; i < buf.length; i++) buf[i] = buf[i] ^ 102
  return JSON.parse(zlib.inflateSync(buf).toString('utf8'))
}
function formInfo() {
  return {
    id: 121338, name: '预约表单', updatetime: 1700000000000, version: 2,
    formConfig: [
      { id: 1, compt: 'editinput', fields: [{ label: '姓名', visible: true, editable: true, fieldType: { type: 'string' }, verify: { required: {}, charLimit: { open: true, size: 20 } } }] },
      { id: 2, compt: 'editinput', fields: [{ label: '学号', visible: true, editable: true, fieldType: { type: 'string' }, verify: { required: {}, charLimit: { open: true, size: 20 } } }] },
    ],
  }
}
function oldFormsNow() {
  return JSON.stringify([
    {
      id: 1, compt: 'selectbox',
      fields: [{
        label: '用途', visible: false, editable: false,
        options: [{ title: '学术研讨' }, { title: '远程考试' }, { title: '远程面试' }, { title: '学术备赛' }, { title: '其他' }],
        verify: { required: {} },
      }],
    },
    {
      id: 2, compt: 'editinput',
      fields: [{ label: '主题', visible: false, editable: false, verify: { required: {} } }],
    },
  ])
}
function encryptedUserInfo() {
  const cipher = nodeCrypto.createCipheriv('aes-128-ecb', Buffer.from('anZHRFg2ekNaVmliZmExTA==', 'base64'), null)
  cipher.setAutoPadding(true)
  const plain = JSON.stringify({ oaCookieUserInfo: { uid: 555, uname: '张三', oaUidEnc: 'oa-uid-enc-test', fid: 'x' } })
  return Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]).toString('base64')
}

async function request(options) {
  const path = pathOf(options)
  state.requests.push({
    path: path,
    method: options.method,
    query: new URL(options.url).searchParams,
    params: options.params || null,
    headers: options.headers || {},
    data: typeof options.data === 'string' ? new URLSearchParams(options.data) : null,
  })
  if (path === '/front/web/apps/reservepc/index') {
    return htmlResponse("<html><script>var reserveIdEnc = '0123456789abcdef';</script></html>")
  }
  if (path === '/api/third/user/login') {
    return redirectResponse('https://office.chaoxing.com/apps/forms/web/apply.html', 'session_oa=session-abc; Path=/; Domain=.chaoxing.com')
  }
  if (path === '/apps/forms/web/apply.html') return htmlResponse('<html><body>apply</body></html>')
  if (path === '/data/apps/reserve/special/rule') return okResponse({ serverNow: NOW })
  if (path === '/data/apps/reserve/item/detail') {
    return okResponse({
      loginStatus: true,
      reserveData: state.project,
      reserveItemData: state.item,
      uname: state.uname,
      sno: state.sno,
      reserveIndexUrl: 'https://office.chaoxing.com/front/apps/reserve/item/index?reserveId=4085&enc=x&fidEnc=y',
    })
  }
  if (path === '/data/apps/reserve/item/setting') {
    return okResponse({ commonIntervalMap: { 4: state.slots }, hoildays: [], holidayIntervalMap: {} })
  }
  if (path === '/data/apps/reserve/item/user/list') return okResponse({ reserveUserList: [] })
  if (path === '/data/apps/reserve/info') return okResponse({ loginStatus: true, reserveData: state.project })
  if (path === '/data/web/apps/forms/fore/user/verify/info') {
    state.formInfoCalls++
    return { status: 200, headers: { 'set-cookie': ['session_oa=session-abc; Path=/; Domain=.chaoxing.com'] }, data: JSON.stringify({ success: true, data: { forms: formInfo(), eo: 'eo-test-1' } }) }
  }
  if (path === '/data/common/cookie/userinfo') {
    state.userInfoCalls = (state.userInfoCalls || 0) + 1
    return okResponse(encryptedUserInfo())
  }
  if (path === '/data/apps/forms/fore/user/save') {
    state.formSaveCalls++
    if (state.formFail) return jsonResponse({ success: false, msg: state.formFail })
    return okResponse({
      formUserId: 55501,
      postDataMap: {
        formId: 121338,
        formUserId: 55501,
        formData: '[{"id":1,"label":"姓名","value":"张三"}]',
      },
    })
  }
  if (path === '/data/apps/reserve/verify/data') {
    state.verifyCalls++
    return okResponse({ reserveNum: state.left })
  }
  if (path === '/data/apps/reserve/multiple/submit') {
    state.submitCalls.push(new URLSearchParams(options.data))
    if (state.timeout) throw new Error('timeout')
    return okResponse({ id: '30035260', errData: [], payUrl: '', reserveUsers: [] })
  }
  if (path === '/data/apps/reserve/user/list/myself') {
    const rid = new URLSearchParams(options.data).get('reserveId')
    if (state.myRecordsByApp && state.myRecordsByApp[rid]) return okResponse(state.myRecordsByApp[rid])
    return okResponse(state.myRecords)
  }
  if (path === '/data/apps/reserve/item/user/cancel') {
    const body = new URLSearchParams(options.data)
    state.cancelCalls.push(body)
    if (state.cancelTimeout) throw new Error('timeout')
    if (state.cancelFail) return jsonResponse({ success: false, msg: state.cancelFail })
    const cancelId = body.get('id')
    const before = state.myRecords.current.length
    state.myRecords.current = state.myRecords.current.filter(function (row) { return String(row.id) !== String(cancelId) })
    if (state.myRecords.current.length !== before) {
      state.myRecords.history = state.myRecords.history.concat([{
        id: cancelId, itemId: 7164, name: '4楼研习室',
        starttime: Date.parse('2027-01-02T14:00:00+08:00'), endtime: Date.parse('2027-01-02T15:00:00+08:00'),
        status: 7, isCancel: 1, today: '2027-01-02', signInModel: 4,
      }])
    }
    return okResponse({})
  }
  if (path === '/data/apps/reserve/getqrcode') {
    state.qrCalls.push(new URLSearchParams(options.data))
    if (state.qrFail) return jsonResponse({ success: false, msg: state.qrFail })
    return okResponse({ url: state.qrUrl })
  }
  throw new Error('unexpected request: ' + options.method + ' ' + path)
}

const deps = { request: request, now: function () { return NOW } }
function prepare(extra) {
  return cloud.handle(Object.assign({}, INPUT, { action: 'reservePrepare' }, extra || {}), deps)
}
function submit(extra) {
  return cloud.handle(Object.assign({}, INPUT, { action: 'reserveSubmit', confirmed: true, remark: '小组学习' }, extra || {}), deps)
}
function reset() {
  state.project = makeProject()
  state.item = makeItem()
  state.slots = SLOTS.map(function (s) { return Object.assign({}, s) })
  state.left = 1
  state.verifyCalls = 0
  state.timeout = false
  state.formInfoCalls = 0
  state.formSaveCalls = 0
  state.formFail = null
  state.submitCalls = []
  state.qrCalls = []
  state.cancelCalls = []
  state.cancelFail = ''
  state.cancelTimeout = false
  state.myRecords = { current: [], history: [] }
  state.myRecordsByApp = null
  state.qrFail = null
  state.requests = []
}

async function run() {
  reset()
  const preview = await prepare()
  kit.ok('预约预检只读取时段与表单，不写预约也不调用 verify/data',
    preview.code === 0 && preview.data.remarkRequired === true && preview.data.requiresOfficial === false
      && preview.data.form === null && state.verifyCalls === 0 && state.submitCalls.length === 0)

  for (const invalid of [{ confirmed: false }, { remark: ' ' }, { start: '16:45' }, { end: '19:30' }, { app: 'seminar' }]) {
    kit.ok('拒绝无效预约 ' + Object.keys(invalid)[0], (await submit(invalid)).code !== 0 && state.submitCalls.length === 0)
  }

  // ── 新版独立表单（2–4 楼研习室）──
  reset()
  state.item.isForms = 1
  state.item.formPcUrl = 'http://office.chaoxing.com/front/web/apps/forms/fore/apply?id=121338&formAppId=&enc=enc-form-123&successLoading=1&fidEnc=93dc853a97097427'
  const newFormPreview = await prepare()
  kit.ok('新版独立表单预检返回字段与本人姓名/学号预填',
    newFormPreview.code === 0 && newFormPreview.data.requiresOfficial === false
      && newFormPreview.data.form && newFormPreview.data.form.title === '预约表单'
      && newFormPreview.data.form.fields.map(function (f) { return f.label }).join(',') === '姓名,学号'
      && newFormPreview.data.form.fields[0].required === true
      && newFormPreview.data.form.fields[0].defaultValue === '张三'
      && newFormPreview.data.form.fields[1].defaultValue === '20240001'
      && JSON.stringify(newFormPreview).indexOf('enc-form-123') < 0
      && state.formInfoCalls === 1 && state.formSaveCalls === 0 && state.submitCalls.length === 0)
  const missingForm = await submit({ formValues: { 1: '张三' } })
  kit.ok('缺少必填表单字段时不调用保存或提交',
    missingForm.code !== 0 && /学号/.test(missingForm.msg) && state.formSaveCalls === 0 && state.submitCalls.length === 0)
  const tooLong = await submit({ formValues: { 1: '张'.repeat(21), 2: '20240001' } })
  kit.ok('表单字段超过官方长度限制时拦截', tooLong.code !== 0 && /最多/.test(tooLong.msg) && state.formSaveCalls === 0)
  const newFormDone = await submit({ formValues: { 1: '张三', 2: '20240001' }, remark: '小组学习' })
  const formSaveReq = state.requests.filter(function (r) { return r.path === '/data/apps/forms/fore/user/save' })[0]
  const formInfoReq = state.requests.filter(function (r) { return r.path === '/data/web/apps/forms/fore/user/verify/info' })[0]
  const decoded = formSaveReq ? decodeFormValueData(formSaveReq.data.get('formIdValueData')) : null
  kit.ok('新版表单按官方协议保存并返回 formUserId/postDataMap',
    newFormDone.code === 0 && newFormDone.data.submitted === true && newFormDone.data.reserveUserId === '30035260'
      && state.formSaveCalls === 1 && state.verifyCalls === 1 && state.submitCalls.length === 1
      && formSaveReq.query.get('lookuid') === '555'
      && formSaveReq.data.get('formId') === '121338'
      && formSaveReq.data.get('enc') === 'enc-form-123'
      && formSaveReq.data.get('formData') === ''
      && formSaveReq.data.get('submitVersion') === '1700000000000'
      && formSaveReq.data.get('version') === '2'
      && formSaveReq.data.get('checkCode') === 'eo-test-1'
      && formSaveReq.data.get('uniqueCondition') === '[]'
      && formSaveReq.data.get('t') === '1'
      && formSaveReq.headers.Referer.indexOf('https://office.chaoxing.com/front/web/apps/forms/fore/apply?id=121338') === 0
      && /session_oa=session-abc/.test(formSaveReq.headers.Cookie || '')
      && /session_oa=session-abc/.test(formInfoReq.headers.Cookie || '')
      && formSaveReq.data.get('oaUidEnc') === 'oa-uid-enc-test'
      && decoded && decoded['1'].compt === 'editinput' && decoded['1'].groupValues[0].values[0][0].val === '张三'
      && decoded['2'].groupValues[0].values[0][0].val === '20240001'
      && formInfoReq && formInfoReq.method === 'GET' && formInfoReq.params && formInfoReq.params.formId === '121338'
      && formInfoReq.params.enc === 'enc-form-123')
  const submitted = state.submitCalls[0]
  const user = submitted ? JSON.parse(submitted.get('reserveUsers'))[0] : {}
  kit.ok('新版表单提交携带 formsData/formUserId 且不透传额外字段',
    submitted
      && submitted.get('formsData') === '[{"id":1,"label":"姓名","value":"张三"}]'
      && submitted.get('formUserId') === '55501'
      && user.formUserId === 55501
      && user.intervalIds === '[21,22]'
      && user.remark === '小组学习'
      && submitted.get('reserveNum') === '1'
      && !submitted.has('administrator')
      && Object.keys(user).sort().join(',') === 'aprvId,aprvStatusTypeId,endtime,formUserId,intervalIds,itemId,remark,starttime,today')
  const signIn = newFormDone.data.signIn || {}
  kit.ok('预约结果返回签到配置供前端展示预约码',
    signIn.model === 4 && signIn.preMinutes === 30 && signIn.afterMinutes === 30 && signIn.qrcodeOpen === 0)

  // 表单服务返回失败时不提交预约、不透传 HTML
  reset()
  state.item.isForms = 1
  state.item.formPcUrl = 'https://office.chaoxing.com/front/web/apps/forms/fore/apply?id=121338&enc=enc-form-123'
  state.formFail = '<b>学号不能为空</b>'
  const formFailed = await submit({ formValues: { 1: '张三', 2: '20240001' } })
  kit.ok('官方表单拒绝时返回可读提示且不提交预约',
    formFailed.code !== 0 && formFailed.msg.indexOf('<') < 0 && /学号不能为空|表单/.test(formFailed.msg)
      && state.formSaveCalls === 1 && state.submitCalls.length === 0)

  // ── 旧版内嵌表单（5–6 楼研讨室）──
  reset()
  state.item.isForms = 1
  state.item.version = 0
  state.item.formsNow = oldFormsNow()
  const oldPreview = await prepare()
  const oldFields = oldPreview.data && oldPreview.data.form ? oldPreview.data.form.fields : []
  kit.ok('旧版内嵌表单解析选项与字段且不请求表单服务',
    oldPreview.code === 0 && oldPreview.data.requiresOfficial === false
      && oldFields.length === 2 && oldFields[0].control === 'select'
      && oldFields[0].options.map(function (o) { return o.value }).join(',') === '学术研讨,远程考试,远程面试,学术备赛,其他'
      && oldFields[1].label === '主题' && state.formInfoCalls === 0 && state.formSaveCalls === 0)
  const oldMissing = await submit({ formValues: { 1: '学术研讨', 2: '' } })
  kit.ok('旧版表单必填项为空时拦截', oldMissing.code !== 0 && /主题/.test(oldMissing.msg) && state.submitCalls.length === 0)
  const oldInvalid = await submit({ formValues: { 1: '不存在的选项', 2: '主题A' } })
  kit.ok('旧版表单选项必须来自官方选项', oldInvalid.code !== 0 && /用途/.test(oldInvalid.msg) && state.submitCalls.length === 0)
  const oldDone = await submit({ formValues: { 1: '学术研讨', 2: ' 主题A ' } })
  const oldSubmitted = state.submitCalls[0]
  const oldRows = oldSubmitted ? JSON.parse(oldSubmitted.get('formsData')) : []
  kit.ok('旧版表单把筛选后的表单数组随预约提交',
    oldDone.code === 0 && oldDone.data.submitted === true && state.formSaveCalls === 0
      && oldSubmitted && JSON.stringify(oldRows) === JSON.stringify([
        { id: 1, compt: 'selectbox', label: '用途', value: '学术研讨' },
        { id: 2, compt: 'editinput', label: '主题', value: '主题A' },
      ])
      && oldSubmitted.get('formUserId') === '')

  // ── 不支持的表单/审批场景保留官方页兜底 ──
  reset()
  state.item.isForms = 1
  state.item.formPcUrl = ''
  const unsupported = await prepare()
  kit.ok('不支持的独立表单配置返回无凭证官方链接',
    unsupported.code === 0 && unsupported.data.requiresOfficial === true
      && unsupported.data.officialUrl.indexOf('itemId=7164') > 0
      && JSON.stringify(unsupported).indexOf('oa_uid') < 0 && JSON.stringify(unsupported).indexOf('enc-form') < 0)
  const unsupportedSubmit = await submit()
  kit.ok('官方兜底场景禁止直接提交', unsupportedSubmit.code !== 0 && state.submitCalls.length === 0)
  reset()
  state.item.isAprv = 1
  const approvalPreview = await prepare()
  kit.ok('审批房间提示到学习通完成', approvalPreview.code === 0 && approvalPreview.data.requiresOfficial === true
    && /审批/.test(approvalPreview.data.reason || '') && state.submitCalls.length === 0)
  reset()
  state.item.isSpecial = 1
  state.item.timeModel = 0
  const singlePreview = await prepare()
  kit.ok('单人单次模式房间暂走官方页面兜底', singlePreview.code === 0 && singlePreview.data.requiresOfficial === true
    && state.submitCalls.length === 0)

  // ── 时段/名额复查与超时 ──
  reset()
  state.slots[1].available = 0
  kit.ok('复查时发现时段已关闭', (await submit()).code !== 0 && state.submitCalls.length === 0)
  reset()
  state.left = 0
  kit.ok('官方名额已用完时不提交', (await submit()).code !== 0 && state.submitCalls.length === 0)
  reset()
  state.item.isForms = 0
  const done = await submit({ administrator: true, intervalIds: [999] })
  const plainUser = state.submitCalls[0] ? JSON.parse(state.submitCalls[0].get('reserveUsers'))[0] : {}
  kit.ok('无表单房间直接提交且只使用服务端时段编号',
    done.code === 0 && done.data.submitted === true && state.submitCalls.length === 1
      && plainUser.intervalIds === '[21,22]' && plainUser.remark === '小组学习'
      && state.submitCalls[0].get('formsData') === '' && state.submitCalls[0].get('formUserId') === ''
      && !state.submitCalls[0].has('administrator'))
  state.timeout = true
  kit.ok('提交超时不重试，提示核对结果', (await submit()).code === 1003 && state.submitCalls.length === 2)

  // ── 预约码 ──
  reset()
  state.myRecords = {
    current: [{ id: '30035260', itemId: 7164, name: '4楼研习室', starttime: Date.parse('2027-01-02T14:00:00+08:00'), endtime: Date.parse('2027-01-02T15:00:00+08:00'), status: 0, today: '2027-01-02', signInModel: 4 }],
    history: [],
  }
  const qr = await cloud.handle({ action: 'reserveQr', app: 'study', reserveUserId: '30035260', cookie: COOKIE }, deps)
  const qrReq = state.qrCalls[0]
  kit.ok('本人预约可获取官方预约码图片及签到配置',
    qr.code === 0 && qr.data.imageUrl === state.qrUrl && qr.data.reserveUserId === '30035260'
      && qr.data.name === '4楼研习室' && qr.data.date === '2027-01-02'
      && qr.data.startTime === '14:00' && qr.data.endTime === '15:00'
      && qr.data.signInModel === 4 && qr.data.qrcodeOpen === 0
      && qrReq && qrReq.get('reserveId') === '30035260' && qrReq.get('type') === '0')
  const noRecord = await cloud.handle({ action: 'reserveQr', app: 'study', reserveUserId: '99999999', cookie: COOKIE }, deps)
  kit.ok('不在本人记录中的预约码请求被拒绝', noRecord.code !== 0 && state.qrCalls.length === 1)
  state.qrUrl = 'https://evil.example/x.png'
  const badQr = await cloud.handle({ action: 'reserveQr', app: 'study', reserveUserId: '30035260', cookie: COOKIE }, deps)
  kit.ok('预约码必须是官方返回的图片 data URL', badQr.code !== 0 && state.qrCalls.length === 2)
  state.myRecords = {
    current: [],
    history: [{ id: '30035261', itemId: 7162, name: '2楼研习室', starttime: Date.parse('2026-12-30T10:00:00+08:00'), endtime: Date.parse('2026-12-30T11:00:00+08:00'), status: 2, today: '2026-12-30', signInModel: 4 }],
  }
  state.qrUrl = 'data:image/png;base64,AAAA'
  const historyQr = await cloud.handle({ action: 'reserveQr', app: 'study', reserveUserId: '30035261', cookie: COOKIE }, deps)
  kit.ok('历史记录也可校验归属后取预约码', historyQr.code === 0 && historyQr.data.imageUrl === 'data:image/png;base64,AAAA'
    && state.qrCalls.length === 3)

  // ── 当前有效预约（今日日程 / 周课表同步用）──
  reset()
  state.myRecordsByApp = {
    '4085': {
      current: [
        { id: '30035260', itemId: 7164, name: '4楼研习室', starttime: Date.parse('2027-01-02T14:00:00+08:00'), endtime: Date.parse('2027-01-02T15:00:00+08:00'), status: 0, today: '2027-01-02', signInModel: 4 },
        { id: '30035261', itemId: 7162, name: '2楼研习室', starttime: Date.parse('2027-01-02T16:00:00+08:00'), endtime: Date.parse('2027-01-02T17:00:00+08:00'), status: 2, today: '2027-01-02', signInModel: 4 },
      ],
      history: [],
    },
    '2318': {
      current: [{
        id: '30035262', itemId: 6342, name: '5楼研讨室',
        starttime: Date.parse('2027-01-03T09:30:00+08:00'), endtime: Date.parse('2027-01-03T11:30:00+08:00'),
        status: 1, today: '2027-01-03', signInModel: 4,
      }],
      history: [
        { id: '30035263', itemId: 6343, name: '6楼研讨室', starttime: Date.parse('2027-01-03T14:00:00+08:00'), endtime: Date.parse('2027-01-03T15:00:00+08:00'), status: 0, today: '2027-01-03', signInModel: 4 },
      ],
    },
  }
  const currentStudy = await cloud.handle({ action: 'reserveCurrent', app: 'study', cookie: COOKIE }, deps)
  const currentAll = await cloud.handle({ action: 'reserveCurrent', app: 'all', cookie: COOKIE }, deps)
  kit.ok('当前有效预约只返回两组中待使用/使用中的记录',
    currentStudy.code === 0 && currentStudy.data.rows.length === 1 && currentStudy.data.rows[0].id === '30035260'
      && currentStudy.data.rows[0].status === 0
      && currentAll.code === 0 && currentAll.data.rows.length === 2
      && currentAll.data.rows[1].app === 'seminar' && currentAll.data.rows[1].groupLabel === '5–7楼研讨室'
      && currentAll.data.rows[1].itemId === 6342 && currentAll.data.rows[1].status === 1)
  const currentRow = currentAll.data.rows[1]
  kit.ok('当前预约输出可供时间轴/课表使用的日期与时间字段',
    currentRow.date === '2027-01-03' && currentRow.startTime === '09:30' && currentRow.endTime === '11:30'
      && currentRow.name === '5楼研讨室' && currentRow.signInModel === 4
      && currentRow.startAt === Date.parse('2027-01-03T09:30:00+08:00')
      && currentAll.data.rows.some(function (row) { return row.id === '30035263' }) === false)

  // ── 取消预约 ──
  reset()
  state.myRecords = {
    current: [{ id: '30035260', itemId: 7164, name: '4楼研习室', starttime: Date.parse('2027-01-02T14:00:00+08:00'), endtime: Date.parse('2027-01-02T15:00:00+08:00'), status: 0, today: '2027-01-02', signInModel: 4 }],
    history: [],
  }
  const cancelled = await cloud.handle({ action: 'reserveCancel', app: 'study', reserveUserId: '30035260', cookie: COOKIE }, deps)
  const cancelReq = state.cancelCalls[0]
  kit.ok('取消本人待使用预约后状态同步为已取消',
    cancelled.code === 0 && cancelled.data.cancelled === true && cancelled.data.verified === true
      && cancelReq && cancelReq.get('id') === '30035260' && cancelReq.get('allCancel') === '0'
      && state.myRecords.current.length === 0
      && state.myRecords.history.some(function (row) { return String(row.id) === '30035260' && Number(row.status) === 7 })
      && state.requests.filter(function (r) { return r.path === '/data/apps/reserve/user/list/myself' }).length === 2)
  state.cancelCalls = []
  const already = await cloud.handle({ action: 'reserveCancel', app: 'study', reserveUserId: '30035260', cookie: COOKIE }, deps)
  kit.ok('已取消的记录再次取消会被拒绝', already.code !== 0 && /已取消/.test(already.msg) && state.cancelCalls.length === 0)
  const unknownRecord = await cloud.handle({ action: 'reserveCancel', app: 'study', reserveUserId: '99999999', cookie: COOKIE }, deps)
  kit.ok('不属于本人的记录不能取消', unknownRecord.code !== 0 && state.cancelCalls.length === 0)
  state.myRecords.current = [{ id: '30035264', itemId: 7164, name: '4楼研习室', starttime: Date.parse('2027-01-02T14:00:00+08:00'), endtime: Date.parse('2027-01-02T15:00:00+08:00'), status: 1, today: '2027-01-02', signInModel: 4 }]
  const inUse = await cloud.handle({ action: 'reserveCancel', app: 'study', reserveUserId: '30035264', cookie: COOKIE }, deps)
  kit.ok('使用中/非待使用状态不能取消', inUse.code !== 0 && state.cancelCalls.length === 0)
  reset()
  state.myRecords.current = [{ id: '30035260', itemId: 7164, name: '4楼研习室', starttime: Date.parse('2027-01-02T14:00:00+08:00'), endtime: Date.parse('2027-01-02T15:00:00+08:00'), status: 0, today: '2027-01-02', signInModel: 4 }]
  state.cancelFail = '<b>取消次数已用完</b>'
  const cancelFailed = await cloud.handle({ action: 'reserveCancel', app: 'study', reserveUserId: '30035260', cookie: COOKIE }, deps)
  kit.ok('官方拒绝取消时回传可读提示且不泄露 HTML',
    cancelFailed.code !== 0 && cancelFailed.msg.indexOf('<') < 0 && /取消/.test(cancelFailed.msg)
      && state.cancelCalls.length === 1 && state.myRecords.current.length === 1)
  state.cancelFail = ''
  state.cancelTimeout = true
  const cancelTimeout = await cloud.handle({ action: 'reserveCancel', app: 'study', reserveUserId: '30035260', cookie: COOKIE }, deps)
  kit.ok('取消请求超时不重试并提示结果待确认',
    cancelTimeout.code === 1003 && /取消/.test(cancelTimeout.msg) && state.cancelCalls.length === 2)
  state.cancelTimeout = false
  state.cancelCalls = []

  // ── 客户端封装 ──
  let calls = 0
  let captured = null
  global.wx = {
    cloud: {
      callFunction: function (options) {
        calls++
        captured = options && options.data
        return Promise.reject(new Error('timeout'))
      },
    },
  }
  const unconfirmed = await sync.submitReserveBooking(INPUT)
  kit.ok('客户端未确认预约时禁止调用云函数', !unconfirmed.ok && calls === 0)
  const formValues = { 1: '张三', 2: '20240001' }
  const unknown = await sync.submitReserveBooking(Object.assign({}, INPUT, { confirmed: true, remark: '小组学习', formValues: formValues }))
  kit.ok('客户端确认后携带表单值调用，断网标为待核实',
    unknown.uncertain === true && calls === 1
      && captured && captured.action === 'reserveSubmit' && captured.formValues && captured.formValues['1'] === '张三'
      && captured.confirmed === true)
  const pref = await sync.prepareReserveBooking(INPUT)
  kit.ok('客户端预检只传基本时段字段且不确认',
    pref.ok === false && calls === 2 && captured && captured.action === 'reservePrepare' && captured.confirmed === undefined)
  let qrCaptured = null
  global.wx.cloud.callFunction = function (options) {
    calls++
    qrCaptured = options && options.data
    return Promise.resolve({ result: { code: 0, data: { imageUrl: state.qrUrl, reserveUserId: '30035260', name: '4楼研习室' } } })
  }
  const clientQr = await sync.reserveQr('study', '30035260')
  kit.ok('客户端预约码接口调用', clientQr.ok === true && calls === 3 && qrCaptured && qrCaptured.action === 'reserveQr'
    && qrCaptured.reserveUserId === '30035260' && qrCaptured.app === 'study')
  global.wx.cloud.callFunction = function (options) {
    calls++
    qrCaptured = options && options.data
    return Promise.resolve({ result: { code: 0, data: { cancelled: true, reserveUserId: '30035260' } } })
  }
  const clientCancel = await sync.cancelReserveBooking('study', '30035260')
  kit.ok('客户端取消预约封装调用', clientCancel.ok === true && clientCancel.data.cancelled === true && calls === 4
    && qrCaptured && qrCaptured.action === 'reserveCancel'
    && qrCaptured.reserveUserId === '30035260' && qrCaptured.app === 'study')
  global.wx.cloud.callFunction = function (options) {
    calls++
    qrCaptured = options && options.data
    return Promise.resolve({ result: { code: -1, msg: '取消失败' } })
  }
  const clientCancelFail = await sync.cancelReserveBooking('study', '30035260')
  kit.ok('客户端传递取消失败提示', clientCancelFail.ok === false && clientCancelFail.msg === '取消失败' && calls === 5)
  global.wx.cloud.callFunction = function (options) {
    calls++
    qrCaptured = options && options.data
    return Promise.reject(new Error('timeout'))
  }
  const clientCancelUnknown = await sync.cancelReserveBooking('study', '30035260')
  kit.ok('客户端取消断网时标为待确认且不自动重试',
    clientCancelUnknown.uncertain === true && /取消/.test(clientCancelUnknown.msg) && calls === 6)
  global.wx.cloud.callFunction = function (options) {
    calls++
    qrCaptured = options && options.data
    return Promise.resolve({ result: { code: 0, data: { rows: [{ id: '30035260' }] } } })
  }
  const clientCurrent = await sync.queryReserveCurrent()
  kit.ok('客户端当前预约封装调用', clientCurrent.ok === true && clientCurrent.data.rows.length === 1 && calls === 7
    && qrCaptured && qrCaptured.action === 'reserveCurrent' && qrCaptured.app === 'all')

  kit.finish('研习室预约提交')
}

run().catch(function (e) {
  console.error(e)
  process.exitCode = 1
})
