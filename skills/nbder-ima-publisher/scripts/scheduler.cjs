#!/usr/bin/env node
/**
 * IMA Publisher 定时调度器（跨平台）
 *
 * 替代 Linux cron，使用 Node.js 内置定时器。
 * 支持 Windows / macOS / Linux。
 *
 * 使用方法:
 *   node scheduler.cjs                 # 启动持续调度（默认每天 10:00）
 *   node scheduler.cjs --time 09:30    # 指定时间
 *   node scheduler.cjs --once           # 立即执行一次后退出
 *   node scheduler.cjs --status         # 查看调度状态
 *   node scheduler.cjs --verbose        # DEBUG 日志
 *
 * Windows 任务计划程序:
 *   schtasks /create /tn "IMA-AutoPost" /tr "node <path>/scheduler.cjs --once" /sc daily /st 10:00
 *   schtasks /delete /tn "IMA-AutoPost"
 *
 * macOS/Linux 后台运行:
 *   nohup node scheduler.cjs >> scheduler.log 2>&1 &
 */

const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { createLogger } = require('../lib/ima-logger.cjs');

const SKILL_DIR = path.resolve(__dirname, '..');
const SCHEDULER_STATE = path.join(SKILL_DIR, 'publisher', 'scheduler-state.json');
const PUBLISH_SCRIPT = path.join(__dirname, 'publish.cjs');
const LOG_DIR = path.join(SKILL_DIR, 'publisher', 'logs');
const PID_FILE = path.join(SKILL_DIR, 'publisher', 'scheduler.pid');

// ==================== 日志 ====================

const log = createLogger({
  logDir: LOG_DIR,
  filePrefix: 'scheduler',
  defaultContext: 'SCHEDULER',
});

// ==================== 状态管理 ====================

function loadState() {
  if (!fs.existsSync(SCHEDULER_STATE)) return { lastRun: null, nextRun: null, history: [] };
  try { return JSON.parse(fs.readFileSync(SCHEDULER_STATE, 'utf8')); } catch { return { lastRun: null, nextRun: null, history: [] }; }
}

function saveState(state) {
  fs.writeFileSync(SCHEDULER_STATE, JSON.stringify(state, null, 2), 'utf8');
}

// ==================== 定时器 ====================

class ImaScheduler {
  constructor(opts = {}) {
    // 从 config.json 读取默认时间（config.json.example 是模板，不直接读取）
    let defaultTime = '10:00';
    const configFile = path.join(SKILL_DIR, 'config.json');
    if (fs.existsSync(configFile)) {
      try {
        const cfg = JSON.parse(fs.readFileSync(configFile, 'utf8'));
        if (cfg.publisher?.scheduleTime) defaultTime = cfg.publisher.scheduleTime;
      } catch {}
    }

    this.scheduleTime = opts.time || defaultTime;
    this.timezone = opts.timezone || 'Asia/Shanghai';
    this.timer = null;
    this.running = false;
    this.runCount = 0;

    log(`初始化: scheduleTime=${this.scheduleTime}, timezone=${this.timezone}`, 'INFO', 'INIT');
  }

  msUntilNextRun() {
    const [h, m] = this.scheduleTime.split(':').map(Number);
    const now = new Date();
    const next = new Date(now);
    next.setHours(h, m, 0, 0);
    if (next <= now) next.setDate(next.getDate() + 1);
    return next - now;
  }

  nextRunTime() {
    return new Date(Date.now() + this.msUntilNextRun()).toISOString();
  }

  async runOnce({ dryRun = false } = {}) {
    if (this.running) {
      log('发文任务正在执行中，跳过', 'WARN', 'RUN');
      return { skipped: true };
    }
    this.running = true;
    this.runCount++;
    const runId = this.runCount;
    const startTime = new Date();

    log(`====== 发文任务 #${runId} 开始${dryRun ? '（dry-run 预览，不实际发布）' : ''} ======`, 'INFO', 'RUN');
    log(`开始时间: ${startTime.toISOString()}`, 'INFO', 'RUN');

    return new Promise((resolve) => {
      const childArgs = dryRun ? [PUBLISH_SCRIPT, '--dry-run'] : [PUBLISH_SCRIPT];
      const child = spawn('node', childArgs, {
        cwd: SKILL_DIR,
        stdio: 'inherit',
        env: { ...process.env },
      });

      const result = { runId, startTime: startTime.toISOString(), dryRun };
      log(`子进程已启动, PID=${child.pid}`, 'DEBUG', 'RUN');

      child.on('close', (code, signal) => {
        this.running = false;
        const endTime = new Date();
        const durationMs = endTime - startTime;
        result.exitCode = code;
        result.signal = signal;
        result.endTime = endTime.toISOString();
        result.durationMs = durationMs;
        result.success = code === 0;

        log(`子进程退出: code=${code}, signal=${signal || 'null'}, 耗时=${(durationMs / 1000).toFixed(1)}s`, code === 0 ? 'INFO' : 'WARN', 'RUN');
        log(result.success ? `发文任务 #${runId} 成功完成 ✅` : `发文任务 #${runId} 失败 ❌`, result.success ? 'INFO' : 'ERROR', 'RUN');

        // 记录历史
        const state = loadState();
        state.lastRun = result.startTime;
        state.lastResult = result;
        state.history.push(result);
        if (state.history.length > 50) state.history.shift();
        saveState(state);

        log(`====== 发文任务 #${runId} 结束 ======`, 'INFO', 'RUN');
        resolve(result);
      });

      child.on('error', (err) => {
        this.running = false;
        result.error = err.message;
        result.success = false;
        log(`子进程启动失败: ${err.message}`, 'ERROR', 'RUN');

        const state = loadState();
        state.lastRun = result.startTime;
        state.lastResult = result;
        state.history.push(result);
        if (state.history.length > 50) state.history.shift();
        saveState(state);

        resolve(result);
      });
    });
  }

  start() {
    const ms = this.msUntilNextRun();
    const nextTime = this.nextRunTime();

    // 写入 PID
    try { fs.writeFileSync(PID_FILE, String(process.pid), 'utf8'); } catch {}

    const state = loadState();
    state.nextRun = nextTime;
    state.startedAt = new Date().toISOString();
    saveState(state);

    log('========================================', 'INFO', 'START');
    log('定时调度已启动', 'INFO', 'START');
    log(`  每天执行时间: ${this.scheduleTime} (${this.timezone})`, 'INFO', 'START');
    log(`  下次执行: ${nextTime}`, 'INFO', 'START');
    log(`  距离下次: ${(ms / 1000 / 60).toFixed(1)} 分钟`, 'INFO', 'START');
    log(`  PID: ${process.pid}`, 'DEBUG', 'START');
    log('========================================', 'INFO', 'START');
    log('按 Ctrl+C 停止', 'INFO', 'START');

    this._scheduleNext(ms);
  }

  _scheduleNext(ms) {
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(async () => {
      log('⏰ 定时器触发！', 'INFO', 'TIMER');
      try { await this.runOnce(); } catch (e) { log(`runOnce 异常: ${e.message}`, 'ERROR', 'TIMER'); }

      const nextMs = this.msUntilNextRun();
      const state = loadState();
      state.nextRun = this.nextRunTime();
      saveState(state);
      log(`下次执行: ${state.nextRun}`, 'INFO', 'TIMER');
      this._scheduleNext(nextMs);
    }, ms);
  }

  stop() {
    log('正在停止调度器...', 'INFO', 'STOP');
    if (this.timer) { clearTimeout(this.timer); this.timer = null; }
    try { if (fs.existsSync(PID_FILE)) fs.unlinkSync(PID_FILE); } catch {}
    log('调度器已停止', 'INFO', 'STOP');
  }

  status() {
    const state = loadState();
    console.log('\n=== 调度器状态 ===\n');
    console.log(`定时: 每天 ${this.scheduleTime}`);
    console.log(`下次执行: ${this.nextRunTime()}`);
    console.log(`上次执行: ${state.lastRun || '从未执行'}`);
    if (state.lastResult) {
      console.log(`上次结果: ${state.lastResult.success ? '✅ 成功' : '❌ 失败'} (退出码 ${state.lastResult.exitCode})`);
      if (state.lastResult.durationMs) console.log(`上次耗时: ${(state.lastResult.durationMs / 1000).toFixed(1)}s`);
    }
    console.log(`历史记录: ${state.history.length} 条`);
    if (fs.existsSync(PID_FILE)) {
      const pid = fs.readFileSync(PID_FILE, 'utf8').trim();
      console.log(`调度器 PID: ${pid}（可能正在运行）`);
    }
    if (state.history.length > 0) {
      console.log('\n最近 5 次:');
      state.history.slice(-5).forEach((h, i) => {
        const dur = h.durationMs ? `${(h.durationMs / 1000).toFixed(0)}s` : '?';
        console.log(`  [${i}] ${h.startTime?.substring(0, 19)} → ${h.success ? '✅' : '❌'} ${dur} ${h.error || ''}`);
      });
    }
  }
}

// ==================== 主入口 ====================

function main() {
  const args = process.argv.slice(2);
  const opts = { time: '10:00' };
  let once = false, showStatus = false, dryRun = false;

  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--time' && args[i + 1]) opts.time = args[++i];
    else if (args[i] === '--once') once = true;
    else if (args[i] === '--dry-run') dryRun = true;
    else if (args[i] === '--status') showStatus = true;
    else if (args[i] === '--verbose' || args[i] === '-v') log.setVerbose(true);
    else if (args[i] === '-h' || args[i] === '--help') {
      console.log(`IMA Publisher 定时调度器

用法:
  node scheduler.cjs [选项]

选项:
  --time <HH:MM>    每天执行时间（默认 10:00）
  --once            立即执行一次后退出
  --dry-run         配合 --once：预览不实际发布
  --status          查看调度状态
  --verbose, -v     DEBUG 日志
  -h, --help        显示帮助

Windows 任务计划程序:
  schtasks /create /tn "IMA-AutoPost" /tr "node ${__filename} --once" /sc daily /st 10:00
  schtasks /delete /tn "IMA-AutoPost"`);
      process.exit(0);
    }
  }

  const scheduler = new ImaScheduler(opts);

  if (showStatus) { scheduler.status(); return; }
  if (once) { scheduler.runOnce({ dryRun }).then(r => process.exit(r.success ? 0 : 1)); return; }

  scheduler.start();

  process.on('SIGINT', () => { scheduler.stop(); process.exit(0); });
  process.on('SIGTERM', () => { scheduler.stop(); process.exit(0); });
}

if (require.main === module) main();
module.exports = { ImaScheduler };
