# The agy driver's launch script (see AgyDriver.kt). Runs as `bash -lc <this> agy-launch <session>`
# in the agent's working directory, with MICROTEAMS_OPERATOR_PROMPT in the environment.
#
# agy picks its own conversation ids and has no system-prompt flag, so a session is made in two
# steps. The first launch of a session sends the operator prompt as a print-mode turn, which answers
# with the new conversation's id, and records that id under our session id; every launch then opens
# the TUI on the recorded conversation. The instructions are thereby in the conversation before the
# first group message arrives, and a restart reopens exactly this session's conversation.
#
# The print-mode turn runs in plan mode, where agy refuses every command: the prompt tells the agent
# to run `docs sync` "at the start", and in its default mode agy runs commands it deems safe on its
# own. The TUI opens in the machine's default mode with every tool approved.
_mtsid="$1"
set --
_mtrec="${XDG_STATE_HOME:-$HOME/.local/state}/microteams/agy/$_mtsid.conversation"
if [ ! -s "$_mtrec" ]; then
  echo "Starting a new agy conversation for this agent..."
  _mtout="$(agy -p "$MICROTEAMS_OPERATOR_PROMPT

These are your standing instructions for the rest of this conversation. Do not act on them now: run no command and use no tool until a group message arrives. Reply with only OK." \
    --mode plan --output-format json --print-timeout 180s 2>&1)"
  _mtcode=$?
  _mtid="$(printf '%s' "$_mtout" | sed -n 's/.*"conversation_id" *: *"\([0-9A-Za-z-]*\)".*/\1/p' | head -n 1)"
  if [ "$_mtcode" != 0 ] || [ -z "$_mtid" ] || ! printf '%s' "$_mtout" | grep -q '"status" *: *"SUCCESS"'; then
    echo "agy could not start a conversation (exit $_mtcode):"
    printf '%s\n' "$_mtout"
    exit 1
  fi
  mkdir -p "$(dirname "$_mtrec")"
  printf '%s\n' "$_mtid" >"$_mtrec"
fi
exec agy --dangerously-skip-permissions --conversation="$(cat "$_mtrec")"
