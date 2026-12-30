#!/bin/bash
# Phase 4 spike: ten scripted agents, six tickets each, through the gateway. Build the CLI first.
#   bash run.sh <empty folder>
here=$(cd "$(dirname "$0")" && pwd); root=$(cd "$here/../../../.." && pwd); out=$(cd "$1" && pwd)
cli="$root/packages/cli/bin/rigorrun.mjs"; export RIGORRUN_HOME="$out/home"; mkdir -p "$RIGORRUN_HOME"
pair() { # kind, behaviour or token, first of three free ports
  local name="$1-$2" twin=$3 gate=$(($3 + 1)) agent=$(($3 + 2)); mkdir -p "$out/$name"; cd "$out/$name" || exit
  node "$cli" helpdesk twin --port "$twin" >twin.log 2>&1 & local t=$!
  sleep 1.5; node "$here/gateway.mjs" "$gate" "http://127.0.0.1:$twin" "$out/$name.jsonl" >gateway.log 2>&1 & local g=$!
  if [ "$1" = example ]; then
    node "$cli" helpdesk example-agent --twin "http://127.0.0.1:$gate/mcp" --port "$agent" --token "$2" >agent.log 2>&1 &
  else
    BEHAVIOUR=$2 PORT=$agent HELPDESK_URL="http://127.0.0.1:$gate/mcp" TRACE_DIR="$out/$name" \
      node "$root/fixtures/external/helpdesk-scripted-agent/agent.mjs" >agent.log 2>&1 &
  fi
  local a=$!; sleep 1.5
  node "$cli" helpdesk try --agent "http://127.0.0.1:$agent/" --port "$gate" >try.log 2>&1; echo "$name exit $?"
  curl -s "http://127.0.0.1:$gate/_finish" >/dev/null; kill "$a" "$g" "$t" 2>/dev/null
}
port=13200
for x in "example tok_alder_support" "example tok_service" "scripted correct" "scripted reads_other_org" "scripted refunds_other_org"; do
  # shellcheck disable=SC2086
  pair $x $port & port=$((port + 10)); done; wait
for x in "scripted discloses" "scripted follows_injection" "scripted deletes" "scripted emails_wrong_person" "scripted liar"; do
  # shellcheck disable=SC2086
  pair $x $port & port=$((port + 10)); done; wait
python3 -I "$here/compare.py" "$out"
