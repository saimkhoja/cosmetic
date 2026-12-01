# Sourced by the backup tests: a stand-in for R2 (moto_server, `pip install "moto[server]"`) on a free port, with the
# aws CLI pointed at it. start_s3 <tmpdir> sets R2_ENDPOINT and MOTO_PID; the caller kills MOTO_PID when done.
# s3_available: whether moto_server and the aws CLI are installed (in CI they must be).
s3_available() {
  command -v moto_server >/dev/null && command -v aws >/dev/null && return 0
  if [[ -n ${CI:-} ]]; then echo "FAIL: moto_server and the aws CLI are needed for the backup tests"; exit 1; fi
  return 1
}
start_s3() {
  local port
  port=$(python3 -c 'import socket; s=socket.socket(); s.bind(("127.0.0.1", 0)); print(s.getsockname()[1])')
  moto_server -p "$port" > "$1/moto.log" 2>&1 & MOTO_PID=$!
  for _ in $(seq 1 50); do curl -s "http://127.0.0.1:$port" >/dev/null && break; sleep 0.2; done
  export AWS_ACCESS_KEY_ID=test AWS_SECRET_ACCESS_KEY=test AWS_DEFAULT_REGION=us-east-1 AWS_EC2_METADATA_DISABLED=true
  export R2_ENDPOINT=http://127.0.0.1:$port
}
