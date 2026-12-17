'use strict'
const build = require('./build')
const { itemsOf } = require('./parsers')

// 账号、短信、Cookie 和票据同步都使用同一条数据构建路径。
function createFetcher({ ENDPOINTS, QUERY_BODY, ELECTIVES_BODY, currentQueryBody,
  timedStep, postJwJson, fetchGradeDetails, fetchTermInfo, buildSessionTicket }) {
  /**
   * 抓取四端点（成绩/考试/选课记录 + N2154 学期信息）并构建四类数据
   * 支持复用登录探针已取到的选课记录。
   * opts.skipGradeDetails=true 时跳过同步抓成绩分项明细，由前端按需补拉；
   * opts.parallelAll=true 时将选课记录与成绩/考试/N2154 四路同时并发。
   * 课表源失败算整体失败；成绩/考试失败降级为 null 并标记 degraded；
   * N2154 失败回落内置 SEMESTER 常量，不影响整体成功。
   * 返回成功体，或课表为空的 { code:-1, msg }。
   */
  return async function fetchAndBuild(jar, budget, schedulePayload, opts) {
    const isCurrent = !!(opts && opts.scope === 'current')
    const skipGradeDetails = !!(opts && opts.skipGradeDetails)
    const parallelAll = !!(opts && opts.parallelAll && !schedulePayload)
    const electivesBody = isCurrent ? currentQueryBody(true) : ELECTIVES_BODY
    const examsBody = isCurrent ? currentQueryBody(false) : QUERY_BODY

    async function fetchSchedule() {
      try {
        const data = schedulePayload || await postJwJson(ENDPOINTS.electives, electivesBody, jar, budget)
        return itemsOf(data)
      } catch (err) {
        throw new Error('选课记录（课表源）抓取失败：' + err.message)
      }
    }
    async function fetchGrades() {
      const items = itemsOf(await postJwJson(ENDPOINTS.grades, QUERY_BODY, jar, budget))
      if (!skipGradeDetails && items.length) {
        // 不等考试与学期请求结束，明细失败时仍保留成绩列表。
        try {
          await timedStep(budget, 'gradeDetails', function () {
            return fetchGradeDetails(items, jar, budget, isCurrent ? { currentOnly: true } : null)
          })
        } catch (_) {
          console.warn('[getSchedule] 未能补充成绩明细')
        }
      }
      return items
    }

    // 登录探针给出的课表直接复用。只有导入和票据同步允许四个请求同时开始。
    let schedule
    if (!parallelAll) {
      schedule = schedulePayload ? await fetchSchedule() : await timedStep(budget, 'fetchElectives', fetchSchedule)
      budget.check()
    }
    // 等待所有请求结束后再处理过期票据，避免旧请求继续写入续期后的 Cookie。
    const [courses, grades, exams, term] = await timedStep(budget, parallelAll ? 'fetchAll' : 'fetchParallel', function () {
      return Promise.allSettled([
        parallelAll ? fetchSchedule() : schedule,
        fetchGrades(),
        postJwJson(ENDPOINTS.exams, examsBody, jar, budget).then(itemsOf),
        fetchTermInfo(jar, budget),
      ])
    })
    budget.check()
    if (courses.status === 'rejected') throw courses.reason
    const rawSchedule = courses.value || []
    const degraded = { grades: grades.status === 'rejected', exams: exams.status === 'rejected' }
    const rawGrades = degraded.grades ? null : grades.value
    const rawExams = degraded.exams ? null : exams.value
    const termInfo = term.status === 'fulfilled' ? term.value : null
    if (degraded.grades) console.warn('[getSchedule] 成绩抓取失败（降级为空）')
    if (degraded.exams) console.warn('[getSchedule] 考试抓取失败（降级为空）')

    // 真实学期起始日/总周数（N2154）覆盖内置 SEMESTER 常量；termInfo=null 时 build 内部回落内置
    const built = build.buildAll(rawSchedule, rawGrades, rawExams, termInfo)

    // 课表为空基本等于「学期常量没更新 / 教务改了学年写法 / 登录态其实无效」
    if (!built.schedule || !Array.isArray(built.schedule.courses) || built.schedule.courses.length === 0) {
      const xnmcSeen = []
      for (let i = 0; i < rawSchedule.length && xnmcSeen.length < 5; i++) {
        const v = rawSchedule[i] && rawSchedule[i].xnmc
        if (v === undefined || v === null) continue
        const s = String(v).trim()
        if (!s || xnmcSeen.indexOf(s) !== -1) continue
        xnmcSeen.push(s)
      }
      const hit = (typeof build.isCurrentTerm === 'function')
        ? rawSchedule.filter(function (it) { return build.isCurrentTerm(it) }).length
        : 0
      return {
        code: -1,
        msg: '未取到本学期课表数据（选课记录 ' + rawSchedule.length + ' 条，命中本学期 ' + hit + ' 条）；'
          + '教务返回的学年字段取值：' + (xnmcSeen.length ? xnmcSeen.join(' / ') : '（无）')
          + '；请确认本学期是否已排课，稍后重试',
      }
    }

    console.log('[getSchedule] 同步完成：课表 ' + built.schedule.courses.length
      + ' 段 / 无固定时段 ' + built.schedule.unscheduled.length
      + ' / 学期 ' + (built.schedule.semester ? built.schedule.semester.source : '?')
      + ' / 成绩 ' + (built.grades ? built.grades.courses.length : 0)
      + ' / 公选 ' + (built.gxk ? built.gxk.courses.length : 0)
      + ' / 考试 ' + (built.exams ? built.exams.exams.length : 0)
      + ' / 降级 ' + (degraded.grades ? '成绩 ' : '') + (degraded.exams ? '考试' : '')
      + ' / cookie ' + jar.names().join(','))

    return {
      code: 0,
      msg: 'success',
      data: {
        schedule: built.schedule,
        grades: built.grades,
        gxk: built.gxk,
        exams: built.exams,
        degraded: degraded,
        sessionTicket: buildSessionTicket(jar),
      },
    }
  }
}

module.exports = { createFetcher }
