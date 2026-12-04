// utils/share.js —— 全站统一转发/朋友圈分享配置（严格 ES5，不含任何用户隐私数据）

var SHARE_TITLE = '无印简化课表 - 海大课表、成绩、空教室查询'
var SHARE_PATH = '/pages/index/index'
var SHARE_CARD_IMAGE = '/images/share-card.png'
var SHARE_TIMELINE_IMAGE = '/images/share-timeline.png'

/**
 * 构建右上角转发给朋友 / button[open-type=share] 的统一配置
 * 固定使用无隐私空课表封面图与首页路径，避免泄漏个人课表或成绩截图
 */
function getShareAppMessage() {
  return {
    title: SHARE_TITLE,
    path: SHARE_PATH,
    imageUrl: SHARE_CARD_IMAGE,
  }
}

/**
 * 构建右上角分享到朋友圈的统一配置（1:1 居中 Logo 图）
 */
function getShareTimeline() {
  return {
    title: SHARE_TITLE,
    imageUrl: SHARE_TIMELINE_IMAGE,
  }
}

module.exports = {
  SHARE_TITLE: SHARE_TITLE,
  SHARE_PATH: SHARE_PATH,
  SHARE_CARD_IMAGE: SHARE_CARD_IMAGE,
  SHARE_TIMELINE_IMAGE: SHARE_TIMELINE_IMAGE,
  getShareAppMessage: getShareAppMessage,
  getShareTimeline: getShareTimeline,
}
