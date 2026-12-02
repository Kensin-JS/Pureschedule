// pages/index/index.js —— WakeUp 风格周课表（日期表头+今天高亮+节次时间+彩色跨节课程卡+非本周灰显
// + 底部「实践课程/其它课程」教务尾注分栏 + 课程详情弹层 + 顶栏成绩/公选课/考试入口）
const app = getApp()
const snapshot = require('../../data/snapshot.js')
const sync = require('../../utils/sync.js')
const cas = require('../../utils/cas.js')

const WEEKDAY_HEAD = ['一', '二', '三', '四', '五', '六', '日']
const MAX_SECTION = 12
const ROW_H = 100 // rpx，每节行高

// WakeUp 风格配色（按课程名哈希取色，同一门课恒定同色）
const PALETTE = [
  '#5B8FF9', '#61DDAA', '#5D7092', '#F6BF26', '#E8684A',
  '#6DC8EC', '#9270CA', '#FF9D4D', '#269A64', '#FF99C3',
]

function pad2(n) { return n < 10 ? '0' + n : '' + n }

function fmtDate(d) {
  return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate())
}

function colorIndexOf(name) {
  // 课程名缺失时不能直接读 length/charCodeAt，否则抛 TypeError 导致整页加载崩溃；
  // 用空串兜底，保证配色函数对任意（含 undefined/null）课程名都安全。
  const s = String(name || '')
  let h = 0
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0
  return h % PALETTE.length
}

// 教务尾注风格：教师名前的课程类型标记（* 理论 / $ 实验 / & 实践）
function typeMark(type) {
  if (type === '实验') return '$'
  if (type === '理论') return '*'
  return '&'
}

/** 全角数字（０-９）→ 半角：JS 正则的 \d 只匹配 ASCII，且 parseInt('１６')=NaN，必须先归一化 */
function normalizeDigits(s) {
  return String(s == null ? '' : s).replace(/[０-９]/g, function (ch) {
    return String.fromCharCode(ch.charCodeAt(0) - 0xFEE0)
  })
}

/** weeksText 里的周数跨度："16-17周"=2，"7-9周"=3，"16周"=1（全角数字同样识别） */
function spanOfWeeks(weeksText) {
  const t = normalizeDigits(weeksText)
  const m = /([0-9０-９]+)\s*[-－~]\s*([0-9０-９]+)\s*周/.exec(t)
  if (m) {
    const a = parseInt(m[1], 10)
    const b = parseInt(m[2], 10)
    if (b >= a) return b - a + 1
  }
  return 1
}

/** weeksText 里的首个周次数字：取文本中出现的第一个数字，"16周"→16，"16-17周"→16，"第3周"→3（全角数字同样识别） */
function firstWeek(weeksText) {
  const t = normalizeDigits(weeksText)
  // 逗号分隔的多片段只取第一段（如 "2周,7-13周(单)" → 2）；第一段没有数字时退回全文首个数字
  const seg = t.split(/[,，]/)[0]
  const m = /[0-9]+/.exec(seg) || /[0-9]+/.exec(t)
  return m ? parseInt(m[0], 10) : 0
}

/**
 * 分组无固定课表环节（教务系统底部尾注样式，与用户样例一致）：
 * 单周环节（weeksText 无范围，如"16周""18周"）→「实践课程」栏，行格式：名称&教师(共1周)/第X周
 * 跨周环节（"16-17周""7-9周"等）→「其它课程」栏，行格式：名称[标记]教师(共N周)/周次范围/无
 * 样例：实践课程=食品专业认识实习&朱国萍(共1周)/第16周；食品工程原理课程设计&谭明堂(共1周)/第18周
 *       其它课程=劳动教育3$谭明堂(共3周)/7-9周/无；电工电子技术$林芳(共2周)/6-7周/无；社会调查…&刘鲸(共2周)/16-17周/无
 */
function splitUnscheduled(list) {
  const practice = []
  const others = []
  ;(list || []).forEach((u) => {
    const total = spanOfWeeks(u.weeksText)
    const mark = typeMark(u.type)
    const teacher = u.teacher || ''
    const weeks = u.weeksText || ''
    const isPractice = total === 1 && weeks.indexOf('-') < 0
    if (isPractice) {
      practice.push({
        name: u.name,
        teacher,
        totalWeeks: total,
        weekText: `第${firstWeek(u.weeksText)}周`,
        text: `${u.name}${mark}${teacher}(共${total}周)/第${firstWeek(u.weeksText)}周`,
      })
    } else {
      others.push({
        name: u.name,
        teacher,
        totalWeeks: total,
        weeksText: u.weeksText || '',
        text: `${u.name}${mark}${teacher}(共${total}周)/${u.weeksText || ''}/无`,
      })
    }
  })
  return { practice, others }
}

Page({
  data: {
    loading: true,
    error: '',
    loggedIn: false,
    sourceBadge: '', // 数据来源提示（离线快照时非空）
    today: '',     // YYYY-MM-DD，供表头今天高亮
    semester: '',
    student: null,
    termLabel: '第1学期', // 详情弹层周次行用
    activeWeek: 1,
    actualWeek: 1, // 按今天日期算出的真实当前周
    totalWeeks: 19,
    weekOptions: [],
    weekLabel: '第1周',
    rowH: ROW_H,
    gridH: MAX_SECTION * ROW_H,
    days: [],      // 表头 [{label,date,dateStr,isToday}]
    sections: [],  // 左侧节次列 [{no,t1,t2}]
    dayColumns: [[], [], [], [], [], [], []],
    unschedPractice: [], // 实践课程（实习类）：{name,teacher,totalWeeks,weekText,text}
    unschedOthers: [],   // 其它课程（跨多周等）：{name,teacher,totalWeeks,weeksText,text}
    detail: null,  // 课程详情弹层内容
    detailShow: false,
  },

  onLoad() {
    this.setData({ loggedIn: cas.hasLogin() })
    this.loadSchedule()
    sync.guideFirstUse(this, () => this.loadSchedule())
  },

  /**
   * 从登录页返回时自动重载：登录页走云函数同步，成功后 saveLocalData 会自增
   * sync.getDataVersion()；onLoad 时记下版本，这里比对，变了就重读缓存渲染。
   * （setStorageSync 不会触发 onLoad，navigateBack 也不会重跑 onLoad）
   */
  onShow() {
    if (this._dataVersion === undefined) {
      this._dataVersion = sync.getDataVersion()
      return
    }
    if (this._dataVersion !== sync.getDataVersion()) {
      this._dataVersion = sync.getDataVersion()
      this.loadSchedule()
    }
  },

  loadSchedule() {
    // 缓存优先：localData → 代理 /api/schedule（开发调试）→ 内置快照兜底
    this.setData({ loading: true, error: '', loggedIn: cas.hasLogin() })
    const that = this
    sync.loadDataFor(this, 'schedule', (page, data, badge) => {
      that.applyScheduleData(data, badge)
    }).catch(() => {
      that.setData({ loading: false, error: '暂无可用数据' })
    })
  },

  /** 统一处理课表数据（来自缓存、云函数或空快照），badge 非空时页面顶部显示数据来源提示 */
  applyScheduleData(data, badge) {
    if (!data) {
      this.raw = {}
      this.setData({
        loading: false,
        error: '暂无数据，请登录后同步',
        sourceBadge: '',
        semester: '',
        student: null,
        days: [],
        sections: [],
        dayColumns: [[], [], [], [], [], [], []],
        unschedPractice: [],
        unschedOthers: [],
      })
      return
    }
    const d = data
    this.raw = d
    // 学期元信息优先级：data.semester（本次构建输出）→ localData.config（N2154 真实值）
    //   → build.SEMESTER 内置 fallback（'2026-08-31'/19）
    const termCfg = sync.loadTermConfig()
    const totalWeeks = (d.semester && d.semester.totalWeeks) || termCfg.semesterTotalWeeks || 19
    const startDate = (d.semester && d.semester.startDate) || termCfg.semesterStartDate || ''
    const weekOptions = []
    for (let i = 1; i <= totalWeeks; i++) weekOptions.push(`第${i}周`)
    const today = fmtDate(new Date())
    const actualWeek = this.weekOfDate(today, startDate, totalWeeks)
    const sections = []
    for (let n = 1; n <= MAX_SECTION; n++) {
      const t = (d.sectionTimes && d.sectionTimes[n]) || null
      sections.push({ no: n, t1: (t && t[0]) || '', t2: (t && t[1]) || '' })
    }
    const grouped = splitUnscheduled(d.unscheduled)
    // 只把有值的字段放进 setData（undefined 写入 data 会触发 Console 报错/渲染异常）
    const payload = {
      loading: false,
      today,
      semester: (d.semester && d.semester.name) || '',
      student: d.student || null, // 缺失时显式 null，绝不写 undefined
      termLabel: `第${(d.semester && d.semester.term) || 1}学期`,
      totalWeeks,
      weekOptions,
      actualWeek,
      sections,
      activeWeek: actualWeek,
      unschedPractice: grouped.practice,
      unschedOthers: grouped.others,
      sourceBadge: badge || '',
    }
    Object.keys(payload).forEach(function (k) {
      if (payload[k] === undefined) delete payload[k]
    })
    this.setData(payload)
    this.buildGrid(startDate)
  },

  /** 今天属于第几周（以学期第一天为第1周周一） */
  weekOfDate(dateStr, startDate, totalWeeks) {
    if (!startDate) return 1
    const start = new Date(startDate + 'T00:00:00')
    const cur = new Date(dateStr + 'T00:00:00')
    const diffDays = Math.floor((cur - start) / 86400000)
    const w = Math.floor(diffDays / 7) + 1
    if (w < 1) return 1
    if (w > totalWeeks) return totalWeeks
    return w
  },

  buildGrid(startDateArg) {
    const data = this.raw || {}
    const week = this.data.activeWeek || 1
    // 学期开始日期：参数（applyScheduleData 传入，含 localData.config 兜底）→
    //   data.semester.startDate → sync.loadTermConfig()（N2154 真实值 → 内置 fallback）
    const start = startDateArg
      || (data.semester && data.semester.startDate)
      || sync.loadTermConfig().semesterStartDate
    if (!start) return

    // 表头：周一~周日 + 日期，今天高亮
    const days = []
    for (let d = 1; d <= 7; d++) {
      const dt = new Date(start + 'T00:00:00')
      dt.setDate(dt.getDate() + (week - 1) * 7 + (d - 1))
      const dateStr = fmtDate(dt)
      days.push({
        label: WEEKDAY_HEAD[d - 1],
        date: `${pad2(dt.getMonth() + 1)}/${pad2(dt.getDate())}`,
        dateStr,
        isToday: dateStr === this.data.today,
      })
    }

    // 课程卡（绝对定位，跨节次悬浮；携带详情弹层所需字段）
    const cols = [[], [], [], [], [], [], []]
    const seen = new Set()
    // courses 为空/缺失时正常渲染空网格，不报错
    ;(Array.isArray(data.courses) ? data.courses : []).forEach((c) => {
      if (!c) return
      const dayIdx = (c.day || 1) - 1
      if (dayIdx < 0 || dayIdx > 6) return
      // 周次过滤 + 数据异常兜底：
      // 正常数据 c.weeks 是非空数字数组，命中当前周 → active=true（本周卡，正常高亮）。
      // 兜底：某条课 weeks 缺失/为空数组（云端数据异常）时，不要让它整学期「消失」——
      //   按「与当前周无关但存在」处理：active=false，课程卡照常渲染（灰显 + [非本周]），
      //   显示出来比藏起来好，用户至少看得到这门课存在。
      const hasWeeks = Array.isArray(c.weeks) && c.weeks.length > 0
      const active = hasWeeks ? c.weeks.indexOf(week) >= 0 : false
      const s = c.sectionStart || 1
      const e = c.sectionEnd || s
      const key = `${c.name}|${dayIdx}|${s}|${e}|${c.weeksText}|${c.location}`
      if (seen.has(key)) return
      seen.add(key)
      cols[dayIdx].push({
        key,
        name: c.name,
        location: c.location || '',
        teacher: c.teacher || '',
        teacherTitle: c.teacherTitle || '',
        credit: c.credit,
        category: c.category || '',
        type: c.type || '',
        weeksText: c.weeksText || '',
        sectionStart: s,
        sectionEnd: e,
        dayIdx,
        dayLabel: WEEKDAY_HEAD[dayIdx],
        active,
        color: PALETTE[colorIndexOf(c.name)],
        top: (s - 1) * ROW_H,
        height: (e - s + 1) * ROW_H - 4,
      })
    })
    // 灰卡(非本周)在下层，本周卡在上层；同层按节次排
    cols.forEach((arr) => arr.sort((a, b) => (a.active === b.active ? a.top - b.top : a.active ? 1 : -1)))

    this.setData({ days, dayColumns: cols, weekLabel: `第${week}周` })
  },

  onWeekPick(e) {
    const w = (parseInt(e.detail.value, 10) || 0) + 1
    this.setData({ activeWeek: w })
    this.buildGrid()
  },

  onWeekMinus() {
    const w = Math.max(1, this.data.activeWeek - 1)
    this.setData({ activeWeek: w })
    this.buildGrid()
  },

  onWeekPlus() {
    const w = Math.min(this.data.totalWeeks, this.data.activeWeek + 1)
    this.setData({ activeWeek: w })
    this.buildGrid()
  },

  onBackToday() {
    if (this.data.activeWeek !== this.data.actualWeek) {
      this.setData({ activeWeek: this.data.actualWeek })
      this.buildGrid()
    }
  },

  // ── 课程详情弹层 ──
  onCourseTap(e) {
    const card = e.currentTarget.dataset.card
    if (!card) return
    this.setData({ detail: card, detailShow: true })
  },

  onDetailClose() {
    this.setData({ detailShow: false })
  },

  // 遮罩内白卡片拦截冒泡
  noop() {},

  // ── 顶栏独立入口（数据各自同步，不与课表合并）──
  onGoGrades() {
    wx.navigateTo({
      url: '/pages/grades/grades',
      fail: function () { wx.showToast({ title: '请返回首页重试', icon: 'none' }) },
    })
  },

  onGoGxk() {
    wx.navigateTo({
      url: '/pages/gxk/gxk',
      fail: function () { wx.showToast({ title: '请返回首页重试', icon: 'none' }) },
    })
  },

  onGoExams() {
    wx.navigateTo({
      url: '/pages/exams/exams',
      fail: function () { wx.showToast({ title: '请返回首页重试', icon: 'none' }) },
    })
  },

  // ── 同步课表：小程序内登录教务直抓（未登录引导去登录页）──
  onSyncSchedule() {
    // runSyncFlow 在用户取消/失败时 reject，这里兜底吞掉避免未处理的 Promise 拒绝
    sync.runSyncFlow(this, '课表', () => this.loadSchedule()).catch(function () {})
  },

  // ── 设置页入口 ──
  onOpenSettings() {
    wx.navigateTo({
      url: '/pages/settings/settings',
      fail: function () { wx.showToast({ title: '请返回首页重试', icon: 'none' }) },
    })
  },

  // ── 未登录空态：拉起登录入口（用户反馈选「先逛逛/暂不」后无重登入口） ──
  onGoLogin() {
    wx.navigateTo({
      url: '/pages/login/login',
      fail: function () { wx.showToast({ title: '请返回首页重试', icon: 'none' }) },
    })
  },

  // ── Cookie 导入同步：电脑浏览器复制 Cookie，云函数跳过 CAS 直接抓取 ──
  onCookieSync() {
    wx.navigateTo({
      url: '/pages/cookieimport/cookieimport',
      fail: function () { wx.showToast({ title: '请返回首页重试', icon: 'none' }) },
    })
  },

})
