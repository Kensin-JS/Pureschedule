'use strict'

// 仅替换本进程的离线桩。先暂停一个响应，验证另一个请求能否独立启动。
exports.overlap = async function (stub, waitFor, releaseOn, run) {
  const original = stub.request
  let pending = false
  let overlapped = false
  let resume
  let timer
  const latch = new Promise(resolve => { resume = resolve })
  stub.request = async function (cfg) {
    if (cfg.url.includes(waitFor)) {
      pending = true
      timer = setTimeout(resume, 800)
      await latch
      pending = false
    }
    if (cfg.url.includes(releaseOn) && pending) {
      overlapped = true
      resume()
    }
    return original(cfg)
  }
  try {
    const result = await run()
    return overlapped && result.code === 0
  } finally {
    clearTimeout(timer)
    resume()
    stub.request = original
  }
}
