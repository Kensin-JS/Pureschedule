'use strict'
const kit = require('./lib/kit')
global.getApp = () => ({ globalData: {} })
global.wx = require('./lib/wxstub').createWxStub()
const store = require('../../miniprogram/utils/local_store')
const sync = require('../../miniprogram/utils/sync')
const build = require('../../miniprogram/utils/build')
const metrics = require('../../miniprogram/utils/course_metrics')
const transfer = require('../../miniprogram/pages/compare/transfer')
const util = require('../../miniprogram/utils/schedule_util')
let current
global.Page = def => { current = def }
function page(name) {
  current = null
  const path = require.resolve('../../miniprogram/pages/' + name + '/' + name)
  delete require.cache[path]
  const helpers = require(path)
  const instance = Object.assign({}, current, {
    helpers, data: JSON.parse(JSON.stringify(current.data)),
    setData(patch) {
      this.patch = patch
      for (const key in patch) {
        const path = key.replace(/\[(\d+)\]/g, '.$1').split('.')
        let obj = this.data
        while (path.length > 1) obj = obj[path.shift()]
        obj[path[0]] = patch[key]
      }
    },
  })
  return instance
}
const event = dataset => ({ currentTarget: { dataset } })
const c = { name: '计算机', day: 1, sectionStart: 1, sectionEnd: 2, weeksText: '1-3周', weeks: [1,2,3], courseCode: 'CS' }
const sem = { yearText: '2026-2027', term: 1, startDate: '2026-08-31', totalWeeks: 19, name: '秋季' }
const termKey = sem.yearText + '-1'
const schedule = { semester: sem, courses: [c], sectionTimes: build.SECTION_TIMES }
const a = { yearText: sem.yearText, term: 1, courseName: '高数', courseCode: 'A', gp: 3, credit: 2, details: [{name: '平时', score: '80'}] }
const b = Object.assign({}, a, {courseCode:'B', details:[]})
const data = { schedule, grades: { courses: [a] }, gxk: { courses: [] }, exams: { exams: [{date:'2026-09-06'}] } }
const ok = kit.ok
function checkBuildingTimes() {
  const morning = {...c, name:'大学英语读写I', campus:'湖光校区', location:'广学楼410(多)', sectionStart:3, sectionEnd:4}
  const afternoon = {...c, name:'实验', location:'明德楼B5201', sectionStart:7, sectionEnd:8}
  const regular = {...morning, name:'常规课', location:'主楼101', day:2}
  const sample = {...schedule, courses:[morning, afternoon, regular]}
  const grid = page('index')
  grid.applyScheduleData(sample,'')
  grid.switchWeek(1)
  const [am, pm] = grid.data.dayColumns[0]
  grid.onCourseTap(event({card:am}))
  ok('广学楼卡片及详情按 10:05–11:35 连上', am.timing.cardTime === '10:05' &&
    grid.data.detail.timing.endTime === '11:35' && grid.data.detail.timing.continuous)
  ok('无校区的明德楼课程按 16:25–17:55 连上', pm.timing.cardTime === '16:25' &&
    pm.timing.endTime === '17:55' && pm.timing.continuous)
  const normal = grid.data.dayColumns[1][0].timing
  ok('其他楼与左侧节次轴保持校历时间', !normal.cardTime && normal.startTime === '10:15' &&
    normal.endTime === '11:50' && grid.data.sections[2].t1 === '10:15' && grid.data.sections[6].t1 === '16:30')
  ok('其他校区同名楼、缺少教室、其他节次不提前',
    !util.resolveCourseRange({...morning,campus:'阳江校区'}).cardTime &&
    !util.resolveCourseRange({...morning,location:''}).cardTime &&
    !util.resolveCourseRange({...c,location:'广学楼410'}).cardTime)
  ok('第 4、8 节紧接前一节，跨节课程仅调整相应边界',
    util.resolveCourseRange({...morning,sectionStart:4}).startTime === '10:50' &&
    util.resolveCourseRange({...afternoon,sectionStart:8}).startTime === '17:10' &&
    util.resolveCourseRange({...morning,sectionStart:1}).endTime === '11:35' &&
    util.resolveCourseRange({...morning,sectionEnd:6}).endTime === '16:05')
  const partner = {semester:sem, courses:[{...afternoon,location:'湖光校区 明德楼B5201'}]}
  const timeline = util.buildDayTimeline({
    dateStr:sem.startDate, todayStr:sem.startDate, nowMinutes:605,
    mySchedule:{...sem,courses:[morning]}, compareMode:true, partnerSchedule:partner,
    tempEvents:[{time:'10:06'}, {time:'11:35'}],
  })
  const [lesson, during, after, friend] = timeline.nodes
  ok('今日页准点开始、连上 90 分钟，临时安排在下课时不再冲突',
    lesson.isOngoing && lesson.remainMin === 90 && during.hasOverlap && !after.hasOverlap)
  grid._partnerSchedule = partner
  grid.setData({compareMode:true})
  grid.buildGrid()
  ok('双人课表与今日页好友课程时间一致', friend.timeText === '16:25-17:55' &&
    grid.data.dayColumns[0].find(x=>x.owner==='partner').timing.cardTime === friend.startTime)
  const wall = page('wallpaper')
  wall.applySchedule(sample)
  wall.setData({activeWeek:1})
  wall.buildPreviewGrid()
  const labels = []
  const ctx = new Proxy({fillText:t=>labels.push(t), measureText:t=>({width:t.length*20})},
    {get:(target,key)=>target[key] || (()=>{})})
  wall.drawScheduleContent(ctx,1080,2340)
  ok('壁纸预览和导出都标出提前上课时间', wall.data.dayColumns[0][0].cardTime === '10:05' &&
    labels.includes('10:05') && labels.includes('16:25') && !labels.includes('10:15'))
  grid.onMoveOnce()
  grid.onOverrideLocationInput({detail:{value:'主楼101'}})
  grid.onSaveOverride()
  ok('单次换楼恢复校历时间', grid.data.dayColumns[0][0].timing.startTime === '10:15')
  grid.switchWeek(2)
  ok('其他周仍按原教学楼时间上课',grid.data.dayColumns[0][0].timing.cardTime === '10:05')
  wx.removeStorageSync('courseOverrides')
}

function checkWallpaperAndEmptyDay() {
  const theme = require('../../miniprogram/utils/theme')
  const change = (key, value) => ({ currentTarget: { dataset: { key } }, detail: { value } })
  const wall = page('wallpaper')
  wall.applySchedule({ ...schedule, courses: [
    { ...c, day: 7, sectionStart: 9, sectionEnd: 10, location: '主楼 205', teacher: '林老师' },
    { ...c, day: 5, sectionStart: 3, sectionEnd: 4, name: '计算机网络原理与应用', location: '广学楼 101' },
  ] })
  wall.setData({ activeWeek: 1, showTeacher: true, glassMode:'full' })
  wall.buildPreviewGrid()
  ok('壁纸默认底部留白 12%，周末和第十节可见', wall.data.bottomOffset===12 && wall.data.showWeekend && wall.data.dayColumns[6][0].sectionEnd===10)
  function render(preview, width=1080, height=1800) {
    const calls=[]
    const ctx = new Proxy({
      measureText(text) {return {width:Array.from(text).length * parseInt(this.font.match(/\d+/)[0])}},
      fillText(text,x,y) { calls.push({text,x,y,font:this.font}) },
    }, {get:(obj,key)=>obj[key]||(()=>{})})
    wall.setData({ canvasW:width, canvasH:height, bgMode:'white' })
    if (preview) {
      wall._previewCanvas = {getContext:()=>ctx}
      wall.paintPreview()
      wall._previewCanvas = null
    } else {
      wall.renderWallpaperCanvas({},ctx,width,height,e=>{if(e)throw e})
    }
    return calls
  }
  const first = render(true)
  ok('壁纸预览与导出使用相同位置、字号和换行', JSON.stringify(first)===JSON.stringify(render(false)))
  ok('默认壁纸完整显示一般长度的课名、教室、教师和提前上课时间', ['计算机网络原理与应用','主楼 205','林老师','10:05'].every(t=>first.map(x=>x.text).join('').includes(t)))
  const size = calls => parseInt(calls.find(x=>x.text==='计算机').font.match(/\d+/)[0])
  wall.onLayoutChanging(change('fontScale',80))
  wall.onLayoutChanging(change('bottomOffset',21))
  const second = render(false)
  ok('缩小字号、增大底部留白后课表等比收拢，最末节不越过预留区',
    size(second)<size(first) && second.every(t=>t.y<1800*0.79) &&
    first.find(t=>t.text==='10').y > second.find(t=>t.text==='10').y)
  ok('拖动时不频繁写设置', theme.getAppearance().wallpaperFont===100)
  const right = second.find(t=>t.text==='日').x
  const left = second.find(t=>t.text==='一').x
  wall.onLayoutChanging(change('sideOffset',10))
  const narrow = render(true)
  const rightDiff = right - narrow.find(t=>t.text==='日').x
  const leftDiff = narrow.find(t=>t.text==='一').x - left
  ok('左右留白同时收窄网格且保持居中', rightDiff>0 && Math.abs(leftDiff-rightDiff)<0.01)
  ok('侧边留白不改变上下留白，预览与导出保持一致',narrow.find(t=>t.text==='10').y===second.find(t=>t.text==='10').y &&
    JSON.stringify(narrow)===JSON.stringify(render(false)))
  wall.onLayoutChange(change('topOffset',20))
  theme.invalidateAppearanceCache()
  const ap = theme.getAppearance()
  ok('松手后持久化四项壁纸选项',ap.wallpaperSide===10 && ap.wallpaperTop===20 && ap.wallpaperBottom===21 && ap.wallpaperFont===80)
  for (const [key,val] of [['fontScale',220],['topOffset',50],['bottomOffset',80],['sideOffset',60]]) wall.onLayoutChanging(change(key,val))
  ok('七列壁纸最大留白及大字号下仍有完整的十节网格', wall.data.fontScale===135 && wall.data.sideOffset===15 && wall.data.bottomOffset===25 &&
    wall.data.topOffset===38 && render(true,1080,1800).filter(t=>/^([1-9]|10)$/.test(t.text) && t.x<220).length===10)
  wall.onLayoutChanging(change('bottomOffset',0))
  wall.onLayoutChanging(change('sideOffset',0))
  ok('允许关闭底部和左右留白',wall.data.bottomOffset===0 && wall.data.sideOffset===0)
  const today = page('today')
  today.startMinuteTimer=()=>{}
  today.onLoad({})
  today.onShow()
  const date='2026-09-12'
  today.setSelectedDate(date)
  const line=today.data.emptyDayLine
  ok('空闲日默认展示鼓励语',today.data.isEmptyDay && today.data.emptyDayEncouragement && !!line)
  today.setSelectedDate('2026-09-13')
  ok('不同日期轮换文案',!!today.data.emptyDayLine && today.data.emptyDayLine!==line)
  today.setSelectedDate(date)
  today.refreshTimeline(true)
  ok('回到同一天和分钟刷新不换句',line===today.data.emptyDayLine)
  const settings=page('settings')
  settings.onToggleEncouragement({detail:{value:false}})
  theme.invalidateAppearanceCache()
  today.onShow()
  ok('切回今日页立即应用关闭设置，壁纸设置不变',!today.data.emptyDayEncouragement && theme.getAppearance().wallpaperFont===80)
  settings.onToggleEncouragement({detail:{value:true}})
  today.onShow()
  ok('重新启用后恢复当日文案',today.data.emptyDayEncouragement && today.data.emptyDayLine===line)
  theme.saveAppearance({wallpaperFont:100,wallpaperTop:24,wallpaperSide:3,wallpaperBottom:12})
}

async function run() {
  checkWallpaperAndEmptyDay()
  checkBuildingTimes()
  const next = build.semesterAt(Date.parse('2027-02-10T00:00:00Z'))
  const fall = build.semesterAt(Date.parse('2027-09-10T00:00:00Z'))
  ok('春季与秋季自动切换', next.term === 2 && next.yearText === sem.yearText && fall.term === 1 && fall.year === '2027')
  ok('周次归一化、单双周、停课和去重', build.parseWeeks('第１至８周（单周）、5周（第3周停课）').join() === '1,5,7')
  ok('拒绝未知、混合错误和越界周次', ['1,未定','0周','19-20周','1-99999999周'].every(weeksText =>
    !store.validateCustomCourse({...c,weeksText,totalWeeks:19}).ok))
  build.refreshSemester(Date.parse('2027-03-08T00:00:00Z'))
  const nextView = sync.displaySchedule(schedule)
  ok('跨学期打开时保留历史数据并提示新学期待同步', nextView.pendingTerm && nextView.semester.term===2 &&
    nextView.terms[1].courses.length===1 && schedule.semester.term===1)
  build.refreshSemester(Date.parse('2026-12-14T00:00:00Z'))
  const full = sync.saveCloudResult({code:0,data},'full').data
  const partial = sync.saveCloudResult({code:0,data:{schedule,degraded:{grades:true,exams:true}}},'full').data
  ok('同一账号降级保留上次成绩、考试和学分', !!partial.grades && !!partial.gxk && partial.exams.exams.length === 1)
  ok('降级不刷新全量同步时间和分项时间', full.config.historySyncedAt === partial.config.historySyncedAt &&
    full.config.gradesAt === partial.config.gradesAt && full.config.examsAt === partial.config.examsAt)
  let badge = ''
  await sync.loadDataFor({},'grades',(p,d,t) => { badge=t })
  ok('标明旧数据', badge.includes('未更新'))
  ok('同名不同编号不串成绩', !sync.matchDetailCourse(b,[a],[b]) &&
    !sync.mergeLocalData(full,{schedule, grades:{ courses:[b] }},'current').grades.courses[0].details.length)
  ok('无编号的同名多条拒绝猜测', !sync.matchDetailCourse({...a,courseCode:''},[a,b],[a]))
  ok('无编号的唯一名称可回填', !!sync.matchDetailCourse({...a,courseCode:''},[a],[a]))
  wx.showActionSheet = o => o.success({tapIndex:1})
  wx.showModal = o => o.success({confirm:true})
  const replaced = await sync.saveManualResult({code:0,data:{schedule,degraded:{grades:true,exams:true}}},'full')
  ok('更换账号不合并旧成绩和考试', !replaced.data.grades && !replaced.data.exams && !replaced.data.config.historySyncedAt)
  sync.saveCloudResult({code:0,data},'full')
  const idx = page('index')
  idx.applyScheduleData(schedule,'')
  idx.switchWeek(1)
  const original = idx.data.dayColumns[0][0]
  idx.onCourseTap(event({card:original}))
  idx.onMoveOnce()
  idx.onTargetWeek({detail:{value:3}})
  idx.onOverrideDayPick({detail:{value:5}})
  idx.onSaveOverride()
  ok('仅移动第一周，原始数据不被修改', !idx.data.dayColumns[0].length && c.weeks.length === 3)
  idx.switchWeek(4)
  ok('课程移动到另一周的周六', idx.data.dayColumns[5][0].active && idx.data.dayColumns[5][0].sourceWeek === 1)
  idx.switchWeek(2)
  ok('其他周保持原课', idx.data.dayColumns[0][0].active)
  idx.onCourseTap(event({card:idx.data.dayColumns[0][0]}))
  idx.onMoveOnce()
  wx.showModal = o => o.success({confirm:true})
  idx.onHideCourseFromOverride()
  ok('单次停课不影响其他周', !idx.data.dayColumns[0].length && idx._merged.courses.some(r=>r.weeks.join()==='3'))
  idx.onShowStats()
  ok('学期统计按调整后的课程计数', idx.data.stats.hours===4 && idx.data.stats.count===1 && idx.data.stats.sessions===2 &&
    idx.data.stats.free===19*70-4 && idx.data.changes.length===2)
  idx.onUndoOnce(event({key:idx.data.changes[1].key}))
  ok('停课可在统计弹窗内撤销', idx.data.dayColumns[0][0].active && idx.data.stats.hours===6)
  idx.onCloseStats()
  const other = store.effectiveCourses([c],'2026-2027-2',19)
  ok('跨学期单次修改隔离', other.courses.length===1 && other.courses[0].weeks.join()==='1,2,3')
  idx.onOpenAddCustomCourse()
  idx.setData({customFormName:'英语',customFormWeeksText:'2周',customFormNote:'私人便签'})
  let dialog
  wx.showModal = o => { dialog=o; o.success({confirm:false}) }
  idx.onSaveCustomCourse()
  ok('冲突可取消并保留表单', dialog && dialog.content.includes(c.name) && idx.data.customModalShow && !store.loadCustomCourses('').length)
  wx.showModal = o => o.success({confirm:true})
  idx.onSaveCustomCourse()
  ok('确认保留冲突，空闲不重复扣减', idx._metrics.hours===8 && idx._metrics.free===19*70-6 && idx._metrics.conflicts.length===2)
  ok('同时间不同周没有冲突', !metrics.conflicts({...c,weeks:[4]},[c]).length)
  idx.onCourseTap(event({card: idx.data.dayColumns[0][0]}))
  ok('重叠卡片可分别选择',idx.data.overlapping.length===2)
  idx.onPickOverlap(event({index:1}))
  ok('重叠课程可单独操作',idx.data.detail.isCustom)
  idx.onDetailClose()
  const wall = page('wallpaper')
  wall.applySchedule(schedule)
  wall.setData({ activeWeek:4 })
  wall.buildPreviewGrid()
  ok('壁纸自动展示临时周末课程', wall.data.showWeekend && wall.data.dayColumns[5].some(r=>r.name===c.name && r.active))
  const compare = page('compare')
  compare.refreshState()
  compare.setData({nickname:'同学'})
  compare.drawQrCode=()=>{}
  compare.onGenerateExport()
  const imported = transfer.decodeTransferCode(compare.data.transferCode)
  ok('转递包含调课与加课且不含便签', imported.ok && imported.data.courses.some(x=>x.day===6 && x.weeks.join()==='4') &&
    imported.data.courses.some(x=>x.name==='英语') && !JSON.stringify(imported.data).includes('私人便签'))
  const today = page('today')
  today.setSelectedDate('2026-09-26')
  ok('有课程安排时不生成鼓励语', !today.data.isEmptyDay && !today.data.emptyDayLine)
  ok('今日页显示已移动的课', today.data.nodes.some(n=>n.title===c.name))
  const get=wx.getStorageSync
  let reads=0
  wx.getStorageSync = k => {reads++;return get(k)}
  today.refreshTimeline(true)
  ok('分钟刷新不再读取存储或传送整份日程', reads===0 && !today.patch.nodes)
  idx.switchWeek(3)
  ok('切周复用课程和便签', reads===0, 'reads='+reads)
  wx.getStorageSync=get
  today.stopMinuteTimer=()=>{}
  today.startMinuteTimer=()=>{}
  today.data.todayStr=today.data.selectedDate='2026-09-26'
  today.onShow()
  ok('后台跨日后默认跟随今天',today.data.selectedDate===util.formatLocalDate(new Date()))
  today.data.selectedDate='2026-09-21'
  today.onShow()
  ok('主动浏览历史日时保留选中日期',today.data.selectedDate==='2026-09-21')
  const grades=page('grades')
  const goal=grades.helpers.requiredGpa
  ok('目标反算按有效绩点学分加权且向上取整',goal([a,{credit:3,gp:''}], '3.5','3').includes('3.84'))
  ok('反算给出不可达提示及输入校验',goal([a],5,1).includes('超出') && goal([a],3,0).includes('大于'))
  let done
  sync.fetchTermGradeDetailsViaTicket=()=>new Promise(resolve=>{done=resolve})
  grades.data.rows=[a,b]
  grades.onShowDetail(event({idx:0}))
  grades.onFetchTermDetails()
  grades.onHideDetail()
  grades.onShowDetail(event({idx:1}))
  done({ok:true,courses:[a]})
  await Promise.resolve()
  ok('旧请求不会写入新成绩弹窗',!grades.data.detail.detailItems.length)
  const room=page('classroom')
  let filter='A'
  room._buildQueryParams=()=>({page:1,lh:filter,weeks:[1],days:[1],sections:[1]})
  const pending=[]
  sync.queryEmptyRoomsViaCloud=params=>new Promise(resolve=>pending.push({params,resolve}))
  const result=(name,page)=>({ok:true,data:{rooms:[{name}],currentPage:page,totalPage:2}})
  room.onQueryTap()
  pending[0].resolve(result('A',1))
  await Promise.resolve()
  filter='B'
  room.onLoadMoreTap()
  ok('加载更多使用已提交条件',pending[1].params.lh==='A' && pending[1].params.page===2)
  room.onQueryTap()
  pending[2].resolve(result('B',1))
  await Promise.resolve()
  pending[1].resolve(result('A',2))
  await Promise.resolve()
  ok('过期分页回包不会混入新列表',room.data.rooms.length===1 && room.data.rooms[0].name==='B')
  wx.setStorageSync('courseOverrides',{'计算机|1|1|2|1-3周':{hidden:true}})
  ok('兼容 1.2.0 旧隐藏记录且不扩散到下一学期',store.effectiveCourses([c],termKey,19).hiddenCount===1 &&
    store.effectiveCourses([c],'2026-2027-2',19).hiddenCount===0)
  wx.removeStorageSync('courseOverrides')
  const invalid = {...c,id:'legacy1',termKey, name:'周次异常',weeksText:'待定',weeks:['待定']}
  wx.setStorageSync('customCourses',[invalid])
  const repair=page('index')
  repair.applyScheduleData(schedule,'')
  repair.onShowStats()
  ok('旧版未知周次记录保留修正入口',repair.data.unresolved.length===1 && repair.data.stats.count===1)
  repair.onRepairWeeks(event({index:0}))
  repair.setData({customFormWeeksText:'第４至６周（双周）'})
  repair.onSaveCustomCourse()
  ok('旧版错误记录可修正且不重复添加',store.loadCustomCourses(termKey).length===1 && repair._merged.courses[1].weeks.join()==='4,6')
  const write=wx.setStorageSync
  wx.setStorageSync=()=>{throw Error('storage full')}
  ok('存储出错时不会误报成功', !store.saveCustomCourse(c).ok && !store.saveCourseNote(c.name,'x').ok &&
    !store.saveCourseOverride(original.origSlotKey,{hidden:true}).ok && !sync.saveCloudResult({code:0,data},'full').ok)
  ok('外观落盘失败时保持原有设置',require('../../miniprogram/utils/theme').saveAppearance({darkMode:'dark'})===null)
  wx.setStorageSync=write
  store.saveCourseOverride(original.origSlotKey,{hidden:true})
  ok('隐藏记录只影响对应学期',store.effectiveCourses([c],termKey,19).hiddenCount===1 &&
    store.effectiveCourses([c],'2026-2027-2',19).hiddenCount===0)
  ok('时间轴在结束时移除进行中状态',util.markTime([{startMin:10,endMin:20}],'d','d',20).hasOngoing===false)
  kit.finish('课程修改、成绩和刷新回归')
}
run().catch(e=>{console.error(e);process.exitCode=1})
