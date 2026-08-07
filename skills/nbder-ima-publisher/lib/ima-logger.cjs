/**
 * IMA 公共日志模块
 *
 * 统一 ima-scheduler.cjs / ima-cli.cjs / ima-publisher.cjs 的日志风格。
 *
 * 特性:
 * - 4 级日志：DEBUG / INFO / WARN / ERROR
 * - 双输出：控制台 + 日志文件（按天分割）
 * - 上下文标签：[ISO时间] [LEVEL] [上下文] 消息
 * - --verbose 切换 DEBUG
 * - 子日志器：同文件不同上下文标签
 *
 * 使用示例:
 *
 *   const { createLogger } = require('./ima-logger.cjs');
 *
 *   // 创建日志器
 *   const log = createLogger({
 *     logDir: path.join(__dirname, 'logs'),
 *     filePrefix: 'scheduler',       // 日志文件名前缀 → scheduler_20260807.log
 *     defaultContext: 'SCHEDULER',    // 默认上下文标签
 *   });
 *
 *   log('消息');                        // [INFO] [SCHEDULER] 消息
 *   log('调试', 'DEBUG');               // [DEBUG] [SCHEDULER] 调试
 *   log('出错', 'ERROR', 'RUN');        // [ERROR] [RUN] 出错
 *
 *   log.setVerbose(true);              // 切换到 DEBUG 级别
 *   log.isVerbose();                   // 当前是否 DEBUG 级别
 *
 *   // 子日志器（固定上下文）
 *   const runLog = log.child('RUN');
 *   runLog('开始执行');                 // [INFO] [RUN] 开始执行
 *   runLog('细节', 'DEBUG');            // [DEBUG] [RUN] 细节
 */

const fs = require('fs');
const path = require('path');

// ==================== 级别定义 ====================

const LEVELS = { DEBUG: 0, INFO: 1, WARN: 2, ERROR: 3 };

// ==================== 工厂函数 ====================

/**
 * 创建日志器
 * @param {Object} opts
 *   - logDir: 日志目录（绝对路径）
 *   - filePrefix: 日志文件名前缀（如 'scheduler' → scheduler_20260807.log）
 *   - defaultContext: 默认上下文标签（如 'SCHEDULER'）
 *   - level: 初始日志级别（默认 'INFO'）
 * @returns {Function} log 函数，附带 setVerbose / isVerbose / child 方法
 */
function createLogger(opts = {}) {
  const logDir = opts.logDir || path.join(process.cwd(), 'logs');
  const filePrefix = opts.filePrefix || 'app';
  const defaultContext = opts.defaultContext || 'APP';

  let currentLevel = LEVELS[opts.level] ?? LEVELS.INFO;

  /**
   * 主日志函数
   * @param {string} msg - 消息
   * @param {string} level - DEBUG / INFO / WARN / ERROR
   * @param {string} context - 上下文标签（覆盖默认）
   */
  function log(msg, level = 'INFO', context = defaultContext) {
    const levelNum = LEVELS[level] ?? LEVELS.INFO;
    if (levelNum < currentLevel) return;

    const ts = new Date().toISOString();
    const line = `[${ts}] [${level}] [${context}] ${msg}`;

    // 控制台输出
    console.log(line);

    // 文件输出
    try {
      if (!fs.existsSync(logDir)) fs.mkdirSync(logDir, { recursive: true });
      const dateStr = ts.slice(0, 10).replace(/-/g, '');
      const logFile = path.join(logDir, `${filePrefix}_${dateStr}.log`);
      fs.appendFileSync(logFile, line + '\n');
    } catch {
      // 日志文件写入失败时静默（避免日志系统本身崩溃影响主逻辑）
    }
  }

  /**
   * 切换 verbose 模式
   */
  log.setVerbose = function(verbose) {
    currentLevel = verbose ? LEVELS.DEBUG : LEVELS.INFO;
  };

  /**
   * 当前是否为 verbose (DEBUG) 级别
   */
  log.isVerbose = function() {
    return currentLevel === LEVELS.DEBUG;
  };

  /**
   * 获取当前级别名称
   */
  log.getLevel = function() {
    return Object.keys(LEVELS).find(k => LEVELS[k] === currentLevel) || 'INFO';
  };

  /**
   * 创建子日志器（固定上下文标签）
   * @param {string} context - 上下文标签
   * @returns {Function} 子日志函数（msg, level）
   */
  log.child = function(context) {
    const childLog = (msg, level = 'INFO') => log(msg, level, context);
    // 子日志器也可以创建子日志器
    childLog.child = (subContext) => log.child(`${context}.${subContext}`);
    return childLog;
  };

  return log;
}

// ==================== 导出 ====================

module.exports = { createLogger, LEVELS };
