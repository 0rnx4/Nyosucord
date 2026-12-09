package app.nyosucord.manager

import android.app.Activity
import android.os.Bundle
import android.view.ViewGroup
import android.widget.Button
import android.widget.LinearLayout
import android.widget.TextView
import app.nyosucord.manager.installer.DiscordChannel
import app.nyosucord.manager.installer.DiscordVersion
import app.nyosucord.manager.installer.EngineRegistry
import app.nyosucord.manager.installer.LspatchEngine
import java.io.File

class MainActivity : Activity() {

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        val status = TextView(this).apply {
            text = "Nyosucord Manager 0.1.0"
            textSize = 16f
        }
        val engines = TextView(this).apply {
            val registry = EngineRegistry(listOf(LspatchEngine(File(filesDir, "lspatch.jar"))))
            text = "engines: ${registry.ids().joinToString(", ")}"
        }
        val check = Button(this).apply {
            text = "Check Discord version"
            setOnClickListener {
                val version = DiscordVersion.parse("349009", DiscordChannel.STABLE)
                status.text = when {
                    version == null -> "version unreadable"
                    version.isSupported() -> "supported: ${version.code}"
                    else -> "not supported: ${version.code}"
                }
            }
        }

        val root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(48, 48, 48, 48)
            layoutParams = ViewGroup.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT
            )
            addView(status)
            addView(engines)
            addView(check)
        }
        setContentView(root)
    }
}
