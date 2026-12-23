#!/usr/bin/env bash
# 音频字幕播放器 — 启动脚本
# 用法：./启动.sh          （首次运行需先配置 API Key）
#      ./启动.sh --stop   停止服务
#      ./启动.sh --restart 强制重启（更新代码后用）

cd "$(dirname "$0")" || exit 1
PORT="${ASR_PORT:-8760}"
PIDFILE=".server.pid${ASR_PORT:+.$ASR_PORT}"
LOGFILE="server.log"

# 读取本机 server.py 声明的代码版本
code_version(){
  grep -o 'CODE_VERSION = "[^"]*"' server.py 2>/dev/null | head -1 | cut -d'"' -f2
}

# 端口占用检测：优先用 ss 反查持有端口的真实 PID
port_owner(){
  ss -ltnp 2>/dev/null | grep "127.0.0.1:$PORT" | grep -o 'pid=[0-9]*' | head -1 | cut -d= -f2
}
port_busy(){
  ss -ltn 2>/dev/null | grep -q "127.0.0.1:$PORT"
}

# 查询当前运行实例的代码版本
running_code_version(){
  python3 - "$PORT" <<'PY' 2>/dev/null
import json,sys,urllib.request
op=urllib.request.build_opener(urllib.request.ProxyHandler({}))
try:
    j=json.loads(op.open("http://127.0.0.1:%s/api/config"%sys.argv[1],timeout=5).read())
    print(j.get("codeVersion","") or "unknown")
except Exception:
    print("")
PY
}

stop(){
  if [ -f "$PIDFILE" ]; then
    PID=$(cat "$PIDFILE")
    if kill -0 "$PID" 2>/dev/null; then
      kill "$PID" 2>/dev/null && echo "已停止服务 (PID $PID)"
      sleep 1
    else
      rm -f "$PIDFILE"
    fi
  fi
  # PID 文件可能过期（进程在其他会话），再用端口反查兜底
  OWNER=$(port_owner)
  if [ -n "$OWNER" ] && kill -0 "$OWNER" 2>/dev/null; then
    kill "$OWNER" 2>/dev/null && echo "已停止端口占用进程 (PID $OWNER)"
    sleep 1
  fi
  if port_busy; then
    echo "警告：端口 $PORT 仍被占用，可能是另一个会话启动的旧服务。"
    echo "  该进程对当前会话不可见，无法从此脚本结束。"
    echo "  可选方案："
    echo "    1) 换端口启动：ASR_PORT=8770 ./启动.sh"
    echo "       然后浏览器访问 http://127.0.0.1:8770"
    echo "    2) 在旧服务所在会话里手动停止它"
    echo "  注意：新功能需要在新端口上才能生效。"
    return 1
  fi
  rm -f "$PIDFILE"
  echo "服务已停止"
  return 0
}

case "$1" in
  --stop) stop; exit $? ;;
  --restart) stop || exit 1 ;;
esac

# 首次运行：写入 API Key 配置
if [ ! -f ".apikey" ]; then
  echo "首次运行，需要配置 MiniMax API Key"
  echo "（获取地址：https://platform.minimax.cn → 用户中心 → 接口密钥）"
  read -r -p "请输入 API Key（sk-...）: " KEY
  [ -z "$KEY" ] && { echo "未输入，已退出"; exit 1; }
  echo "$KEY" > .apikey
  chmod 600 .apikey
  echo "已保存到 .apikey（可随时删除后重新配置）"
  echo
fi

PY=""
for c in python3 python; do
  command -v "$c" >/dev/null 2>&1 && { PY="$c"; break; }
done
[ -z "$PY" ] && { echo "未找到 python3，请先安装 Python 3.8+"; exit 1; }

command -v ffmpeg >/dev/null 2>&1 || { echo "未找到 ffmpeg，请先安装（用于长音频切片）"; exit 1; }

# 已在运行则检查是否为最新代码
if port_busy; then
  LOCAL_V=$(code_version)
  RUN_V=$(running_code_version)
  if [ "$LOCAL_V" = "$RUN_V" ] && [ -n "$LOCAL_V" ]; then
    echo "服务已在运行：http://127.0.0.1:$PORT"
    echo "代码版本：$RUN_V"
    exit 0
  fi
  echo "检测到服务在运行，但代码版本不一致"
  echo "  本地代码版本：${LOCAL_V:-未知}"
  echo "  运行中版本：  ${RUN_V:-未知}"
  echo "正在重启以加载新代码…"
  stop || exit 1
fi

export MINIMAX_API_KEY
MINIMAX_API_KEY=$(cat .apikey)
nohup "$PY" server.py --port "$PORT" >> "$LOGFILE" 2>&1 &
echo $! > "$PIDFILE"

sleep 2
if kill -0 "$(cat "$PIDFILE")" 2>/dev/null; then
  echo "========================================================"
  echo "  音频字幕播放器已启动"
  echo "  请用浏览器打开：  http://127.0.0.1:$PORT"
  echo "  停止服务：        ./启动.sh --stop"
  echo "  重启服务：        ./启动.sh --restart"
  echo "========================================================"
  echo "代码版本：$(code_version)"
  echo "首次使用：点击左侧「扫描文件夹」输入音频所在目录的绝对路径"
  echo "（浏览器安全限制，拖拽时需服务端配合识别真实路径）"
else
  echo "启动失败，请查看 $LOGFILE"
  tail -20 "$LOGFILE"
  exit 1
fi
