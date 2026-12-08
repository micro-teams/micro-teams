/*
 *  Description: The agy driver — Antigravity CLI, peer of Claude, Codex, pi and dsh. Like the others
 *               it is exactly two things: the argv that launches/resumes an agy session, and the
 *               applet (agy.js) that reads its terminal. Which account and model agy uses is the
 *               machine operator's concern (agy's own sign-in), exactly as Claude's auth is — the
 *               backend stays model-agnostic.
 *
 *               agy mints its own conversation ids and has no system-prompt flag, so the launch
 *               script (resources/drivers/agy-launch.sh) creates the conversation itself: the first
 *               launch of a session sends the operator prompt in a print-mode turn, records the
 *               conversation id agy answers with under our session id, and every launch opens the
 *               TUI on that conversation.
 *
 *               A viewer may call the applet's `compact` (agy's /compact; viewerCommands).
 *
 *               AgyDriver: name, appletSource, viewerCommands, command(sessionId, cwd, resume).
 *               Example: driver.command("s1", "~/work", resume = false)
 *                        -> ["bash", "-lc", "<cd ~/work; agy-launch.sh>", "agy-launch", "s1"]
 *
 *  Author(s):
 *      Nictheboy Li    <nictheboy@outlook.com>
 *
 */

package app.microteams.agent.driver

import app.microteams.agent.AppletStore
import org.springframework.stereotype.Component

@Component
class AgyDriver(private val appletStore: AppletStore) : AgentDriver {
    override val name = "agy"

    override val appletSource: String by lazy { appletStore.require("agy.js") }

    /** The agy applet's `compact` (agy's /compact). */
    override val viewerCommands = listOf("compact")

    private val launchScript: String by lazy {
        AgyDriver::class.java.getResourceAsStream("/drivers/agy-launch.sh")!!.bufferedReader().use {
            it.readText()
        }
    }

    /**
     * Launch (or resume) one agy session. The script keeps agy's conversation id under [sessionId],
     * so it creates the conversation when the id is new and reopens it when it is not; [resume]
     * needs no flag — the same create-or-resume contract pi's `--session-id` has.
     *
     * The operator prompt rides in MICROTEAMS_OPERATOR_PROMPT and the session id as the script's
     * first argument rather than spliced into it. The cwd is entered first because agy keeps its
     * folder trust per directory, and because it may not exist yet on a fresh machine.
     */
    override fun command(sessionId: String, cwd: String?, resume: Boolean): List<String> {
        var inner =
            "export MICROTEAMS_OPERATOR_PROMPT=${shellQuote(OperatorPrompt.TEXT)}\n" + launchScript
        if (cwd != null) inner = enterCwd(cwd) + "\n" + inner
        return listOf("bash", "-lc", onTmuxPath + inner, "agy-launch", sessionId)
    }
}
