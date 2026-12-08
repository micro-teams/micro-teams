/*
 *  Description: The agy driver, with its launch script run for real by bash against a stand-in
 *               `agy` on PATH that records every argv it is called with. This is the contract with
 *               agy that matters and that no other test can see: a new session is created by one
 *               plan-mode print turn carrying the operator prompt, its conversation id is recorded
 *               under our session id, the TUI is opened on exactly that conversation, a restart
 *               reopens it without a second print turn, and a failed print turn stops the launch
 *               with agy's own output instead of opening a conversation that does not exist.
 *
 *  Author(s):
 *      Nictheboy Li    <nictheboy@outlook.com>
 *
 */

package app.microteams.agent

import app.microteams.agent.driver.AgyDriver
import java.io.File
import java.nio.file.Files
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

class AgyLaunchScriptTest {
    private val driver = AgyDriver(AppletStore(""))

    private val conversation = "3ba6bf11-24c0-4bab-ad7b-c941d0470375"

    /** What agy 1.5 prints for `-p … --output-format json`, on one line. */
    private val success =
        "{\"conversation_id\":\"$conversation\",\"status\":\"SUCCESS\",\"response\":\"OK\\n\"," +
            "\"duration_seconds\":2.7,\"num_turns\":1}"

    private val home = Files.createTempDirectory("agy-launch").toFile()
    private val bin = File(home, "bin").apply { mkdirs() }
    private val calls = File(home, "calls")

    /**
     * A stand-in `agy`: appends its argv (one argument per line, an `--end--` line after each call)
     * to [calls], prints [answer] and exits with [code] when called with `-p`, and otherwise just
     * returns — the TUI launch is `exec`'d, so its return ends the script.
     */
    private fun standInAgy(answer: String, code: Int = 0) {
        val out = File(home, "agy.answer").apply { writeText(answer) }
        File(bin, "agy").apply {
            writeText(
                "#!/bin/bash\n{ printf '%s\\n' \"\$@\"; echo --end--; } >> '${calls.path}'\n" +
                    "if [ \"\$1\" = -p ]; then cat '${out.path}'; exit $code; fi\n",
            )
            setExecutable(true)
        }
    }

    /** Launch session [sid] once; returns (exit code, output). */
    private fun launch(sid: String = "sess-1"): Pair<Int, String> {
        // The command is `bash -lc`, and a login shell rebuilds PATH from the profile — the way the
        // real `agy` (in ~/.local/bin) is found on a machine. So the stand-in goes on PATH the same
        // way: through this HOME's profile.
        File(home, ".bash_profile").writeText("export PATH='${bin.path}':\"\$PATH\"\n")
        val pb = ProcessBuilder(driver.command(sid, File(home, "work").path, resume = false))
        pb.environment().apply {
            put("HOME", home.path)
            put("XDG_STATE_HOME", File(home, "state").path)
        }
        val p = pb.redirectErrorStream(true).start()
        val log = p.inputStream.bufferedReader().readText()
        return p.waitFor() to log
    }

    /** Each recorded call's argv. */
    private fun calls(): List<List<String>> =
        if (!calls.exists()) emptyList()
        else
            calls
                .readText()
                .split("--end--\n")
                .filter { it.isNotEmpty() }
                .map { it.removeSuffix("\n").split("\n") }

    private fun record(sid: String) = File(home, "state/microteams/agy/$sid.conversation")

    @Test
    fun driverIsNamedAgyAndServesTheBundledApplet() {
        assertEquals("agy", driver.name)
        assertTrue(driver.appletSource.contains("screenReady"), "should be the real bundled applet")
    }

    @Test
    fun aViewerMayCompact() {
        assertEquals(listOf("compact"), driver.viewerCommands)
    }

    @Test
    fun aNewSessionSendsThePromptInPlanModeThenOpensThatConversation() {
        standInAgy(success)
        val (code, log) = launch()
        assertEquals(0, code, log)
        val (print, tui) = calls().also { assertEquals(2, it.size, log) }
        assertEquals("-p", print[0])
        val prompt = print.subList(1, print.indexOf("--mode")).joinToString("\n")
        assertTrue(prompt.startsWith("You are an autonomous agent"), prompt)
        assertTrue(prompt.contains("Do not act on them now"), prompt)
        assertTrue(
            print.containsAll(listOf("--mode", "plan", "--output-format", "json")),
            print.toString(),
        )
        assertFalse(print.contains("--dangerously-skip-permissions"), print.toString())
        assertEquals(
            listOf("--dangerously-skip-permissions", "--conversation=$conversation"),
            tui,
        )
        assertEquals(conversation, record("sess-1").readText().trim())
        assertTrue(File(home, "work").isDirectory, "the working directory is created")
    }

    @Test
    fun aRestartReopensTheRecordedConversationWithoutAnotherPrintTurn() {
        standInAgy(success)
        launch()
        calls.delete()
        val (code, log) = launch()
        assertEquals(0, code, log)
        assertEquals(
            listOf(listOf("--dangerously-skip-permissions", "--conversation=$conversation")),
            calls(),
        )
    }

    @Test
    fun eachSessionGetsItsOwnConversation() {
        standInAgy(success)
        launch("sess-1")
        standInAgy(success.replace(conversation, "f72b6c3d-2168-42ee-b7a1-2163f991ef73"))
        launch("sess-2")
        assertEquals(conversation, record("sess-1").readText().trim())
        assertEquals("f72b6c3d-2168-42ee-b7a1-2163f991ef73", record("sess-2").readText().trim())
    }

    @Test
    fun aFailedPrintTurnStopsWithAgysOutputAndRecordsNothing() {
        standInAgy("Error: not signed in. Run agy to sign in.", code = 1)
        val (code, log) = launch()
        assertEquals(1, code)
        assertTrue(log.contains("agy could not start a conversation"), log)
        assertTrue(log.contains("not signed in"), log)
        assertEquals(1, calls().size, "the TUI must not be opened")
        assertFalse(record("sess-1").exists())
    }

    @Test
    fun aPrintTurnThatDidNotSucceedIsAFailureEvenWithAnId() {
        standInAgy(success.replace("SUCCESS", "TIMEOUT"))
        val (code, log) = launch()
        assertEquals(1, code, log)
        assertFalse(record("sess-1").exists())
    }
}
