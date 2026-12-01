#!/bin/bash
# IMA Publisher 沙箱恢复脚本
# 沙箱重置后执行此脚本恢复环境
# 用法：bash enable.sh

set -e

SKILL_DIR="$(cd "$(dirname "$0")/.." && pwd)"
echo "============================================"
echo "IMA Publisher 沙箱恢复"
echo "============================================"

# 1. 验证文件
echo "[1/4] 验证文件..."
for f in scripts/publish.cjs scripts/scheduler.cjs lib/ima-sdk.cjs lib/ima-logger.cjs publisher/topics.json; do
    if [ ! -f "$SKILL_DIR/$f" ]; then
        echo "  ❌ 缺少文件：$f"
        exit 1
    fi
done
echo "  ✅ 所有文件就绪"

# 2. 验证配置
echo "[2/4] 验证配置..."
if [ ! -f "$SKILL_DIR/config.json" ]; then
    echo "  ❌ 缺少 config.json，请创建并配置 publisher.ai.apiKey 和 publisher.kbMap"
    exit 1
fi
echo "  ✅ config.json 存在"

# 3. 验证 token
echo "[3/4] 验证 token..."
if [ ! -f "$SKILL_DIR/captured-qa-request.json" ]; then
    echo "  ⚠️  captured-qa-request.json 不存在（需要 MITM 抓包获取）"
    echo "     请先在 ima.copilot 项目中运行 mitm-proxy 抓取 cookie"
else
    echo "  ✅ captured-qa-request.json 存在"
fi

# 4. 启动调度器
echo "[4/4] 启动调度器..."
echo ""
echo "请选择启动方式："
echo "  A) 单次执行测试:    node scripts/publish.cjs --dry-run"
echo "  B) 持续调度（前台）: node scripts/scheduler.cjs"
echo "  C) 持续调度（后台）: nohup node scripts/scheduler.cjs >> publisher/logs/scheduler.log 2>&1 &"
echo "  D) Windows 任务计划: schtasks /create /tn \"IMA-AutoPost\" /tr \"node $SKILL_DIR/scripts/scheduler.cjs --once\" /sc daily /st 10:00"
echo ""
echo "============================================"
echo "✅ 恢复完成！"
echo "============================================"
